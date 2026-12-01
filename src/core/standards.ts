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
