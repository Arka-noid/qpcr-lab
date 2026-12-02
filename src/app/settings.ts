// Per-run correction settings and the single place where a run is analysed
// with them. Extend CorrectionSettings here (and in analyseRun) when new
// options are added.

import { WELLS, type Layout, analyse, DEFAULT_ANALYSIS, type AnalysisOptions, type Analysis, type Run } from "../core";

export type BaselineSettings = Required<AnalysisOptions>;

export interface CorrectionSettings {
  wellFactors: boolean;
  targetThresholds?: Record<string, number>;
  threshold: number | null; // null = automatic (10 x median baseline noise)
  baseline: BaselineSettings;
}

export const DEFAULT_SETTINGS: CorrectionSettings = { wellFactors: true, threshold: null, baseline: DEFAULT_ANALYSIS };

/** The run as analysed: with or without the instrument's well factors. */
export function effectiveRun(run: Run, s: CorrectionSettings): Run {
  return s.wellFactors && run.wellFactors ? run : { ...run, amp: run.ampRaw, melt: run.meltRaw, wellFactors: null };
}

export interface Analysed {
  eff: Run;          // the run as analysed
  settings: CorrectionSettings;
  an: Analysis;
}

/** All analysis in the UI goes through here. */
export function analyseRun(run: Run, settings: CorrectionSettings, layout: Layout): Analysed {
  const eff = effectiveRun(run, settings);
  const overrides = new Map<number, number[]>();
  const levels = settings.targetThresholds;
  if (levels) WELLS.forEach((w, i) => {
    const level = levels[layout[w]?.target];
    if (!Number.isFinite(level) || level <= 0) return;
    if (!overrides.has(level)) overrides.set(level, []);
    overrides.get(level)!.push(i);
  });
  const an = analyse(eff, settings.threshold, settings.baseline, overrides);
  an.targetThresholds = levels;
  return { eff, settings, an };
}

/** Short human description of the baseline settings, e.g. for the stats line and CSV. */
export function baselineText(b: BaselineSettings): string {
  const d = DEFAULT_ANALYSIS;
  const adaptive = `adaptive baseline${b.span !== d.span || b.gap !== d.gap || b.first !== d.first || b.last !== d.last
    ? ` (${b.span} cycles ending ${b.gap} before Cq, from cycle ${b.first}; first pass ${b.first}–${b.last})` : ""}`;
  const text = b.baseline === "fixed" ? `fixed baseline, cycles ${b.first}–${b.last}` : adaptive;
  return text + (b.minRise !== d.minRise ? `; amplified if final RFU ≥ ${b.minRise} × threshold` : "");
}

/** Keeps baseline numbers usable for a run with `nCycles` cycles (the fits need >= 4 points). */
export function clampBaseline(b: BaselineSettings, nCycles: number): BaselineSettings {
  const int = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
  const first = int(b.first, 1, nCycles - 8);
  return {
    ...b,
    first,
    last: int(b.last, first + 3, nCycles - 3),
    span: int(b.span, 4, 20),
    gap: int(b.gap, 0, 10),
    minRise: Math.min(1000, Math.max(1, b.minRise)),
  };
}
