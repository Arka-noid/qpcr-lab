// Multi-plate studies: pool wells from several runs and correct plate-to-plate
// differences with inter-run calibrators (IRCs).
//
// An IRC is a sample measured with the same target on every plate. Plate
// effects (instrument, threshold, reagent batch) shift all Cq values of a
// target on a plate by a similar amount, so for each target t and plate p:
//   m(p,t)   = mean over the shared IRC samples of their mean Cq on plate p
//   shift    = m(p,t) - mean over plates of m(p,t)
//   Cq'      = Cq - shift              (applied to every well of t on p)
// This is the inter-run calibration of Hellemans et al. 2007 (qbase), done
// on the Cq scale (equivalent to dividing by the IRC relative quantity).
// Only IRC samples present with a Cq on every plate that has the target are
// used, so every plate is compared on the same samples.

import { recordsFromPlate, type WellRecord } from "./expression";
import type { Layout } from "./layout";

export interface PlateInput {
  run: string;
  cq: ArrayLike<number>;
  layout: Layout;
  exclude?: Set<string>; // well names excluded on this plate
}

export interface CalibrationFactor {
  run: string;
  target: string;
  shift: number;          // cycles subtracted from this plate's Cq for this target
  calibrators: string[];  // IRC samples used
}

export interface StudyData {
  records: WellRecord[];  // ids are "run:well"
  factors: CalibrationFactor[];
  warnings: string[];
}

const USABLE = new Set(["", "Unknown"]);

export function combinePlates(plates: PlateInput[], calibrators: string[] = []): StudyData {
  const warnings: string[] = [];
  const byRun = plates.map((p) => ({
    run: p.run,
    records: recordsFromPlate(p.cq, p.layout, p.run).filter((r) => !p.exclude?.has(r.id.slice(p.run.length + 1))),
  }));
  const factors: CalibrationFactor[] = [];
  const irc = new Set(calibrators);

  if (plates.length > 1 && irc.size) {
    const targets = [...new Set(byRun.flatMap((p) => p.records.filter((r) => r.target).map((r) => r.target)))];
    for (const t of targets) {
      const runs = byRun.filter((p) => p.records.some((r) => r.target === t && USABLE.has(r.type) && !Number.isNaN(r.cq)));
      if (runs.length < 2) continue;
      // mean Cq per (run, IRC sample) for this target
      const meanCq = (p: (typeof byRun)[number], s: string) => {
        const v = p.records.filter((r) => r.target === t && r.sample === s && USABLE.has(r.type) && !Number.isNaN(r.cq)).map((r) => r.cq);
        return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
      };
      const shared = [...irc].filter((s) => runs.every((p) => !Number.isNaN(meanCq(p, s))));
      if (!shared.length) {
        warnings.push(`${t}: no calibrator sample measured on all ${runs.length} plates with this target; not calibrated.`);
        continue;
      }
      const m = runs.map((p) => shared.reduce((a, s) => a + meanCq(p, s), 0) / shared.length);
      const overall = m.reduce((a, b) => a + b, 0) / m.length;
      runs.forEach((p, k) => factors.push({ run: p.run, target: t, shift: m[k] - overall, calibrators: shared }));
    }
  } else if (plates.length > 1) {
    warnings.push("No inter-run calibrators chosen: plates are pooled without correcting plate-to-plate differences.");
  }

  const shiftOf = new Map(factors.map((f) => [`${f.run}\u0000${f.target}`, f.shift]));
  const records = byRun.flatMap((p) => p.records.map((r) => {
    const sh = shiftOf.get(`${p.run}\u0000${r.target}`);
    return sh === undefined ? r : { ...r, cq: r.cq - sh };
  }));
  return { records, factors, warnings };
}

/**
 * Samples that can serve as inter-run calibrators, as CFX Maestro detects them:
 * same sample name (and condition) with a Cq for some target on every plate.
 * Only Unknown / untyped wells count (Maestro also allows Standard and
 * Positive control; NTC / NRT never).
 */
export function suggestCalibrators(plates: PlateInput[]): string[] {
  if (plates.length < 2) return [];
  const keys = plates.map((p) => {
    const set = new Set<string>();
    for (const r of recordsFromPlate(p.cq, p.layout))
      if (r.sample && r.target && USABLE.has(r.type) && !Number.isNaN(r.cq)) set.add(`${r.sample}\u0000${r.condition}`);
    return set;
  });
  return [...keys[0]].filter((k) => keys.every((s) => s.has(k))).map((k) => k.split("\u0000")[0])
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
