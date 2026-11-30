// Helpers for naming wells: plate-structure detection from melt peaks, an
// assay library (expected Tm / efficiency per primer pair) and matching
// wells against it. TypeScript only (UI support, not part of the analysis).
//
// Structure detection: wells that share a product melt at the same
// temperature, and plates are usually laid out with one target per block of
// adjacent columns (or rows) and one sample per row (or column). We look at the
// median Tm of the amplified wells on every column and every row, keep the
// orientation whose lines are the most uniform, group adjacent lines with
// similar Tm into blocks, and split blocks that are a multiple of the
// typical block width (two neighbouring targets that happen to melt alike).

import { N_COLS, N_ROWS, WELLS } from "./plate";
import type { Analysis } from "./analysis";
import type { Layout, WellType } from "./layout";

// ------------------------------------------------------------------ structure

export interface Block {
  lines: number[];   // 0-based column indices (orientation "cols") or row indices ("rows")
  tm: number;        // median Tm of the block's amplified wells
  wells: string[];   // amplified wells in the block
}

export interface PlateStructure {
  orientation: "cols" | "rows"; // targets in blocks of columns, samples along rows (or the reverse)
  blocks: Block[];
  sampleLines: number[];        // rows ("cols") or columns ("rows") holding amplified wells
  replicates: number;           // typical block width
  unassigned: string[];         // wells inside blocks x sample lines that did not amplify
}

const median = (v: number[]) => {
  const a = [...v].sort((x, y) => x - y), k = a.length >> 1;
  return a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2;
};

export function detectStructure(an: Analysis, tmGap = 1.0): PlateStructure | null {
  const amp = WELLS.map((_, i) => i).filter((i) => !Number.isNaN(an.cq[i]) && !Number.isNaN(an.tm[i]));
  if (amp.length < 6) return null;
  const pos = (i: number) => [Math.floor(i / N_COLS), i % N_COLS]; // [row, col]

  const tryOrientation = (o: "cols" | "rows") => {
    const nLines = o === "cols" ? N_COLS : N_ROWS;
    const line = (i: number) => (o === "cols" ? pos(i)[1] : pos(i)[0]);
    const byLine: number[][] = Array.from({ length: nLines }, () => []);
    amp.forEach((i) => byLine[line(i)].push(an.tm[i]));
    const med = byLine.map((t) => (t.length >= 2 ? median(t) : NaN));
    // how uniform each line is: median absolute deviation of Tm, then the median over lines
    const devs = byLine.flatMap((t, L) => (Number.isNaN(med[L]) ? [] : [median(t.map((x) => Math.abs(x - med[L])))]));
    const spread = devs.length ? median(devs) : Infinity;
    return { o, med, spread, line };
  };
  const c = tryOrientation("cols"), r = tryOrientation("rows");
  const best = r.spread < c.spread ? r : c;
  const { o, med, line } = best;

  // contiguous runs of lines with similar Tm
  let runs: number[][] = [];
  let cur: number[] = [];
  med.forEach((m, L) => {
    if (Number.isNaN(m)) { if (cur.length) runs.push(cur); cur = []; return; }
    if (cur.length && Math.abs(m - med[cur[cur.length - 1]]) > tmGap) { runs.push(cur); cur = []; }
    cur.push(L);
  });
  if (cur.length) runs.push(cur);
  if (!runs.length) return null;

  // typical width; split runs that are an exact multiple of it
  const counts = new Map<number, number>();
  runs.forEach((x) => counts.set(x.length, (counts.get(x.length) ?? 0) + 1));
  const width = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  if (width > 1) {
    runs = runs.flatMap((x) => (x.length > width && x.length % width === 0
      ? Array.from({ length: x.length / width }, (_, k) => x.slice(k * width, (k + 1) * width)) : [x]));
  }

  const blocks: Block[] = runs.map((lines) => {
    const ws = amp.filter((i) => lines.includes(line(i)));
    return { lines, tm: median(ws.map((i) => an.tm[i])), wells: ws.map((i) => WELLS[i]) };
  });
  const cross = (i: number) => (o === "cols" ? pos(i)[0] : pos(i)[1]);
  const inBlock = new Set(blocks.flatMap((b) => b.wells.map((w) => WELLS.indexOf(w))));
  const sampleLines = [...new Set([...inBlock].map(cross))].sort((a, b) => a - b);
  const unassigned: string[] = [];
  for (const b of blocks) for (const L of b.lines) for (const s of sampleLines) {
    const i = o === "cols" ? s * N_COLS + L : L * N_COLS + s;
    if (!inBlock.has(i)) unassigned.push(WELLS[i]);
  }
  return { orientation: o, blocks, sampleLines, replicates: width, unassigned };
}

/**
 * Layout for the amplified wells of a detected structure: block k gets
 * targetNames[k], sample line j (index into sampleLines) gets sampleNames[j].
 * Blank names leave that field empty.
 */
export function proposeLayout(s: PlateStructure, targetNames: string[], sampleNames: string[], type: WellType = "Unknown"): Layout {
  const out: Layout = {};
  s.blocks.forEach((b, k) => {
    for (const w of b.wells) {
      const i = WELLS.indexOf(w);
      const crossLine = s.orientation === "cols" ? Math.floor(i / N_COLS) : i % N_COLS;
      const j = s.sampleLines.indexOf(crossLine);
      out[w] = { sample: sampleNames[j] ?? "", target: targetNames[k] ?? "", type, condition: "" };
    }
  });
  return out;
}

// ------------------------------------------------------------------ assay library

