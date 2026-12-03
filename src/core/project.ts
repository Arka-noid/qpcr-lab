// Project files: everything needed to redo an analysis, as JSON, without the
// raw data. The run files (.zpcr) stay separate; each run is identified by
// name and SHA-256 of its bytes, so reopening a project can tell whether the
// same file was loaded. Anything read from a project file is checked and
// cleaned: unknown or malformed fields fall back to defaults.

import { DEFAULT_ANALYSIS, type AnalysisOptions } from "./analysis";
import { WELL_TYPES, normaliseWell, type Layout, type WellInfo, type WellType } from "./layout";
import type { Scaling } from "./expression";
import { DEFAULT_QC, type QcSettings } from "./qc";
import type { Assay } from "./suggest";

export const PROJECT_FORMAT = "qpcr-lab-project";
export const PROJECT_VERSION = 3; // 3: target thresholds
// Version 2 added gene expression choices.

export interface ProjectSettings {
  wellFactors: boolean;
  targetThresholds?: Record<string, number>;
  threshold: number | null;
  baseline: Required<AnalysisOptions>;
}

export interface ProjectRun {
  name: string;
  sha256: string;          // of the .zpcr file; "" if unknown
  layout: Layout;
  excluded: string[];
  settings: ProjectSettings;
}

export const EFFICIENCY_MODES = ["assume", "measured", "standard", "library", "custom"] as const;
export const CHART_KINDS = ["rne", "bar", "box", "volcano", "scatter", "cluster", "heatmap"] as const;
export type EfficiencyMode = (typeof EFFICIENCY_MODES)[number];
export type ChartKind = (typeof CHART_KINDS)[number];

/** Choices made in the Gene expression tab. null = the app's automatic default for the data shown. */
export interface ExpressionChoices {
  source: "run" | "study";
  studyRuns: string[] | null;        // null = every open run with a layout
  calibrators: string[] | null;      // null = every detected calibrator
  references: string[] | null;       // null = library reference flags, else names that look like reference genes
  control: string | null;            // null = automatic, which is no control; "" = no control
  scaleTo: Scaling;                  // "none" = unscaled (the default)
  tTest: "welch" | "student";
  efficiency: EfficiencyMode | null; // null = "library" if the library has efficiencies, else "assume"
  customEfficiencies: Record<string, number>;
  chart: ChartKind;
  errorBars: "sd" | "sem" | "ci";
  errorMultiple: number;             // 1, 2 or 3
  foldThreshold: number;
  pThreshold: number;
  volcanoCondition: string;          // "" = all conditions
  clusterBy: "both" | "targets" | "samples" | "none";
  colours: "red-green" | "red-blue";
  scatterX: string;                  // "" = automatic
  scatterY: string;
  heatPlate: string;
}

export const DEFAULT_EXPRESSION: ExpressionChoices = {
  source: "run", studyRuns: null, calibrators: null, references: null, control: null, scaleTo: "none", tTest: "welch",
  efficiency: null, customEfficiencies: {}, chart: "rne", errorBars: "sd", errorMultiple: 1, foldThreshold: 2, pThreshold: 0.05,
  volcanoCondition: "", clusterBy: "both", colours: "red-green", scatterX: "", scatterY: "", heatPlate: "",
};

export interface Project {
  format: typeof PROJECT_FORMAT;
  version: number;
  app: string;             // app version that wrote it
  saved: string;           // ISO date
  runs: ProjectRun[];
  qc: QcSettings;
  assays: Assay[];
  expression: ExpressionChoices;
}

export function makeProject(app: string, runs: ProjectRun[], qc: QcSettings, assays: Assay[],
  expression: ExpressionChoices = DEFAULT_EXPRESSION, saved = new Date()): Project {
  return { format: PROJECT_FORMAT, version: PROJECT_VERSION, app, saved: saved.toISOString(), runs, qc, assays, expression };
}

export function projectToJson(p: Project): string {
  return JSON.stringify(p, null, 1) + "\n";
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "");
const num = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null;

function cleanLayout(v: unknown): Layout {
  const out: Layout = {};
  if (!isObj(v)) return out;
  for (const [k, d] of Object.entries(v)) {
    const w = normaliseWell(k);
    if (!w || !isObj(d)) continue;
    const type = (WELL_TYPES as readonly string[]).includes(str(d.type)) ? (str(d.type) as WellType) : "";
    const info: WellInfo = { sample: str(d.sample), target: str(d.target), type, condition: str(d.condition) };
    const q = num(d.quantity, Number.MIN_VALUE, Number.MAX_VALUE);
    if (q !== null) info.quantity = q;
    out[w] = info;
  }
  return out;
}

