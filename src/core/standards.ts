// Standard curves: Cq against log10(starting quantity) for wells typed
// Standard with a quantity, fitted per target by least squares on the
// individual wells (as CFX Maestro reports: efficiency, slope, y-intercept,
// R^2). Efficiency E = 10^(-1/slope); 2.0 (100 %) gives slope -3.32.
// Starting quantity of any well with a Cq: SQ = 10^((Cq - intercept) / slope).

import { WELLS } from "./plate";
import type { Layout } from "./layout";

export interface StandardPoint { well: string; quantity: number; cq: number }

export interface StandardCurve {
  target: string;
  points: StandardPoint[];  // used in the fit
  levels: number;           // distinct quantities
  slope: number;
  intercept: number;
  r2: number;
  efficiency: number;       // 2.0 = 100 %
  efficiencyPct: number;    // (E - 1) x 100, Maestro's "Efficiency %"
  missing: string[];        // Standard wells with a quantity but no Cq
}

export function standardCurves(cq: ArrayLike<number>, layout: Layout, exclude: Set<string> = new Set()): StandardCurve[] {
  const by = new Map<string, { pts: StandardPoint[]; missing: string[] }>();
  WELLS.forEach((w, i) => {
    const d = layout[w];
    if (!d || d.type !== "Standard" || !d.target || !(d.quantity! > 0) || exclude.has(w)) return;
    const g = by.get(d.target) ?? { pts: [], missing: [] };
    if (Number.isNaN(cq[i])) g.missing.push(w);
    else g.pts.push({ well: w, quantity: d.quantity!, cq: cq[i] });
    by.set(d.target, g);
  });
  const out: StandardCurve[] = [];
  for (const [target, { pts, missing }] of [...by].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))) {
    const levels = new Set(pts.map((p) => p.quantity)).size;
    if (pts.length < 3 || levels < 2) {
      out.push({ target, points: pts, levels, slope: NaN, intercept: NaN, r2: NaN, efficiency: NaN, efficiencyPct: NaN, missing });
      continue;
    }
    const x = pts.map((p) => Math.log10(p.quantity)), y = pts.map((p) => p.cq);
    const n = x.length, mx = x.reduce((a, b) => a + b, 0) / n, my = y.reduce((a, b) => a + b, 0) / n;
    let sxx = 0, sxy = 0, syy = 0;
    for (let k = 0; k < n; k++) { sxx += (x[k] - mx) ** 2; sxy += (x[k] - mx) * (y[k] - my); syy += (y[k] - my) ** 2; }
    const slope = sxy / sxx, intercept = my - slope * mx;
    const r2 = syy > 0 ? (sxy * sxy) / (sxx * syy) : NaN;
    const e = 10 ** (-1 / slope);
    out.push({ target, points: pts, levels, slope, intercept, r2, efficiency: e, efficiencyPct: (e - 1) * 100, missing });
  }
  return out;
}

/** Starting quantity of every well whose target has a usable curve (NaN otherwise). */
export function startingQuantities(cq: ArrayLike<number>, layout: Layout, curves: StandardCurve[]): Float64Array {
  const fit = new Map(curves.filter((c) => Number.isFinite(c.slope)).map((c) => [c.target, c]));
  return Float64Array.from(WELLS, (w, i) => {
    const c = fit.get(layout[w]?.target ?? "");
    return c && !Number.isNaN(cq[i]) ? 10 ** ((cq[i] - c.intercept) / c.slope) : NaN;
  });
}

// ---------------------------------------------------------------------------
// Quantities per sample (absolute quantification with a standard curve).
// Each plate's wells are read off that plate's own curve, so plate-to-plate
// differences are taken care of by the curves (no inter-run calibration).
// Per sample and target: mean and SD of the wells' quantities (Maestro's
// "SQ Mean" / "SQ Std. Dev"), and the mean of log10 quantities, which is
// what normalisation and condition averages use (geometric means, as CFX
// Maestro averages biological groups). Normalised quantity = quantity /
// geometric mean of the sample's reference-gene quantities.

export interface QuantPlate { run: string; cq: ArrayLike<number>; layout: Layout; exclude?: Set<string> }

export interface SampleQuantity {
  sample: string;
  condition: string;
  target: string;
  mean: number;          // arithmetic mean of the wells' quantities (NaN if none)
  sd: number;            // NaN if fewer than 2 wells
  log10Mean: number;     // mean log10 quantity
  normalised: number;    // vs the reference genes; NaN for references or when one is missing
  n: number;             // wells with a quantity
  nNoCq: number;         // wells without a Cq
  nNoCurve: number;      // wells with a Cq on a plate that has no curve for the target
  extrapolated: number;  // wells whose Cq lies outside the standards' Cq range
  wells: string[];       // all wells of the group ("run:well" when several plates)
}

export interface ConditionQuantity {
  condition: string;
  target: string;
  n: number;             // samples with a quantity
  geoMean: number;       // 10 ^ mean of the samples' log10Mean
  sdLog10: number;       // SD of the samples' log10Mean (NaN if n < 2)
  normalised: number;    // geometric mean of the samples' normalised quantities (NaN if none)
}

