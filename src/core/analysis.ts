// qPCR curve analysis. A line-for-line port of reference/qpcr_reader.py;
// tests/parity.test.ts checks both give the same numbers.
//
// Pipeline (analyse):
//   1. baseline: straight line fitted to the cycles just before each well
//      takes off (adaptive, default; the raw background drifts upward and
//      levels off) or to one fixed cycle window for all wells
//   2. threshold = 10 x median baseline noise; Cq by linear interpolation
//   3. efficiency per well from log-linear fit of the exponential phase
//   4. melt: -dF/dT, main peak = Tm; wells grouped by Tm into amplicons

import { argmax, fmt1, gradient, linfit, median, rollingMean, std, variance } from "./numeric";
import { WELLS } from "./plate";
import type { Run } from "./zpcr";

export interface Analysis {
  bs: Float64Array[];          // baseline-subtracted curves, per well
  noise: Float64Array;         // residual SD in each well's baseline window
  threshold: number;
  targetThresholds?: Record<string, number>;
  cq: Float64Array;            // NaN = no amplification
  efficiency: Float64Array;    // 2.0 = perfect doubling; NaN = not estimable
  effR2: Float64Array;
  dmelt: Float64Array[];       // -dF/dT per well
  tm: Float64Array;            // main melt peak (amplified wells only)
  amplicon: (string | null)[]; // melt-peak group label
  ampliconEfficiency: Map<string, number>;
}

export interface BaselineOptions {
  first?: number;
  last?: number;
  span?: number;
  gap?: number;
}

export function baselineSubtract(
  cycles: number[], amp: Float64Array[], cq: Float64Array | null = null,
  { first = 3, last = 10, span = 8, gap = 3 }: BaselineOptions = {},
): { bs: Float64Array[]; noise: Float64Array } {
  const x = cycles, n = x.length;
  const noise = new Float64Array(amp.length);
  const bs = amp.map((y, j) => {
    let lo: number, hi: number;
    if (!cq) { lo = first; hi = last; }
    else if (Number.isNaN(cq[j])) { lo = first; hi = x[n - 1]; }
    else {
      hi = Math.floor(cq[j]) - gap;
      lo = Math.max(first, hi - span + 1);
      if (hi - lo < 3) { lo = first; hi = first + 3; }
    }
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i < n; i++) if (x[i] >= lo && x[i] <= hi) { xs.push(x[i]); ys.push(y[i]); }
    const [slope, icpt] = linfit(xs, ys);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = y[i] - (slope * x[i] + icpt);
    const resid = xs.map((xi, k) => ys[k] - (slope * xi + icpt));
    noise[j] = std(resid, 2);
    return out;
  });
  return { bs, noise };
}

export function callCq(
  cycles: number[], bs: Float64Array[], threshold: number | null = null,
  { first = 3, last = 10, minRise = 10 } = {},
): { cq: Float64Array; threshold: number } {
  const x = cycles, n = x.length;
  if (threshold === null) {
    const sds = bs.map((y) => {
      const seg: number[] = [];
      for (let i = 0; i < n; i++) if (x[i] >= first && x[i] <= last) seg.push(y[i]);
      return std(seg, 1);
    });
    threshold = 10 * median(sds);
  }
  const startIdx = searchsortedLeft(x, last);
  const cq = new Float64Array(bs.length).fill(NaN);
  bs.forEach((y, j) => {
    if (y[n - 1] < minRise * threshold!) return;
    for (let i = startIdx + 1; i < n; i++) {
      if (!(y[i] > threshold!)) continue;
      let stays = true;
      for (let k = i; k < n; k++) if (!(y[k] > threshold!)) { stays = false; break; }
      if (stays) {
        cq[j] = crossing(x[i - 1], y[i - 1], y[i], threshold!);
        return;
      }
    }
  });
  return { cq, threshold };
}

/**
 * Efficiency per well: log10(RFU) fitted against cycle over the points above
 * 2 x threshold up to the peak of the second derivative (one more point if
 * that leaves fewer than three), at most 5 points. 10 ** slope = efficiency.
 * Points near the threshold are excluded because tiny baseline errors there
 * bend the slope; very steep curves are left empty rather than guessed.
 */
export function wellEfficiency(
  cycles: number[], bs: Float64Array[], cq: Float64Array, threshold: number, maxPoints = 5,
): { eff: Float64Array; r2: Float64Array } {
  const x = cycles, n = x.length;
  const eff = new Float64Array(bs.length).fill(NaN);
  const r2 = new Float64Array(bs.length).fill(NaN);
  bs.forEach((y, j) => {
    const c = cq[j];
    if (Number.isNaN(c)) return;
    const d2 = gradient(gradient(rollingMean(y, 3)));
    const region: number[] = [];
    for (let i = 0; i < n; i++) if (x[i] >= c - 1 && x[i] <= c + 10) region.push(i);
    const iSdm = region[argmax(region.map((i) => d2[i]))];
    const ok = (k: number) => y[k] > 2 * threshold && x[k] >= c - 1;
    let sel: number[] = [];
    for (let k = 0; k <= iSdm; k++) if (ok(k)) sel.push(k);
    if (sel.length < 3) {
      sel = [];
      for (let k = 0; k < Math.min(iSdm + 2, n); k++) if (ok(k)) sel.push(k);
    }
    sel = sel.slice(-maxPoints);
    if (sel.length < 3) return;
    const lx = sel.map((k) => x[k]), ly = sel.map((k) => Math.log10(y[k]));
    const [slope, icpt] = linfit(lx, ly);
    const resid = lx.map((xi, k) => ly[k] - (slope * xi + icpt));
    const vly = variance(ly);
    r2[j] = vly > 0 ? 1 - variance(resid) / vly : NaN;
    eff[j] = 10 ** slope;
  });
  return { eff, r2 };
}

