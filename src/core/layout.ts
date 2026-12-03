// Plate layouts: what is in each well (sample, target, type, condition).
//
// CSV format (same as the original Python plate editor, plus optional
// "condition" and "quantity" columns):  well,row,column,sample,target,type,condition,quantity
// Maestro-style exports are also accepted on import: columns named Well,
// Sample, Target and Content (Unkn / NTC / Std / NRT / Pos Ctrl / Neg Ctrl),
// with wells written A1 or A01.

import { N_COLS, ROWS, WELLS, rowCol } from "./plate";

export const WELL_TYPES = ["Unknown", "NTC", "NRT", "Standard", "Positive control", "Empty"] as const;
export type WellType = (typeof WELL_TYPES)[number] | "";

export interface WellInfo {
  sample: string;
  target: string;
  type: WellType;
  /** Biological group the sample belongs to (e.g. "treated"); blank = the sample itself. */
  condition: string;
  /** Starting quantity of a Standard well (any unit, e.g. copies or ng); absent = none. */
  quantity?: number;
}

export type Layout = Record<string, WellInfo>; // keyed by well name; absent = unassigned

export const emptyWell = (): WellInfo => ({ sample: "", target: "", type: "", condition: "" });

export function isEmptyInfo(d: WellInfo | undefined): boolean {
  return !d || (!d.sample && !d.target && !d.type && !d.condition && d.quantity === undefined);
}

/** Drop wells with nothing assigned. */
export function compact(layout: Layout): Layout {
  return Object.fromEntries(Object.entries(layout).filter(([, d]) => !isEmptyInfo(d)));
}

// ------------------------------------------------------------------ editing

export interface ApplyFields {
  sample?: string;
  target?: string;
  type?: WellType;
  condition?: string;
}

export interface NumberingOptions {
  replicates: number;     // wells per number
  groupSamples?: boolean;   // assign one numbered sample per contiguous replicate group
  start: number;          // first number
  order: "row" | "col";   // fill across rows or down columns
}

/** Wells sorted in fill order. */
export function orderWells(wells: Iterable<string>, order: "row" | "col"): string[] {
  return [...wells].sort((a, b) => {
    const [ra, ca] = rowCol(a), [rb, cb] = rowCol(b);
    return order === "col" ? ca - cb || ra - rb : ra - rb || ca - cb;
  });
}

/**
 * Assign fields to wells. Empty / undefined fields are left unchanged.
 * A "#" in sample or condition is replaced by a running number that advances
 * every `replicates` wells, in the chosen fill order.
 * Returns a new layout and the next free number.
 */
