// Quality control on an analysed plate: replicate statistics and rule-based
// flags, in the spirit of CFX Maestro's QC tab (rules and defaults are ours).
//
// Rules (all thresholds in QcSettings):
//   ntc-amplified    NTC / NRT well with Cq below ntcMinCq                  fail
//   no-amplification well with template (Unknown, Standard, Positive
//                    control, untyped) assigned a target but no Cq          warn (fail for Positive control)
//   late-cq          Cq above lateCq                                        warn
//   replicate-sd     replicate group (same sample, target, type) whose
//                    Cq SD exceeds maxReplicateSd                           warn
//   outlier          in such a group of >= 3, the one well whose Cq lies
//                    more than outlierCq from the median of the others      warn (suggested exclusion)
//   tm-expected      target's median Tm more than tmTolerance C from the
//                    Tm its assay-library entry expects                   warn
//   tm-off           Tm more than tmTolerance C from the median Tm of the
//                    target's other wells (other product, primer dimer)    warn
//   efficiency       target (or, without a layout, melt-peak group) whose
//                    mean efficiency lies outside effMin..effMax           warn
//   std-r2           standard curve R^2 below stdMinR2                      warn
//   std-efficiency   standard curve efficiency outside stdEffMin..stdEffMax warn
//                    (CFX Maestro's "Std Curve R^2" and "Efficiency" rules)
//
// Excluded wells are left out of every statistic and rule.
// Efficiency note: the per-well estimator reads ~0.05-0.1 low (see AGENTS.md),
// which the default range allows for.

import { WELLS } from "./plate";
import type { Layout, WellType } from "./layout";
import type { Analysis } from "./analysis";
import { standardCurves, type StandardCurve } from "./standards";

export interface QcSettings {
  ntcMinCq: number;
  lateCq: number;
  maxReplicateSd: number;
  outlierCq: number;
  tmTolerance: number;
  effMin: number;
  effMax: number;
  stdMinR2: number;
  stdEffMin: number;
  stdEffMax: number;
}

export const DEFAULT_QC: QcSettings = {
  ntcMinCq: 38,
  lateCq: 35,
  maxReplicateSd: 0.3,
  outlierCq: 0.5,
  tmTolerance: 1,
  effMin: 1.75,
  effMax: 2.15,
  stdMinR2: 0.98,
  stdEffMin: 1.9,
  stdEffMax: 2.1,
};

export type QcRule = "ntc-amplified" | "no-amplification" | "late-cq" | "replicate-sd" | "outlier" | "tm-off" | "tm-expected" | "efficiency" | "std-r2" | "std-efficiency";

export const QC_RULE_LABELS: Record<QcRule, string> = {
  "ntc-amplified": "Negative control amplified",
  "no-amplification": "No amplification",
  "late-cq": "Late Cq",
  "replicate-sd": "Replicate SD too high",
  "outlier": "Replicate outlier",
  "tm-off": "Melt peak off target",
  "tm-expected": "Tm differs from library",
  "efficiency": "Efficiency out of range",
  "std-r2": "Standard curve R² too low",
  "std-efficiency": "Standard curve efficiency out of range",
};

export interface QcFlag {
  rule: QcRule;
  severity: "fail" | "warn";
  /** Wells the flag concerns (one for well rules, the group for group rules). */
  wells: string[];
  target: string;
  sample: string;
  message: string;
}

export interface ReplicateQc {
  sample: string;
  target: string;
  type: WellType;
  wells: string[];      // non-excluded wells of the group
  excluded: string[];
  n: number;            // wells with a Cq
  nNoCq: number;
  meanCq: number;
  sdCq: number;         // NaN if n < 2
  semCq: number;
  rangeCq: number;      // max - min
  outlier: string | null;
}

export interface TargetQc {
  target: string;       // layout target, or melt-peak group label without a layout
  nWells: number;
  nAmplified: number;
  meanEfficiency: number;
  medianTm: number;
  lowestNegativeCq: number; // lowest Cq among its NTC / NRT wells (NaN = none amplified)
}

export interface QcReport {
  flags: QcFlag[];
  byWell: Map<string, QcFlag[]>;
  replicates: ReplicateQc[];
  targets: TargetQc[];
  suggestedExclusions: string[];
  standardCurves: StandardCurve[];
  counts: { fail: number; warn: number };
}

const NEGATIVE = new Set<WellType>(["NTC", "NRT"]);
const TEMPLATE = new Set<WellType>(["", "Unknown", "Standard", "Positive control"]);