function cleanSettings(v: unknown): ProjectSettings {
  const s = isObj(v) ? v : {};
  const b = isObj(s.baseline) ? s.baseline : {};
  const d = DEFAULT_ANALYSIS;
  return {
    wellFactors: typeof s.wellFactors === "boolean" ? s.wellFactors : true,
    ...(isObj(s.targetThresholds) && { targetThresholds: Object.fromEntries(Object.entries(s.targetThresholds)
      .filter((entry): entry is [string, number] => !!entry[0] && typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0)) }),
    threshold: num(s.threshold, Number.MIN_VALUE, 1e9),
    baseline: {
      baseline: b.baseline === "fixed" ? "fixed" : "adaptive",
      first: num(b.first, 1, 100) ?? d.first,
      last: num(b.last, 2, 100) ?? d.last,
      span: num(b.span, 2, 50) ?? d.span,
      gap: num(b.gap, 0, 50) ?? d.gap,
      minRise: num(b.minRise, 1, 1000) ?? d.minRise,
    },
  };
}

const oneOf = <T extends string>(v: unknown, opts: readonly T[], d: T): T => ((opts as readonly unknown[]).includes(v) ? (v as T) : d);
const names = (v: unknown): string[] | null =>
  Array.isArray(v) ? [...new Set(v.map(str).filter(Boolean))].slice(0, 1000) : null;

function cleanExpression(v: unknown): ExpressionChoices {
  if (!isObj(v)) return { ...DEFAULT_EXPRESSION };
  const d = DEFAULT_EXPRESSION;
  const custom: Record<string, number> = {};
  if (isObj(v.customEfficiencies))
    for (const [t, e] of Object.entries(v.customEfficiencies)) { const x = num(e, 1, 3); if (t && x !== null) custom[t.slice(0, 200)] = x; }
  return {
    source: oneOf(v.source, ["run", "study"], d.source),
    studyRuns: names(v.studyRuns),
    calibrators: names(v.calibrators),
    references: names(v.references),
    control: typeof v.control === "string" ? str(v.control) : null,
    scaleTo: oneOf(v.scaleTo, ["control", "highest", "lowest", "average", "none"], d.scaleTo),
    tTest: oneOf(v.tTest, ["welch", "student"], d.tTest),
    efficiency: (EFFICIENCY_MODES as readonly unknown[]).includes(v.efficiency) ? (v.efficiency as EfficiencyMode) : null,
    customEfficiencies: custom,
    chart: oneOf(v.chart, CHART_KINDS, d.chart),
    errorBars: oneOf(v.errorBars, ["sd", "sem", "ci"], d.errorBars),
    errorMultiple: [1, 2, 3].includes(v.errorMultiple as number) ? (v.errorMultiple as number) : d.errorMultiple,
    foldThreshold: num(v.foldThreshold, 1, 1e6) ?? d.foldThreshold,
    pThreshold: num(v.pThreshold, 1e-6, 1) ?? d.pThreshold,
    volcanoCondition: str(v.volcanoCondition),
    clusterBy: oneOf(v.clusterBy, ["both", "targets", "samples", "none"], d.clusterBy),
    colours: oneOf(v.colours, ["red-green", "red-blue"], d.colours),
    scatterX: str(v.scatterX),
    scatterY: str(v.scatterY),
    heatPlate: str(v.heatPlate),
  };
}

/** Read a project file. Throws for files that are not projects; cleans everything else. */
export function parseProject(text: string): { project: Project; warnings: string[] } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("Not a project file: the JSON could not be read."); }
  if (!isObj(raw) || raw.format !== PROJECT_FORMAT) throw new Error("Not a qPCR Lab project file.");
  const warnings: string[] = [];
  const version = num(raw.version, 1, 1e6) ?? 1;
  if (version > PROJECT_VERSION) warnings.push(`Project written by a newer version (format ${version}); some settings may be ignored.`);
  const runs: ProjectRun[] = [];
  const seen = new Set<string>();
  for (const r of Array.isArray(raw.runs) ? raw.runs : []) {
    if (!isObj(r) || !str(r.name) || seen.has(str(r.name))) continue;
    seen.add(str(r.name));
    const sha = str(r.sha256);
    runs.push({
      name: str(r.name),
      sha256: /^[0-9a-f]{64}$/.test(sha) ? sha : "",
      layout: cleanLayout(r.layout),
      excluded: (Array.isArray(r.excluded) ? r.excluded : []).map((w) => normaliseWell(str(w))).filter((w): w is string => !!w),
      settings: cleanSettings(r.settings),
    });
  }
  const q = isObj(raw.qc) ? raw.qc : {};
  const qc = Object.fromEntries(Object.entries(DEFAULT_QC).map(([k, dv]) => [k, num(q[k], 0, 1e6) ?? dv])) as unknown as QcSettings;
  const assays: Assay[] = (Array.isArray(raw.assays) ? raw.assays : []).filter(isObj).filter((a) => str(a.name)).map((a) => ({
    name: str(a.name), tm: num(a.tm, 0, 120), efficiency: num(a.efficiency, 0.5, 3), reference: a.reference === true,
  }));
  const expression = cleanExpression(raw.expression); // absent in version 1 files: defaults
  return { project: { format: PROJECT_FORMAT, version, app: str(raw.app), saved: str(raw.saved), runs, qc, assays, expression }, warnings };
}

/** SHA-256 of a run file, hex. Uses the browser's (or Node's) Web Crypto; "" if unavailable. */
export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  try {
    const d = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}
