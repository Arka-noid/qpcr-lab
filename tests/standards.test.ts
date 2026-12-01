import { describe, expect, it } from "vitest";
import {
  analyse, applyDilutionSeries, applyToWells, layoutFromCsv, layoutToCsv, qcReport, readZpcr, standardCurves,
  startingQuantities, wellIndex, N_WELLS, type Layout,
} from "../src/core";
import { buildZpcr, type SynthWell } from "./synthetic";

describe("dilution series in layouts", () => {
  it("assigns Standard and quantities per level in fill order", () => {
    const l = applyDilutionSeries({}, ["A1", "A2", "A3", "A4", "B1", "B2"], { start: 1000, factor: 10, replicates: 2, order: "row" });
    expect([l.A1, l.A2, l.A3, l.A4, l.B1].map((d) => d.quantity)).toEqual([1000, 1000, 100, 100, 10]);
    expect(l.A1.type).toBe("Standard");
    const col = applyDilutionSeries({}, ["A1", "B1", "A2"], { start: 8, factor: 2, replicates: 1, order: "col" });
    expect([col.A1.quantity, col.B1.quantity, col.A2.quantity]).toEqual([8, 4, 2]);
  });

  it("keeps quantity through CSV and reads Maestro's SQ column", () => {
    const l = applyToWells(applyDilutionSeries({}, ["A1"], { start: 0.05, factor: 10, replicates: 1, order: "row" }), ["A1"], { target: "G" }).layout;
    expect(layoutFromCsv(layoutToCsv(l)).layout.A1).toEqual({ sample: "", target: "G", type: "Standard", condition: "", quantity: 0.05 });
    const m = layoutFromCsv("Well,Target,Content,Sample,Starting Quantity (SQ)\nA01,G,Std-01,,1.00E+03\nA02,G,Unkn-01,S1,\n").layout;
    expect(m.A1).toMatchObject({ type: "Standard", quantity: 1000 });
    expect(m.A2.quantity).toBeUndefined();
  });
});

describe("standardCurves", () => {
  // exact Cq = -3.3219 * log10(q) + 35 (E = 2), triplicates, 5 levels
  const cq = new Float64Array(N_WELLS).fill(NaN);
  let layout: Layout = {};
  const wells = ["A", "B", "C"].flatMap((r) => [1, 2, 3, 4, 5].map((c) => `${r}${c}`));
  layout = applyToWells(applyDilutionSeries(layout, wells, { start: 1e5, factor: 10, replicates: 3, order: "col" }), wells, { target: "G" }).layout;
  for (const w of wells) cq[wellIndex(w)] = -Math.log2(10) * Math.log10(layout[w].quantity!) + 35;
  layout = applyToWells(layout, ["D1"], { target: "G", sample: "U", type: "Unknown" }).layout;
  cq[wellIndex("D1")] = -Math.log2(10) * 3.5 + 35;

  it("recovers slope, intercept, R² = 1 and E = 2", () => {
    const [c] = standardCurves(cq, layout);
    expect(c.target).toBe("G");
    expect(c.points).toHaveLength(15);
    expect(c.levels).toBe(5);
    expect(c.slope).toBeCloseTo(-3.321928, 5);
    expect(c.intercept).toBeCloseTo(35, 9);
    expect(c.r2).toBeCloseTo(1, 12);
    expect(c.efficiency).toBeCloseTo(2, 9);
    expect(c.efficiencyPct).toBeCloseTo(100, 6);
  });

  it("quantifies unknowns from the curve", () => {
    const sq = startingQuantities(cq, layout, standardCurves(cq, layout));
    expect(sq[wellIndex("D1")]).toBeCloseTo(10 ** 3.5, 6);
    expect(sq[wellIndex("E1")]).toBeNaN();
  });

  it("leaves out excluded and failed wells, and needs 3 points on 2 levels", () => {
    const c2 = Float64Array.from(cq); c2[wellIndex("A1")] = NaN;
    const [c] = standardCurves(c2, layout, new Set(["B1"]));
    expect(c.points).toHaveLength(13);
    expect(c.missing).toEqual(["A1"]);
    const one = standardCurves(cq, { A1: layout.A1, B1: layout.B1 });
    expect(one[0].slope).toBeNaN();
  });

  it("feeds QC: R² and efficiency rules", () => {
    const noisy = Float64Array.from(cq); noisy[wellIndex("A3")] += 3; noisy[wellIndex("B5")] -= 3; // R² about 0.95
    const an = { ...analyse(readZpcr(buildZpcr({ wells: new Array<SynthWell | undefined>(N_WELLS).fill(undefined) }), "s.zpcr")), cq: noisy };
    const r = qcReport(an, layout);
    const rules = r.flags.map((f) => f.rule);
    expect(rules).toContain("std-r2");
    const ok = qcReport({ ...an, cq }, layout);
    expect(ok.flags.some((f) => f.rule === "std-r2" || f.rule === "std-efficiency")).toBe(false);
    expect(ok.standardCurves[0].efficiency).toBeCloseTo(2, 6);
  });
});
