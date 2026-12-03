// Relative gene expression from Cq values and a plate layout.
//
// Method (efficiency-corrected, multiple reference genes; Pfaffl 2001,
// Hellemans et al. 2007 "qbase"):
//   1. Technical replicates: mean Cq per (sample, target). Only wells typed
//      Unknown (or untyped) with a Cq are used; NTC/NRT/Standard/Empty are not.
//   2. For each target t:   RQ_t(s) = E_t ^ (Cq_t(control) - Cq_t(s))
//      where Cq_t(control) is the mean over the control condition's samples;
//      without a control, the lowest sample mean Cq of t (CFX Maestro's Cq(min)).
//   3. Normalise to the reference genes:  NRQ(s) = RQ_t(s) / geomean_r RQ_r(s)
//      (done on a log2 scale). With E = 2 for every target this is 2^-ΔΔCq.
//   4. Biological level: samples are grouped by condition; mean and SD of
//      log2 NRQ, fold change = 2^mean, Welch t-test against the control on
//      log2 values, and a one-way ANOVA across all conditions per target
//      (no correction for multiple testing).
// Works on well records, so wells from several plates can be pooled (see
// study.ts for inter-run calibration); geneExpression() is the one-plate form.
// Technical error (from replicate SDs) is propagated per sample as an SE of
// log2 NRQ. In linear terms this is CFX Maestro's / qbase's propagation with
// SEMs of Cq: SEM(NE) = NE * sqrt((ln E_t SE_t)^2 + sum_r (ln E_r SE_r / n_refs)^2),
// i.e. NE * ln 2 * seLog2 (see relativeNormalizedExpression).

import { WELLS } from "./plate";
import { benjaminiHochberg, meanCI, shapiroWilk, studentTTest, tukeyHSD } from "./stats";
import type { Layout, WellType } from "./layout";

/** One well: its Cq and what is in it. `id` is the well name, or "run:well" when plates are pooled. */
export interface WellRecord {
  id: string;
  cq: number;
  sample: string;
  target: string;
  type: WellType;
  condition: string;
}

export function recordsFromPlate(cq: ArrayLike<number>, layout: Layout, run?: string): WellRecord[] {
  const out: WellRecord[] = [];
  WELLS.forEach((w, i) => {
    const d = layout[w];
    if (d) out.push({ id: run ? `${run}:${w}` : w, cq: cq[i], sample: d.sample, target: d.target, type: d.type, condition: d.condition });
  });
  return out;
}

export interface ReplicateStat {
  sample: string;
  target: string;
  condition: string;
  meanCq: number;
  sd: number;          // NaN if fewer than 2 wells
  n: number;           // wells with a Cq
  nNoCq: number;       // wells assigned but without amplification
  wells: string[];
}

export interface SampleExpression {
  sample: string;
  condition: string;
  target: string;
  log2Nrq: number;     // NaN if missing data
  fold: number;        // 2 ^ log2Nrq
  seLog2: number;      // technical SE of log2Nrq (NaN if not estimable)
  note: string;
}

export interface ConditionExpression {
  condition: string;
  target: string;
  n: number;           // biological replicates (samples) with a value
  meanLog2: number;
  sdLog2: number;
  fold: number;
  pValue: number;      // vs control; NaN if not testable
  ciLo: number;        // confidence interval of meanLog2 (t-based; NaN if n < 2)
  ciHi: number;
  normalityP: number;  // Shapiro-Wilk p on the log2 values (NaN if n < 3)
}

export interface ExpressionOptions {
  references: string[];
  controlCondition: string;
  /** Efficiency per target (2 = 100 %). Missing targets use `defaultEfficiency`. */
  efficiencies?: Record<string, number>;
  defaultEfficiency?: number;
  excludeWells?: Set<string>;
  /** "welch" (default; unequal variances) or "student" (pooled variance, what CFX Maestro uses). */
  tTest?: "welch" | "student";
  /**
   * How expression is scaled per target (CFX Maestro's options): "control" (default when a
   * control condition is given: control = 1), or "highest" / "lowest" / "average" (geometric
   * mean) sample = 1, for data without a control (controlCondition ""), or "none" (unscaled:
   * without a control each target's RQ is relative to its lowest sample mean Cq; with a control
   * it is the same as "control"). p-values against a control need one; ANOVA and Tukey do not
   * depend on the scaling.
   */
  scaling?: Scaling;
  /** Confidence level for group intervals (default 0.95). */
  ciLevel?: number;
}