/** `expectedTm`: target name -> expected melt peak (C), e.g. from the assay library. */
export function qcReport(
  an: Analysis, layout: Layout, settings: Partial<QcSettings> = {}, exclude: Set<string> = new Set(),
  expectedTm: Record<string, number> = {},
): QcReport {
  const s = { ...DEFAULT_QC, ...settings };
  const flags: QcFlag[] = [];
  const add = (f: QcFlag) => flags.push(f);
  const named = Object.keys(layout).length > 0;
  const info = (w: string) => layout[w] ?? { sample: "", target: "", type: "" as WellType, condition: "" };
  const fmt = (v: number, d = 2) => v.toFixed(d);

  // Wells taking part: with a layout, wells with a target (Empty excluded); without, every amplified well.
  const idx = new Map(WELLS.map((w, i) => [w, i]));
  const active = WELLS.filter((w, i) => {
    if (exclude.has(w)) return false;
    if (!named) return !Number.isNaN(an.cq[i]);
    const d = layout[w];
    return !!d && d.type !== "Empty" && (!!d.target || !!d.sample || !!d.type);
  });
  const cqOf = (w: string) => an.cq[idx.get(w)!];
  const targetOf = (w: string) => (named ? info(w).target : an.amplicon[idx.get(w)!] ?? "");

  // ---- well rules
  for (const w of active) {
    const d = info(w), c = cqOf(w), t = targetOf(w);
    const base = { wells: [w], target: t, sample: d.sample };
    if (named && NEGATIVE.has(d.type)) {
      if (!Number.isNaN(c) && c < s.ntcMinCq)
        add({ ...base, rule: "ntc-amplified", severity: "fail", message: `${w}: ${d.type} amplified (Cq ${fmt(c)})` });
      continue;
    }
    if (named && TEMPLATE.has(d.type) && d.target && Number.isNaN(c))
      add({ ...base, rule: "no-amplification", severity: d.type === "Positive control" ? "fail" : "warn", message: `${w}: no amplification` });
    if (!Number.isNaN(c) && c > s.lateCq)
      add({ ...base, rule: "late-cq", severity: "warn", message: `${w}: late Cq ${fmt(c)} (> ${s.lateCq})` });
  }

  // ---- targets: efficiency, Tm
  const byTarget = new Map<string, string[]>();
  for (const w of active) {
    const t = targetOf(w);
    if (t) byTarget.set(t, [...(byTarget.get(t) ?? []), w]);
  }
  const targets: TargetQc[] = [];
  for (const [t, ws] of [...byTarget].sort(([a], [b]) => natural(a, b))) {
    const positive = ws.filter((w) => !NEGATIVE.has(info(w).type));
    const amplified = positive.filter((w) => !Number.isNaN(cqOf(w)));
    const effs = amplified.map((w) => an.efficiency[idx.get(w)!]).filter((v) => !Number.isNaN(v));
    const tms = amplified.map((w) => an.tm[idx.get(w)!]).filter((v) => !Number.isNaN(v));
    const negCqs = ws.filter((w) => NEGATIVE.has(info(w).type)).map(cqOf).filter((v) => !Number.isNaN(v));
    const meanEff = effs.length ? effs.reduce((a, b) => a + b, 0) / effs.length : NaN;
    targets.push({
      target: t, nWells: ws.length, nAmplified: amplified.length, meanEfficiency: meanEff,
      medianTm: tms.length ? median(tms) : NaN, lowestNegativeCq: negCqs.length ? Math.min(...negCqs) : NaN,
    });
    if (!Number.isNaN(meanEff) && (meanEff < s.effMin || meanEff > s.effMax))
      add({ rule: "efficiency", severity: "warn", wells: amplified, target: t, sample: "",
        message: `${t}: mean efficiency ${fmt(meanEff)} outside ${s.effMin}–${s.effMax} (${effs.length} wells)` });
    const want = named ? expectedTm[t] : undefined;
    if (want !== undefined && tms.length && Math.abs(median(tms) - want) > s.tmTolerance)
      add({ rule: "tm-expected", severity: "warn", wells: amplified, target: t, sample: "",
        message: `${t}: melts at ${fmt(median(tms), 1)} °C; the assay library expects ${fmt(want, 1)} °C` });
    // Tm of each amplified well (negatives included: a primer dimer shows here) vs the others of its target
    if (named) {
      for (const w of ws) {
        const tm = an.tm[idx.get(w)!];
        if (Number.isNaN(tm)) continue;
        const others = amplified.filter((o) => o !== w).map((o) => an.tm[idx.get(o)!]).filter((v) => !Number.isNaN(v));
        if (others.length < 2) continue;
        const ref = median(others);
        if (Math.abs(tm - ref) > s.tmTolerance)
          add({ rule: "tm-off", severity: "warn", wells: [w], target: t, sample: info(w).sample,
            message: `${w}: Tm ${fmt(tm, 1)} °C, target ${t} melts at ${fmt(ref, 1)} °C` });
      }
    }
  }

  // ---- replicate groups (needs a layout)
  const replicates: ReplicateQc[] = [];
  const suggested: string[] = [];
  if (named) {
    const groups = new Map<string, { d: ReturnType<typeof info>; wells: string[]; excluded: string[] }>();
    WELLS.forEach((w) => {
      const d = layout[w];
      if (!d || !d.sample || !d.target || !TEMPLATE.has(d.type)) return;
      const key = [d.sample, d.target, d.type].join("\u0000");
      const g = groups.get(key) ?? { d, wells: [], excluded: [] };
      (exclude.has(w) ? g.excluded : g.wells).push(w);
      groups.set(key, g);
    });
    for (const { d, wells, excluded } of groups.values()) {
      const withCq = wells.filter((w) => !Number.isNaN(cqOf(w)));
      const v = withCq.map(cqOf);
      const n = v.length;
      const m = n ? v.reduce((a, b) => a + b, 0) / n : NaN;
      const sd = n > 1 ? Math.sqrt(v.reduce((acc, x) => acc + (x - m) ** 2, 0) / (n - 1)) : NaN;
      let outlier: string | null = null;
      if (n >= 3 && sd > s.maxReplicateSd) {
        let worst = 0;
        for (const w of withCq) {
          const dev = Math.abs(cqOf(w) - median(withCq.filter((o) => o !== w).map(cqOf)));
          if (dev > worst) { worst = dev; outlier = w; }
        }
        if (worst <= s.outlierCq) outlier = null;
      }
      replicates.push({
        sample: d.sample, target: d.target, type: d.type, wells, excluded, n, nNoCq: wells.length - n,
        meanCq: m, sdCq: sd, semCq: n > 1 ? sd / Math.sqrt(n) : NaN,
        rangeCq: n ? Math.max(...v) - Math.min(...v) : NaN, outlier,
      });
      if (sd > s.maxReplicateSd)
        add({ rule: "replicate-sd", severity: "warn", wells, target: d.target, sample: d.sample,
          message: `${d.sample} / ${d.target}: Cq SD ${fmt(sd)} (> ${s.maxReplicateSd}) over ${n} wells` });
      if (outlier) {
        suggested.push(outlier);
        add({ rule: "outlier", severity: "warn", wells: [outlier], target: d.target, sample: d.sample,
          message: `${outlier}: Cq ${fmt(cqOf(outlier))} vs ${fmt(median(withCq.filter((o) => o !== outlier).map(cqOf)))} for the other ${d.sample} / ${d.target} wells` });
      }
    }
    replicates.sort((a, b) => natural(a.target, b.target) || natural(a.sample, b.sample));
  }

  // ---- standard curves
  const curves = named ? standardCurves(an.cq, layout, exclude) : [];
  for (const c of curves) {
    if (!Number.isFinite(c.slope)) continue;
    const wells = c.points.map((p) => p.well);
    if (c.r2 < s.stdMinR2)
      add({ rule: "std-r2", severity: "warn", wells, target: c.target, sample: "",
        message: `${c.target}: standard curve R² ${c.r2.toFixed(3)} (< ${s.stdMinR2})` });
    if (c.efficiency < s.stdEffMin || c.efficiency > s.stdEffMax)
      add({ rule: "std-efficiency", severity: "warn", wells, target: c.target, sample: "",
        message: `${c.target}: standard curve efficiency ${c.efficiencyPct.toFixed(1)} % (E = ${c.efficiency.toFixed(3)}) outside ${s.stdEffMin}–${s.stdEffMax}` });
  }

  const byWell = new Map<string, QcFlag[]>();
  for (const f of flags) for (const w of f.wells) byWell.set(w, [...(byWell.get(w) ?? []), f]);
  return {
    flags, byWell, replicates, targets, suggestedExclusions: suggested, standardCurves: curves,
    counts: { fail: flags.filter((f) => f.severity === "fail").length, warn: flags.filter((f) => f.severity === "warn").length },
  };
}

function median(v: number[]): number {
  const a = [...v].sort((x, y) => x - y), k = a.length >> 1;
  return a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2;
}

function natural(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}
