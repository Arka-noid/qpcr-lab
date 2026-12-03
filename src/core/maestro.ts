// Gene expression results exported by CFX Maestro (CSV or text; comma, semicolon or tab
// separated). Read as is: the Expression and Expression SEM columns are plotted directly,
// nothing is recalculated. Numbers may use decimal commas ("1,234" = 1.234), as Maestro
// writes them on computers set to such a locale.

import { parseDelimited } from "./layout";

export interface MaestroExpressionRow {
  target: string;
  sample: string;
  condition: string;   // Biological Set Name, if the export has one
  expression: number;  // NaN if blank
  sem: number;         // Expression SEM; NaN if blank or absent
}

export interface MaestroExpression {
  rows: MaestroExpressionRow[];
  targets: string[];   // in file order
  samples: string[];   // in file order
  warnings: string[];
}

const norm = (h: string) => h.trim().toLowerCase().replace(/[\s_]+/g, " ").replace(/normalised/g, "normalized");
const EXPRESSION = ["expression", "normalized expression", "relative normalized expression"];
const SEM = EXPRESSION.flatMap((e) => [`${e} sem`, `${e} s.e.m.`, `${e} (sem)`]);

/**
 * A number written with a decimal point or a decimal comma ("0,056", "1.234,5", "1,2E-03").
 * Blank, "N/A" and other text give NaN.
 */
export function parseLocaleNumber(s: string): number {
  let v = s.trim().replace(/[\s  ']/g, "");
  if (!v || !/^[-+]?[\d.,]+(e[-+]?\d+)?$/i.test(v)) return NaN;
  const dot = v.lastIndexOf("."), comma = v.lastIndexOf(",");
  if (dot >= 0 && comma >= 0) v = dot > comma ? v.replace(/,/g, "") : v.replace(/\./g, "").replace(",", ".");
  else if (comma >= 0) {
    if (v.indexOf(",") !== comma) return NaN; // "1,234,567": not a decimal comma
    v = v.replace(",", ".");
  }
  const x = Number(v);
  return Number.isFinite(x) ? x : NaN;
}

/** Read a Maestro gene expression export. Throws if it has no Target, Sample and Expression columns. */
export function maestroExpressionFromCsv(text: string): MaestroExpression {
  if (text.startsWith("PK")) throw new Error("This looks like an Excel file. In Maestro, export as CSV or text, or save the sheet as CSV.");
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  // the header is the first line naming the target, sample and expression columns; its
  // delimiter is the one that splits it into the most cells (decimal commas cannot mislead it)
  let delim = "", headerLine = -1;
  for (let i = 0; i < lines.length && headerLine < 0; i++) {
    for (const d of ["\t", ";", ","]) {
      const cells = lines[i].split(d).map((c) => norm(c.replace(/^"|"$/g, "")));
      if (cells.includes("target") && (cells.includes("sample") || cells.includes("biological set name"))
        && cells.some((c) => EXPRESSION.includes(c))) { delim = d; headerLine = i; break; }
    }
  }
  if (headerLine < 0) throw new Error("No Target, Sample and Expression columns found. Export Maestro's gene expression results (with Expression and Expression SEM).");
  const rows = parseDelimited(lines.slice(headerLine).join("\n"), delim);
  const head = rows[0].map(norm);
  const col = (names: string[]) => head.findIndex((h) => names.includes(h));
  const iTarget = col(["target"]), iSample = col(["sample"]), iSet = col(["biological set name"]);
  const iExpr = col(EXPRESSION), iSem = col(SEM);
  const warnings: string[] = [];
  if (iSem < 0) warnings.push("The export has no Expression SEM column: no error bars.");
  const out: MaestroExpressionRow[] = [];
  const seen = new Set<string>();
  let dup = 0, unread = 0;
  for (const r of rows.slice(1)) {
    if (r.every((c) => !c.trim())) break; // the table ends at the first blank line
    const target = (r[iTarget] ?? "").trim();
    const set = iSet >= 0 ? (r[iSet] ?? "").trim() : "";
    const sample = iSample >= 0 ? (r[iSample] ?? "").trim() : set;
    if (!target || !sample) continue;
    const key = `${target}\u0000${sample}\u0000${set}`;
    if (seen.has(key)) { dup++; continue; }
    seen.add(key);
    const raw = (r[iExpr] ?? "").trim();
    const expression = parseLocaleNumber(raw);
    if (raw && !Number.isFinite(expression) && !/^(n\/?a|-+|nan)$/i.test(raw)) unread++;
    out.push({ target, sample, condition: iSample >= 0 ? set : "", expression, sem: iSem >= 0 ? parseLocaleNumber(r[iSem] ?? "") : NaN });
  }
  if (!out.length) throw new Error("The export's table has no rows with a target and a sample.");
  if (dup) warnings.push(`${dup} repeated target/sample row(s) ignored (the first one is used).`);
  if (unread) warnings.push(`${unread} Expression value(s) could not be read as numbers.`);
  return {
    rows: out,
    targets: [...new Set(out.map((r) => r.target))],
    samples: [...new Set(out.map((r) => r.sample))],
    warnings,
  };
}
