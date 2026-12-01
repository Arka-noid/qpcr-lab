import { describe, expect, it } from "vitest";
import {
  analyse, applyDilutionSeries, applyToWells, layoutFromCsv, layoutToCsv, qcReport, readZpcr, sampleQuantities, standardCurves,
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

describe("sampleQuantities", () => {
  // ideal curves: G at Cq = 35 - log2(10)·log10(q), reference R 5 cycles earlier
  const L2 = Math.log2(10);
  const cqOf = (t: string, q: number) => (t === "R" ? 30 : 35) - L2 * Math.log10(q);
  function plate(withCurves: string[], unknowns: [string, string, string, string, number][]) {
    const cq = new Float64Array(N_WELLS).fill(NaN);
    let layout: Layout = {};
    withCurves.forEach((t, k) => {
      const wells = [1, 2, 3, 4].map((c) => `${"AB"[k]}${c}`);
      layout = applyToWells(applyDilutionSeries(layout, wells, { start: 1e5, factor: 10, replicates: 1, order: "row" }), wells, { target: t }).layout;
      for (const w of wells) cq[wellIndex(w)] = cqOf(t, layout[w].quantity!);
    });
    for (const [w, sample, target, condition, q] of unknowns) {
      layout = applyToWells(layout, [w], { sample, target, condition, type: "Unknown" }).layout;
      cq[wellIndex(w)] = Number.isNaN(q) ? NaN : cqOf(target, q);
    }
    return { cq, layout };
  }
  const p1 = plate(["G", "R"], [
    ["D1", "S1", "G", "ctrl", 1000], ["D2", "S1", "G", "ctrl", 3000], ["D3", "S1", "R", "ctrl", 100],
    ["E1", "S2", "G", "trt", 4000], ["E2", "S2", "G", "trt", NaN], ["E3", "S2", "R", "trt", 100],
    ["F1", "S3", "G", "trt", 1e7], ["F3", "S3", "R", "trt", 1000],
  ]);

  it("reads quantities off the curve, with Maestro's mean and SD per sample", () => {
    const r = sampleQuantities([{ run: "p1", ...p1 }]);
    expect(r.targets).toEqual(["G", "R"]);
    const s1 = r.samples.find((s) => s.sample === "S1" && s.target === "G")!;
    expect(s1.mean).toBeCloseTo(2000, 6);
    expect(s1.sd).toBeCloseTo(Math.SQRT2 * 1000, 6);
    expect(10 ** s1.log10Mean).toBeCloseTo(Math.sqrt(3e6), 6);
    expect(s1.wells).toEqual(["D1", "D2"]);
    const s2 = r.samples.find((s) => s.sample === "S2" && s.target === "G")!;
    expect([s2.n, s2.nNoCq, s2.mean]).toEqual([1, 1, expect.closeTo(4000, 6)]);
    expect(Number.isNaN(s2.sd)).toBe(true);
    expect(Number.isNaN(s1.normalised)).toBe(true); // no references given
  });

  it("normalises to the reference genes and averages conditions geometrically", () => {
    const r = sampleQuantities([{ run: "p1", ...p1 }], ["R"]);
    const g = (smp: string) => r.samples.find((s) => s.sample === smp && s.target === "G")!;
    expect(g("S1").normalised).toBeCloseTo(Math.sqrt(3e6) / 100, 6);
    expect(g("S2").normalised).toBeCloseTo(40, 6);
    expect(g("S3").normalised).toBeCloseTo(1e4, 4);
    expect(Number.isNaN(r.samples.find((s) => s.target === "R")!.normalised)).toBe(true);
    const trt = r.conditions.find((c) => c.target === "G" && c.condition === "trt")!;
    expect(trt.n).toBe(2);
    expect(trt.geoMean).toBeCloseTo(Math.sqrt(4000 * 1e7), 2);
    expect(trt.normalised).toBeCloseTo(Math.sqrt(40 * 1e4), 4);
    expect(trt.sdLog10).toBeCloseTo((Math.log10(1e7) - Math.log10(4000)) / Math.SQRT2, 9);
    // S3's G well (1e7) lies above the top standard (1e5): extrapolated
    expect(g("S3").extrapolated).toBe(1);
    expect(r.warnings.join(" ")).toMatch(/1 well lies outside the standards' Cq range/);
  });

  it("uses each plate's own curve and says where one is missing", () => {
    const p2 = plate(["R"], [["D1", "S4", "G", "ctrl", 500], ["D3", "S4", "R", "ctrl", 100]]);
    const r = sampleQuantities([{ run: "p1", ...p1 }, { run: "p2", ...p2 }], ["R", "X"]);
    const s4 = r.samples.find((s) => s.sample === "S4" && s.target === "G")!;
    expect([s4.n, s4.nNoCurve, s4.wells]).toEqual([0, 1, ["p2:D1"]]);
    expect(r.samples.find((s) => s.sample === "S4" && s.target === "R")!.mean).toBeCloseTo(100, 6);
    expect(r.warnings).toContain("G: no standard curve on p2; its wells there have no quantity.");
    expect(r.warnings.join(" ")).toMatch(/No standard curve for the reference gene X: quantities are not normalised/);
    expect(r.samples.every((s) => Number.isNaN(s.normalised))).toBe(true);
  });

  it("ignores excluded wells, including excluded standards", () => {
    const r = sampleQuantities([{ run: "p1", ...p1, exclude: new Set(["D2", "A1"]) }]);
    const s1 = r.samples.find((s) => s.sample === "S1" && s.target === "G")!;
    expect(s1.wells).toEqual(["D1"]);
    expect(s1.mean).toBeCloseTo(1000, 6); // still on the line: the three remaining standards fit it exactly
  });
});