export type Scaling = "control" | "highest" | "lowest" | "average" | "none";

export interface TargetAnova {
  target: string;
  k: number;           // conditions with values
  n: number;           // samples in total
  F: number;
  df1: number;
  df2: number;
  pValue: number;      // NaN if not testable (k < 2 or no within-group freedom)
  pBH: number;         // Benjamini-Hochberg across targets
  tukey: { a: string; b: string; diffLog2: number; lo: number; hi: number; p: number }[]; // a - b, family-wise p
}

export interface ExpressionResult {
  replicates: ReplicateStat[];
  samples: SampleExpression[];
  conditions: ConditionExpression[];
  anova: TargetAnova[];
  targets: string[];     // targets of interest (non-reference)
  warnings: string[];
}

const USABLE = new Set(["", "Unknown"]);

export function conditionOf(d: { sample: string; condition: string }): string {
  return d.condition || d.sample;
}

export function replicateStats(cq: ArrayLike<number>, layout: Layout, exclude = new Set<string>()): ReplicateStat[] {
  return replicateStatsOf(recordsFromPlate(cq, layout), exclude);
}

export function replicateStatsOf(records: WellRecord[], exclude = new Set<string>()): ReplicateStat[] {
  const groups = new Map<string, ReplicateStat & { values: number[] }>();
  records.forEach((d) => {
    const w = d.id;
    if (!d.sample || !d.target || !USABLE.has(d.type) || exclude.has(w)) return;
    const key = `${d.sample}\u0000${d.target}`;
    let g = groups.get(key);
    if (!g) {
      g = { sample: d.sample, target: d.target, condition: conditionOf(d), meanCq: NaN, sd: NaN, n: 0, nNoCq: 0, wells: [], values: [] };
      groups.set(key, g);
    }
    g.wells.push(w);
    if (Number.isNaN(d.cq)) g.nNoCq++;
    else g.values.push(d.cq);
  });
  return [...groups.values()].map(({ values, ...g }) => {
    const n = values.length;
    const m = n ? values.reduce((a, b) => a + b, 0) / n : NaN;
    const sd = n > 1 ? Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (n - 1)) : NaN;
    return { ...g, n, meanCq: m, sd };
  });
}

export function geneExpression(cq: ArrayLike<number>, layout: Layout, opts: ExpressionOptions): ExpressionResult {
  return geneExpressionOf(recordsFromPlate(cq, layout), opts);
}

