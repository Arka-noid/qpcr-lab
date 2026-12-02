// RDML export (Real-time PCR Data Markup Language, v1.3; rdml.org), the open
// exchange format for qPCR data read by other analysis tools. A .rdml file is
// a zip archive holding rdml_data.xml. Element order follows RDML_v1_3_REC.xsd
// (checked with the RDML consortium's validator, rdmlpython).
//
// Exported per well: sample, target, Cq (as called here), melt peak, the
// exclusion flag, amplification fluorescence per cycle and melt fluorescence
// per temperature (after well-factor correction if applied, before baseline
// subtraction). Only wells with a plate-layout entry (other than Empty) are
// exported; a plate without any layout exports every well under its well name.

import { strToU8, zipSync } from "fflate";
import { N_COLS, N_ROWS, WELLS } from "./plate";
import type { Analysis } from "./analysis";
import type { Layout, WellType } from "./layout";
import type { Run } from "./zpcr";

export interface RdmlPlate {
  name: string;
  run: Run;                 // as analysed (corrections applied)
  an: Analysis;
  layout: Layout;
  exclude?: Set<string>;
  manualThreshold?: boolean;
  method?: string;          // how background / baseline was handled, free text
}

export interface RdmlOptions {
  app: string;              // app version
  references?: string[];    // reference targets ("ref"); others are "toi"
  efficiencies?: Record<string, number>; // per target, 2 = 100 %
  date?: Date;
}

const TYPE: Record<WellType, string> = {
  "": "unkn", Unknown: "unkn", NTC: "ntc", NRT: "nrt", Standard: "std", "Positive control": "pos", Empty: "unkn",
};
const DYE = "FAM/SYBR"; // channel 0

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const f = (v: number) => String(Number(v.toPrecision(7)));

interface Well { plate: number; well: string; index: number; sample: string; target: string }

export function toRdmlXml(plates: RdmlPlate[], opts: RdmlOptions): string {
  const date = (opts.date ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
  const samples = new Map<string, { type: string; quantity?: number; condition: string }>();
  const targets = new Set<string>();
  const wells: Well[] = [];

  plates.forEach((p, k) => {
    const named = Object.values(p.layout).some((d) => d.type !== "Empty");
    WELLS.forEach((w, i) => {
      const d = p.layout[w];
      if (named ? !d || d.type === "Empty" : false) return;
      let sample: string, target: string;
      if (!named || !d) { sample = w; target = "unnamed target"; samples.set(sample, samples.get(sample) ?? { type: "unkn", condition: "" }); }
      else {
        target = d.target || "unnamed target";
        if (d.type === "Standard" && d.quantity !== undefined) sample = `${d.sample || "Std"} ${d.quantity}`;
        else sample = d.sample || (d.type ? d.type : w);
        if (!samples.has(sample)) samples.set(sample, { type: TYPE[d.type], quantity: d.type === "Standard" ? d.quantity : undefined, condition: d.condition });
      }
      targets.add(target);
      wells.push({ plate: k, well: w, index: i, sample, target });
    });
  });

  const refs = new Set(opts.references ?? []);
  const x: string[] = [];
  x.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  x.push(`<rdml version="1.3" xmlns="http://www.rdml.org">`);
  x.push(`<dateMade>${date}</dateMade><dateUpdated>${date}</dateUpdated>`);
  x.push(`<id><publisher>qPCR Lab</publisher><serialNumber>${esc(plates.map((p) => p.name).join(" + ") || "export")}</serialNumber></id>`);
  x.push(`<dye id="${DYE}"/>`);
  for (const [id, s] of [...samples].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))) {
    x.push(`<sample id="${esc(id)}">`);
    if (s.condition) x.push(`<annotation><property>condition</property><value>${esc(s.condition)}</value></annotation>`);
    x.push(`<type>${s.type}</type>`);
    if (s.quantity !== undefined) x.push(`<quantity><value>${f(s.quantity)}</value><unit>other</unit></quantity>`);
    x.push(`</sample>`);
  }
  for (const t of [...targets].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
    x.push(`<target id="${esc(t)}"><type>${refs.has(t) ? "ref" : "toi"}</type>`);
    const e = opts.efficiencies?.[t];
    if (e !== undefined && Number.isFinite(e)) x.push(`<amplificationEfficiencyMethod>as set in qPCR Lab</amplificationEfficiencyMethod><amplificationEfficiency>${f(e)}</amplificationEfficiency>`);
    x.push(`<dyeId id="${DYE}"/></target>`);
  }
  x.push(`<experiment id="qPCR Lab export">`);
  plates.forEach((p, k) => {
    x.push(`<run id="${esc(p.name)}">`);
    const levels = Object.entries(p.an.targetThresholds ?? {});
    const overrides = levels.map(([t, v]) => `${esc(t)} = ${f(v)} RFU`).join(", ");
    x.push(`<description>Cq from qPCR Lab (threshold ${f(p.an.threshold)} RFU${overrides ? "; target thresholds: " + overrides : ""}). Fluorescence after well-factor correction${p.run.wellFactors ? "" : " (not applied)"}, before baseline subtraction.</description>`);
    x.push(`<instrument>CFX384 (raw run file)</instrument>`);
    x.push(`<dataCollectionSoftware><name>qPCR Lab</name><version>${esc(opts.app)}</version></dataCollectionSoftware>`);
    if (p.method) x.push(`<backgroundDeterminationMethod>${esc(p.method)}</backgroundDeterminationMethod>`);
    x.push(`<cqDetectionMethod>${p.manualThreshold || levels.length ? "manual" : "automated"} threshold and baseline settings</cqDetectionMethod>`);
    x.push(`<pcrFormat><rows>${N_ROWS}</rows><columns>${N_COLS}</columns><rowLabel>ABC</rowLabel><columnLabel>123</columnLabel></pcrFormat>`);
    for (const w of wells.filter((w) => w.plate === k)) {
      const i = w.index, cq = p.an.cq[i], tm = p.an.tm[i];
      x.push(`<react id="${i + 1}"><sample id="${esc(w.sample)}"/><data><tar id="${esc(w.target)}"/>`);
      if (!Number.isNaN(cq)) x.push(`<cq>${f(cq)}</cq>`);
      if (!Number.isNaN(tm)) x.push(`<meltTemp>${f(tm)}</meltTemp>`);
      if (p.exclude?.has(w.well)) x.push(`<excl>excluded in QC</excl>`);
      x.push(p.run.cycles.map((c, j) => `<adp><cyc>${c}</cyc><fluor>${f(p.run.amp[i][j])}</fluor></adp>`).join(""));
      x.push(p.run.temps.map((t, j) => `<mdp><tmp>${f(t)}</tmp><fluor>${f(p.run.melt[i][j])}</fluor></mdp>`).join(""));
      x.push(`</data></react>`);
    }
    x.push(`</run>`);
  });
  x.push(`</experiment>`);
  x.push(`</rdml>`);
  return x.join("\n") + "\n";
}

/** A .rdml file: zip archive with rdml_data.xml. */
export function toRdmlFile(plates: RdmlPlate[], opts: RdmlOptions): Uint8Array {
  return zipSync({ "rdml_data.xml": strToU8(toRdmlXml(plates, opts)) }, { level: 6 });
}