export interface Assay {
  name: string;               // target / gene name as used in layouts
  tm: number | null;          // expected melt peak (C)
  efficiency: number | null;  // 2.0 = 100 %
  reference: boolean;         // use as a reference gene by default
}

export interface AssayMatch { assay: Assay; delta: number }

/** Library assays whose expected Tm lies within `tol` C of `tm`, closest first. */
export function matchAssays(tm: number, assays: Assay[], tol = 1.0): AssayMatch[] {
  if (Number.isNaN(tm)) return [];
  return assays
    .filter((a): a is Assay & { tm: number } => a.tm !== null && Math.abs(a.tm - tm) <= tol)
    .map((a) => ({ assay: a, delta: tm - a.tm }))
    .sort((x, y) => Math.abs(x.delta) - Math.abs(y.delta));
}

const NEG = new Set<WellType>(["NTC", "NRT", "Empty"]);

/** Per named target on this plate: median Tm and mean efficiency of its amplified sample wells. */
export function learnAssays(an: Analysis, layout: Layout): (Assay & { n: number })[] {
  const by = new Map<string, number[]>();
  WELLS.forEach((w, i) => {
    const d = layout[w];
    if (!d?.target || NEG.has(d.type) || Number.isNaN(an.cq[i])) return;
    by.set(d.target, [...(by.get(d.target) ?? []), i]);
  });
  return [...by].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([name, idx]) => {
    const tms = idx.map((i) => an.tm[i]).filter((v) => !Number.isNaN(v));
    const effs = idx.map((i) => an.efficiency[i]).filter((v) => !Number.isNaN(v));
    return {
      name,
      tm: tms.length ? Math.round(median(tms) * 10) / 10 : null,
      efficiency: effs.length ? Math.round((effs.reduce((a, b) => a + b, 0) / effs.length) * 1000) / 1000 : null,
      reference: isLikelyReference(name),
      n: idx.length,
    };
  });
}

/** Merge `add` into `lib` by name (case-insensitive): new values replace old ones, missing values are kept. */
export function mergeAssays(lib: Assay[], add: Assay[]): Assay[] {
  const out = [...lib];
  for (const a of add) {
    const k = out.findIndex((x) => x.name.toLowerCase() === a.name.toLowerCase());
    if (k < 0) out.push({ name: a.name, tm: a.tm, efficiency: a.efficiency, reference: a.reference });
    else out[k] = { ...out[k], tm: a.tm ?? out[k].tm, efficiency: a.efficiency ?? out[k].efficiency };
  }
  return out.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
}

export function assaysToCsv(assays: Assay[]): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return ["name,tm_C,efficiency,reference",
    ...assays.map((a) => [esc(a.name), a.tm ?? "", a.efficiency ?? "", a.reference ? "yes" : ""].join(","))].join("\n") + "\n";
}

export function assaysFromCsv(text: string): Assay[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  // delimiter: whichever of , ; tab the header uses most (";" files often use decimal commas)
  const delim = [",", ";", "\t"].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
  const split = (l: string) => {
    const out: string[] = [];
    let cell = "", q = false;
    for (let i = 0; i < l.length; i++) {
      const ch = l[i];
      if (q) { if (ch === '"' && l[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
      else if (ch === '"') q = true;
      else if (ch === delim) { out.push(cell); cell = ""; }
      else cell += ch;
    }
    out.push(cell);
    return out.map((c) => c.trim());
  };
  const head = split(lines[0]).map((h) => h.toLowerCase());
  const col = (...n: string[]) => head.findIndex((h) => n.includes(h));
  const iName = col("name", "target", "gene", "assay"), iTm = col("tm_c", "tm", "tm (c)", "tm (°c)");
  const iEff = col("efficiency", "e"), iRef = col("reference", "ref");
  if (iName < 0) throw new Error("No 'name' (or 'target' / 'gene') column found.");
  const num = (v: string | undefined) => {
    const x = Number((v ?? "").replace(",", "."));
    return v && v.trim() !== "" && Number.isFinite(x) ? x : null;
  };
  return lines.slice(1).map(split).filter((r) => r[iName]).map((r) => ({
    name: r[iName],
    tm: iTm >= 0 ? num(r[iTm]) : null,
    efficiency: iEff >= 0 ? num(r[iEff]) : null,
    reference: iRef >= 0 ? /^(y|yes|true|1|x)$/i.test(r[iRef] ?? "") : false,
  }));
}

// ------------------------------------------------------------------ gene names

/**
 * Commonly used qPCR reference genes (human symbols; mouse/rat use the same
 * letters with only the first capitalised, e.g. Gapdh). Used for name
 * suggestions and to guess which targets are references.
 */
export const REFERENCE_GENES = [
  "ACTB", "B2M", "EEF1A1", "GAPDH", "GUSB", "HMBS", "HPRT1", "PGK1", "PPIA", "RPL13A", "RPLP0",
  "SDHA", "TBP", "TFRC", "TUBB", "UBC", "YWHAZ", "18S rRNA",
];

export function isLikelyReference(name: string): boolean {
  const n = name.trim().toUpperCase();
  return REFERENCE_GENES.some((g) => g.toUpperCase() === n) || /^(RPL\d+A?|RPS\d+|18S.*|HPRT)$/.test(n);
}

/** Reference gene symbols in human and mouse/rat spelling (e.g. GAPDH and Gapdh). */
export function referenceGeneSuggestions(): string[] {
  return REFERENCE_GENES.flatMap((g) => (/^\d/.test(g) ? [g] : [g, g[0] + g.slice(1).toLowerCase()]));
}