export interface QuantityResult {
  targets: string[];     // targets with a usable curve on at least one plate
  samples: SampleQuantity[];
  conditions: ConditionQuantity[];
  warnings: string[];
}

const USABLE_TYPES = new Set(["", "Unknown"]);
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const meanOf = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const sdOf = (v: number[]) => {
  if (v.length < 2) return NaN;
  const m = meanOf(v);
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
};

export function sampleQuantities(plates: QuantPlate[], references: string[] = []): QuantityResult {
  const warnings: string[] = [];
  type Group = { sample: string; condition: string; target: string; q: number[]; nNoCq: number; nNoCurve: number; extrapolated: number; wells: string[] };
  const groups = new Map<string, Group>();
  const withCurve = new Set<string>();
  const noCurve = new Map<string, Set<string>>(); // target -> runs without a curve but with usable wells
  for (const p of plates) {
    const exclude = p.exclude ?? new Set<string>();
    const fits = new Map(standardCurves(p.cq, p.layout, exclude).filter((c) => Number.isFinite(c.slope)).map((c) => {
      const cqs = c.points.map((x) => x.cq);
      return [c.target, { c, lo: Math.min(...cqs), hi: Math.max(...cqs) }];
    }));
    for (const t of fits.keys()) withCurve.add(t);
    WELLS.forEach((w, i) => {
      const d = p.layout[w];
      if (!d || !d.sample || !d.target || !USABLE_TYPES.has(d.type) || exclude.has(w)) return;
      const key = `${d.sample}\u0000${d.target}`;
      const g = groups.get(key) ?? { sample: d.sample, condition: d.condition || d.sample, target: d.target, q: [], nNoCq: 0, nNoCurve: 0, extrapolated: 0, wells: [] };
      groups.set(key, g);
      g.wells.push(plates.length > 1 ? `${p.run}:${w}` : w);
      const cq = p.cq[i];
      const f = fits.get(d.target);
      if (Number.isNaN(cq)) g.nNoCq++;
      else if (!f) {
        g.nNoCurve++;
        noCurve.set(d.target, (noCurve.get(d.target) ?? new Set()).add(p.run));
      } else {
        g.q.push(10 ** ((cq - f.c.intercept) / f.c.slope));
        if (cq < f.lo || cq > f.hi) g.extrapolated++;
      }
    });
  }

  const targets = [...withCurve].sort(natural);
  const samples: SampleQuantity[] = [...groups.values()].filter((g) => withCurve.has(g.target)).map((g) => ({
    sample: g.sample, condition: g.condition, target: g.target,
    mean: g.q.length ? meanOf(g.q) : NaN, sd: sdOf(g.q), log10Mean: g.q.length ? meanOf(g.q.map(Math.log10)) : NaN, normalised: NaN,
    n: g.q.length, nNoCq: g.nNoCq, nNoCurve: g.nNoCurve, extrapolated: g.extrapolated, wells: g.wells,
  })).sort((a, b) => natural(a.target, b.target) || natural(a.condition, b.condition) || natural(a.sample, b.sample));

  const refs = references.filter((r) => withCurve.has(r));
  const missingRefs = references.filter((r) => !withCurve.has(r));
  if (references.length && missingRefs.length)
    warnings.push(`No standard curve for the reference gene${missingRefs.length > 1 ? "s" : ""} ${missingRefs.join(", ")}: quantities are not normalised.`);
  if (refs.length && !missingRefs.length) {
    const at = new Map(samples.map((s) => [`${s.sample}\u0000${s.target}`, s.log10Mean]));
    for (const s of samples) {
      if (refs.includes(s.target)) continue;
      const r = refs.map((t) => at.get(`${s.sample}\u0000${t}`) ?? NaN);
      if (r.every(Number.isFinite)) s.normalised = 10 ** (s.log10Mean - meanOf(r));
    }
  }

  const byCond = new Map<string, SampleQuantity[]>();
  for (const s of samples) if (Number.isFinite(s.log10Mean)) {
    const k = `${s.target}\u0000${s.condition}`;
    byCond.set(k, [...(byCond.get(k) ?? []), s]);
  }
  const conditions: ConditionQuantity[] = [...byCond.values()].map((ss) => {
    const l = ss.map((s) => s.log10Mean);
    const nq = ss.map((s) => s.normalised).filter(Number.isFinite);
    return { condition: ss[0].condition, target: ss[0].target, n: ss.length, geoMean: 10 ** meanOf(l), sdLog10: sdOf(l),
      normalised: nq.length ? 10 ** meanOf(nq.map(Math.log10)) : NaN };
  });

  for (const [t, runs] of [...noCurve].sort(([a], [b]) => natural(a, b)))
    if (withCurve.has(t)) warnings.push(`${t}: no standard curve on ${[...runs].join(", ")}; its wells there have no quantity.`);
  const extra = samples.reduce((a, s) => a + s.extrapolated, 0);
  if (extra) warnings.push(`${extra} well${extra > 1 ? "s lie" : " lies"} outside the standards' Cq range; their quantities are extrapolated.`);
  return { targets, samples, conditions, warnings };
}