export function geneExpressionOf(records: WellRecord[], opts: ExpressionOptions): ExpressionResult {
  const warnings: string[] = [];
  const reps = replicateStatsOf(records, opts.excludeWells);
  const eff = (t: string) => opts.efficiencies?.[t] ?? opts.defaultEfficiency ?? 2;
  const refs = opts.references;
  const allTargets = [...new Set(reps.map((r) => r.target))].sort(natural);
  const targets = allTargets.filter((t) => !refs.includes(t));
  const samples = [...new Set(reps.map((r) => r.sample))].sort(natural);
  const condOfSample = new Map(reps.map((r) => [r.sample, r.condition]));
  const noControl = !opts.controlCondition;
  // without a control, all samples form the (arbitrary) baseline; the scaling below sets the level
  const ctrlSamples = noControl ? samples : samples.filter((s) => condOfSample.get(s) === opts.controlCondition);

  if (!refs.length) warnings.push("Choose at least one reference gene.");
  if (!ctrlSamples.length) warnings.push("Choose a control condition that has samples.");
  for (const r of reps) {
    if (r.nNoCq > 0 && r.n > 0) warnings.push(`${r.sample} / ${r.target}: ${r.nNoCq} of ${r.nNoCq + r.n} wells did not amplify; mean uses the others.`);
    if (r.n === 0) warnings.push(`${r.sample} / ${r.target}: no well amplified.`);
  }
  const get = (s: string, t: string) => reps.find((r) => r.sample === s && r.target === t);

  // control mean Cq and its SE per target
  const ctrl = new Map<string, { cq: number; se: number }>();
  for (const t of allTargets) {
    const vals = ctrlSamples.map((s) => get(s, t)).filter((r): r is ReplicateStat => !!r && r.n > 0);
    if (!vals.length) continue;
    // without a control: Cq(min), the lowest sample mean Cq (the scalings below shift it anyway)
    const m = noControl ? Math.min(...vals.map((r) => r.meanCq)) : vals.reduce((a, r) => a + r.meanCq, 0) / vals.length;
    const se = vals.length > 1
      ? Math.sqrt(vals.reduce((s, r) => s + (r.meanCq - m) ** 2, 0) / (vals.length - 1) / vals.length)
      : vals[0].sd / Math.sqrt(vals[0].n);
    ctrl.set(t, { cq: m, se: noControl ? 0 : se });
  }

  // log2 RQ per sample and target, with technical SE
  const log2Rq = (s: string, t: string): { v: number; se: number } | null => {
    const r = get(s, t), c = ctrl.get(t);
    if (!r || r.n === 0 || !c) return null;
    const l = Math.log2(eff(t));
    const seS = r.sd / Math.sqrt(r.n);
    return { v: (c.cq - r.meanCq) * l, se: l * Math.sqrt(seS ** 2 + c.se ** 2) };
  };

  const sampleRows: SampleExpression[] = [];
  if (refs.length && ctrlSamples.length) {
    for (const s of samples) {
      const refVals = refs.map((t) => log2Rq(s, t));
      const missingRef = refs.filter((_, k) => !refVals[k]);
      for (const t of targets) {
        const tv = log2Rq(s, t);
        let note = "";
        let v = NaN, se = NaN;
        if (!get(s, t)) continue; // target not measured in this sample
        if (missingRef.length) note = `missing reference ${missingRef.join(", ")}`;
        else if (!tv) note = ctrl.has(t) ? "no amplification" : "target not measured in control";
        else {
          const rv = refVals as { v: number; se: number }[];
          const refMean = rv.reduce((a, x) => a + x.v, 0) / rv.length;
          v = tv.v - refMean;
          se = Math.sqrt(tv.se ** 2 + rv.reduce((a, x) => a + x.se ** 2, 0) / rv.length ** 2);
        }
        sampleRows.push({ sample: s, condition: condOfSample.get(s)!, target: t, log2Nrq: v, fold: 2 ** v, seLog2: se, note });
      }
    }
  }

  const scaling = opts.scaling ?? (noControl ? "average" : "control");
  if (scaling !== "control" && scaling !== "none") {
    for (const t of targets) {
      const rows = sampleRows.filter((r) => r.target === t && Number.isFinite(r.log2Nrq));
      if (!rows.length) continue;
      const v = rows.map((r) => r.log2Nrq);
      const off = scaling === "highest" ? Math.max(...v) : scaling === "lowest" ? Math.min(...v) : v.reduce((a, b) => a + b, 0) / v.length;
      for (const r of rows) { r.log2Nrq -= off; r.fold = 2 ** r.log2Nrq; }
    }
  }

  // biological level
  const conds = [...new Set(sampleRows.map((r) => r.condition))].sort((a, b) =>
    a === opts.controlCondition ? -1 : b === opts.controlCondition ? 1 : natural(a, b));
  const conditionRows: ConditionExpression[] = [];
  const anova: TargetAnova[] = [];
  for (const t of targets) {
    const vals = (c: string) => sampleRows.filter((r) => r.target === t && r.condition === c && !Number.isNaN(r.log2Nrq)).map((r) => r.log2Nrq);
    const ctrlVals = vals(opts.controlCondition);
    for (const c of conds) {
      const v = vals(c);
      if (!v.length) continue;
      const m = v.reduce((a, b) => a + b, 0) / v.length;
      const sd = v.length > 1 ? Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)) : NaN;
      const test = opts.tTest === "student" ? studentTTest : welchTTest;
      const p = c === opts.controlCondition ? NaN : test(v, ctrlVals).p;
      const ci = meanCI(v, opts.ciLevel ?? 0.95);
      conditionRows.push({ condition: c, target: t, n: v.length, meanLog2: m, sdLog2: sd, fold: 2 ** m, pValue: p,
        ciLo: ci.lo, ciHi: ci.hi, normalityP: shapiroWilk(v).p });
    }
    const named = conds.map((c) => [c, vals(c)] as const).filter(([, g]) => g.length);
    if (named.length >= 2) {
      const groups = named.map(([, g]) => g);
      const tukey = tukeyHSD(groups, opts.ciLevel ?? 0.95).map((x) => ({
        a: named[x.a][0], b: named[x.b][0], diffLog2: x.diff, lo: x.lo, hi: x.hi, p: x.p,
      }));
      anova.push({ target: t, ...oneWayAnova(groups), pBH: NaN, tukey });
    }
  }
  benjaminiHochberg(anova.map((x) => x.pValue)).forEach((v, i) => (anova[i].pBH = v));
  return { replicates: reps, samples: sampleRows, conditions: conditionRows, anova, targets, warnings };
}