export function meltDerivative(temps: number[], melt: Float64Array[], smooth = 3): Float64Array[] {
  return melt.map((m) => gradient(rollingMean(m, smooth), temps).map((v) => -v));
}

export function meltPeaks(temps: number[], dmelt: Float64Array[]): Float64Array {
  return Float64Array.from(dmelt, (d) => temps[argmax(d)]);
}

/** Group wells whose melt peaks lie within `gap` C of each other (stand-in for "same target"). */
export function ampliconGroups(tm: Float64Array, gap = 1.0): (string | null)[] {
  const idx = Array.from(tm.keys()).filter((i) => !Number.isNaN(tm[i])).sort((a, b) => tm[a] - tm[b]);
  const labels: (string | null)[] = new Array(tm.length).fill(null);
  let cur: number[] = [];
  const flush = () => {
    if (!cur.length) return;
    const lab = `Tm ${fmt1(median(cur.map((i) => tm[i])))}`;
    cur.forEach((i) => (labels[i] = lab));
    cur = [];
  };
  let prev: number | null = null;
  for (const i of idx) {
    if (prev !== null && tm[i] - prev > gap) flush();
    cur.push(i);
    prev = tm[i];
  }
  flush();
  return labels;
}

export interface AnalysisOptions {
  /**
   * "adaptive" (default): a first pass on cycles first..last gives a rough Cq,
   * then each amplified well gets a line fitted on the `span` cycles ending
   * `gap` cycles before it. "fixed": every well uses cycles first..last.
   */
  baseline?: "adaptive" | "fixed";
  first?: number;    // baseline window start (cycle); default 3
  last?: number;     // fixed window end / first-pass end; default 10
  span?: number;     // adaptive window length; default 8
  gap?: number;      // adaptive: cycles left between window end and Cq; default 3
  minRise?: number;  // amplified only if final RFU >= minRise x threshold; default 10
}

export const DEFAULT_ANALYSIS: Required<AnalysisOptions> = {
  baseline: "adaptive", first: 3, last: 10, span: 8, gap: 3, minRise: 10,
};

export function analyse(run: Run, threshold: number | null = null, options: AnalysisOptions = {},
  overrides: ReadonlyMap<number, number[]> = new Map()): Analysis {
  const { cycles, temps } = run;
  const o = { ...DEFAULT_ANALYSIS, ...options };
  const win = { first: o.first, last: o.last };
  let bs: Float64Array[], noise: Float64Array;
  if (o.baseline === "fixed") {
    ({ bs, noise } = baselineSubtract(cycles, run.amp, null, win));
  } else {
    const pass1 = baselineSubtract(cycles, run.amp, null, win);
    const cq0 = callCq(cycles, pass1.bs, threshold, { ...win, minRise: o.minRise }).cq;
    ({ bs, noise } = baselineSubtract(cycles, run.amp, cq0, { ...win, span: o.span, gap: o.gap }));
  }
  const thr = threshold ?? 10 * median(noise);
  const { cq } = callCq(cycles, bs, thr, { ...win, minRise: o.minRise });
  const { eff, r2 } = wellEfficiency(cycles, bs, cq, thr);
  // Adjust the crossing on the displayed baseline-corrected curves. Keep the
  // baseline fit and automatic run threshold stable while comparing targets.
  for (const [level, indices] of overrides) {
    const curves = indices.map(i => bs[i]);
    const calls = callCq(cycles, curves, level, { ...win, minRise: o.minRise }).cq;
    const fits = wellEfficiency(cycles, curves, calls, level);
    indices.forEach((i, j) => {
      cq[i] = calls[j];
      eff[i] = fits.eff[j];
      r2[i] = fits.r2[j];
    });
  }
  const dmelt = meltDerivative(temps, run.melt);
  const tm = meltPeaks(temps, dmelt).map((t, i) => (Number.isNaN(cq[i]) ? NaN : t));
  const amplicon = ampliconGroups(tm);

  const groups = new Map<string, number[]>();
  amplicon.forEach((g, i) => {
    if (g && !Number.isNaN(eff[i])) groups.set(g, [...(groups.get(g) ?? []), eff[i]]);
  });
  const ampliconEfficiency = new Map([...groups].map(([g, v]) => [g, v.reduce((a, b) => a + b, 0) / v.length]));

  return { bs, noise, threshold: thr, cq, efficiency: eff, effR2: r2, dmelt, tm, amplicon, ampliconEfficiency };
}

/**
 * Where the curve crosses the threshold between cycle x0 (value y0) and the
 * next cycle (value y1). Interpolated on a log scale, which is exact for
 * exponential growth; a straight line between the two points errs by up to
 * ~0.1 cycle. Falls back to linear when y0 <= 0 (log undefined).
 */
export function crossing(x0: number, y0: number, y1: number, thr: number): number {
  if (y0 > 0) return x0 + (Math.log(thr) - Math.log(y0)) / (Math.log(y1) - Math.log(y0));
  return x0 + (thr - y0) / (y1 - y0);
}

function searchsortedLeft(x: number[], v: number): number {
  let i = 0;
  while (i < x.length && x[i] < v) i++;
  return i;
}

export { WELLS };