export function applyToWells(
  layout: Layout, wells: Iterable<string>, f: ApplyFields,
  num: NumberingOptions = { replicates: 1, start: 1, order: "row" },
): { layout: Layout; next: number } {
  const out: Layout = { ...layout };
  const list = orderWells(wells, num.order);
  const reps = Math.max(1, Math.floor(num.replicates) || 1);
  let group = num.start - 1;
  let groupSize = 0;
  let previousLine = -1, previousPosition = -2;
  list.forEach((w, i) => {
    const d = { ...(out[w] ?? emptyWell()) };
    let n = String(num.start + Math.floor(i / reps));
    if (num.groupSamples) {
      const [row, col] = rowCol(w);
      const line = num.order === "col" ? col : row;
      const position = num.order === "col" ? row : col;
      if (line !== previousLine || position !== previousPosition + 1 || groupSize === reps) {
        group++;
        groupSize = 0;
      }
      groupSize++;
      previousLine = line;
      previousPosition = position;
      n = String(group);
      const sample = f.sample?.trim() || "Sample";
      d.sample = sample.includes("#") ? sample.replace(/#/g, n) : `${sample} ${n}`;
    } else if (f.sample) d.sample = f.sample.replace(/#/g, n);
    if (f.target) d.target = f.target;
    if (f.type) d.type = f.type;
    if (f.condition) d.condition = f.condition.replace(/#/g, n);
    out[w] = d;
  });
  const numbered = (f.sample ?? "").includes("#") || (f.condition ?? "").includes("#");
  return { layout: out, next: num.groupSamples && list.length ? group + 1 : numbered ? num.start + Math.ceil(list.length / reps) : num.start };
}

export interface DilutionOptions {
  start: number;          // quantity of the first (most concentrated) level
  factor: number;         // each level is start / factor^k (e.g. 10 for a 10-fold series)
  replicates: number;     // wells per level
  order: "row" | "col";   // fill across rows or down columns
}

/**
 * Mark wells as a Standard dilution series: in fill order, every `replicates`
 * wells form one level with quantity start / factor^level. Other fields are kept.
 */
export function applyDilutionSeries(layout: Layout, wells: Iterable<string>, o: DilutionOptions): Layout {
  const out: Layout = { ...layout };
  const reps = Math.max(1, Math.floor(o.replicates) || 1);
  orderWells(wells, o.order).forEach((w, i) => {
    const level = Math.floor(i / reps);
    const q = o.start / o.factor ** level;
    out[w] = { ...(out[w] ?? emptyWell()), type: "Standard", quantity: Number(q.toPrecision(12)) };
  });
  return out;
}

export function clearWells(layout: Layout, wells: Iterable<string>): Layout {
  const out = { ...layout };
  for (const w of wells) delete out[w];
  return out;
}

/** Paste a tab-separated grid (e.g. copied from Excel) starting at `topLeft`. */
export function pasteGrid(layout: Layout, text: string, topLeft: string, field: "sample" | "target" | "condition"): Layout {
  const out = { ...layout };
  const [r0, c0] = rowCol(topLeft);
  const lines = text.replace(/\r/g, "").replace(/\n$/, "").split("\n");
  lines.forEach((line, i) => line.split("\t").forEach((v, j) => {
    const r = r0 + i, c = c0 + j;
    if (r >= ROWS.length || c >= N_COLS) return;
    const w = `${ROWS[r]}${c + 1}`;
    const d = { ...(out[w] ?? emptyWell()), [field]: v.trim() };
    if (isEmptyInfo(d)) delete out[w];
    else out[w] = d;
  }));
  return out;
}

// ------------------------------------------------------------------ CSV

export function layoutToCsv(layout: Layout): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = ["well,row,column,sample,target,type,condition,quantity"];
  for (const w of WELLS) {
    const d = layout[w] ?? emptyWell();
    lines.push([w, w[0], w.slice(1), d.sample, d.target, d.type, d.condition, d.quantity ?? ""].map(String).map(esc).join(","));
  }
  return lines.join("\n") + "\n";
}

const CONTENT_TYPES: [RegExp, WellType][] = [
  [/^ntc|no template|neg ctrl|negative/i, "NTC"],
  [/^nrt|no rt|-rt|minus rt/i, "NRT"],
  [/^std|standard/i, "Standard"],
  [/^pos|positive/i, "Positive control"],
  [/^unkn|unknown|sample/i, "Unknown"],
  [/^empty/i, "Empty"],
];

function toType(v: string): WellType {
  const s = v.trim();
  if (!s) return "";
  return CONTENT_TYPES.find(([re]) => re.test(s))?.[1] ?? "Unknown";
}

/** Normalise "A01", "a1", " A1 " to "A1"; returns null if not a 384-well name. */
export function normaliseWell(v: string): string | null {
  const m = v.trim().toUpperCase().match(/^([A-P])0*(\d{1,2})$/);
  if (!m) return null;
  const c = Number(m[2]);
  return c >= 1 && c <= N_COLS ? `${m[1]}${c}` : null;
}

export interface ImportResult {
  layout: Layout;
  wells: number;     // wells with something assigned
  skipped: number;   // rows whose well could not be read
}

/** Parse our CSV, or a Maestro-style export (comma, semicolon or tab separated). */
export function layoutFromCsv(text: string): ImportResult {
  const rows = parseDelimited(text);
  const headerIdx = rows.findIndex((r) => r.some((c) => /^well$/i.test(c.trim())));
  if (headerIdx < 0) throw new Error("No 'Well' column found in this file.");
  const head = rows[headerIdx].map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const iWell = col("well"), iSample = col("sample", "sample name"), iTarget = col("target", "target name", "gene");
  const iType = col("type", "content", "sample type"), iCond = col("condition", "biological set name", "group");
  const iQty = col("quantity", "starting quantity", "starting quantity (sq)", "sq", "concentration");
  const layout: Layout = {};
  let skipped = 0;
  for (const r of rows.slice(headerIdx + 1)) {
    if (r.every((c) => !c.trim())) continue;
    const w = normaliseWell(r[iWell] ?? "");
    if (!w) { skipped++; continue; }
    const d: WellInfo = {
      sample: iSample >= 0 ? (r[iSample] ?? "").trim() : "",
      target: iTarget >= 0 ? (r[iTarget] ?? "").trim() : "",
      type: iType >= 0 ? toType(r[iType] ?? "") : "",
      condition: iCond >= 0 ? (r[iCond] ?? "").trim() : "",
    };
    const q = iQty >= 0 ? Number((r[iQty] ?? "").trim().replace(",", ".")) : NaN;
    if ((r[iQty] ?? "").trim() !== "" && Number.isFinite(q) && q > 0) d.quantity = q;
    // Multi-dye exports list a well once per dye; keep the first non-empty entry.
    if (!isEmptyInfo(d) && isEmptyInfo(layout[w])) layout[w] = d;
  }
  return { layout, wells: Object.keys(layout).length, skipped };
}

/** Split delimited text into rows (quotes as in CSV). Without `delim`, the most frequent of , ; tab in the first lines. */
export function parseDelimited(text: string, delim?: string): string[][] {
  const clean = text.replace(/^﻿/, "");
  const firstLines = clean.split(/\r?\n/).slice(0, 30).join("\n");
  delim ??= [",", ";", "\t"].sort((a, b) => count(firstLines, b) - count(firstLines, a))[0];
  const out: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); out.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

function count(s: string, ch: string): number {
  return s.split(ch).length - 1;
}