// ------------------------------------------------------------------ statistics

/** Welch's unequal-variance t-test (two-sided). Returns NaN p if either group has < 2 values. */
export function welchTTest(a: number[], b: number[]): { t: number; df: number; p: number } {
  if (a.length < 2 || b.length < 2) return { t: NaN, df: NaN, p: NaN };
  const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
  const v = (x: number[], m: number) => x.reduce((s, y) => s + (y - m) ** 2, 0) / (x.length - 1);
  const ma = mean(a), mb = mean(b), va = v(a, ma) / a.length, vb = v(b, mb) / b.length;
  if (va + vb === 0) return { t: ma === mb ? 0 : Infinity, df: NaN, p: ma === mb ? 1 : 0 };
  const t = (ma - mb) / Math.sqrt(va + vb);
  const df = (va + vb) ** 2 / (va ** 2 / (a.length - 1) + vb ** 2 / (b.length - 1));
  return { t, df, p: betaInc(df / 2, 0.5, df / (df + t * t)) };
}

/** One-way ANOVA (F test) across groups. p is NaN when there is no within-group freedom. */
export function oneWayAnova(groups: number[][]): { k: number; n: number; F: number; df1: number; df2: number; pValue: number } {
  const g = groups.filter((x) => x.length);
  const k = g.length, n = g.reduce((a, x) => a + x.length, 0);
  const df1 = k - 1, df2 = n - k;
  if (k < 2 || df2 < 1) return { k, n, F: NaN, df1, df2, pValue: NaN };
  const grand = g.flat().reduce((a, b) => a + b, 0) / n;
  const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
  const ssb = g.reduce((a, x) => a + x.length * (mean(x) - grand) ** 2, 0);
  const ssw = g.reduce((a, x) => { const m = mean(x); return a + x.reduce((s, v) => s + (v - m) ** 2, 0); }, 0);
  if (ssw === 0) return { k, n, F: ssb === 0 ? NaN : Infinity, df1, df2, pValue: ssb === 0 ? NaN : 0 };
  const F = (ssb / df1) / (ssw / df2);
  return { k, n, F, df1, df2, pValue: betaInc(df2 / 2, df1 / 2, df2 / (df2 + df1 * F)) };
}

/** Regularised incomplete beta I_x(a, b) (continued fraction, Numerical Recipes). */
export function betaInc(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betacf(a, b, x)) / a : 1 - (front * betacf(b, a, 1 - x)) / b;
}

function betacf(a: number, b: number, x: number): number {
  const TINY = 1e-300;
  let c = 1, d = 1 - ((a + b) * x) / (a + 1);
  d = 1 / (Math.abs(d) < TINY ? TINY : d);
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < TINY ? TINY : d);
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < TINY ? TINY : d);
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return h;
}

/** log Γ(x), Lanczos approximation. */
export function lgamma(x: number): number {
  const g = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  x -= 1;
  let s = 0.99999999999980993;
  for (let i = 0; i < 8; i++) s += g[i] / (x + i + 1);
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(s);
}

/** One bar of the relative normalized expression chart: linear ratio and its ±1 SEM (NaN = none). */
export interface RneBar {
  target: string;
  sample: string;
  condition: string;
  value: number;
  sem: number;
}

/**
 * Relative normalized expression per sample and target, on a linear scale, from a result of
 * geneExpressionOf: NE = 2^log2Nrq and SEM(NE) = NE * ln 2 * seLog2 (technical replicates
 * propagated as in CFX Maestro). Samples without a value are left out; SEM is NaN when a
 * replicate group has a single well.
 */
export function relativeNormalizedExpression(res: ExpressionResult): RneBar[] {
  return res.samples.filter((s) => Number.isFinite(s.log2Nrq)).map((s) => {
    const value = 2 ** s.log2Nrq;
    return { target: s.target, sample: s.sample, condition: s.condition, value, sem: Number.isFinite(s.seLog2) ? value * Math.LN2 * s.seLog2 : NaN };
  });
}

function natural(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}
