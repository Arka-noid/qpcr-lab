import { describe, expect, it } from "vitest";
import { applyToWells, geneExpression, welchTTest, wellIndex, N_WELLS, type Layout } from "../src/core";

// Plate: reference gene Ref and target Gene, triplicates.
// Control samples C1..C3, treated T1..T3. Treated Gene Cq is 2 cycles earlier
// (4-fold up at E = 2); Ref is unchanged. Small per-sample offsets mimic
// biological variation and cancel through the reference gene.
function setup(geneShift = 2, offsets = [0, 0.3, -0.2]) {
  let layout: Layout = {};
  const cq = new Float64Array(N_WELLS).fill(NaN);
  let col = 1;
  const add = (sample: string, condition: string, target: string, value: number) => {
    const wells = ["A", "B", "C"].map((r) => `${r}${col}`);
    layout = applyToWells(layout, wells, { sample, target, condition, type: "Unknown" }).layout;
    wells.forEach((w, k) => (cq[wellIndex(w)] = value + (k - 1) * 0.05));
    col++;
  };
  offsets.forEach((o, i) => {
    add(`C${i + 1}`, "control", "Ref", 18 + o);
    add(`C${i + 1}`, "control", "Gene", 25 + o);
    add(`T${i + 1}`, "treated", "Ref", 18 + o);
    add(`T${i + 1}`, "treated", "Gene", 25 - geneShift + o + (i - 1) * 0.1);
  });
  return { cq, layout };
}

describe("geneExpression", () => {
  it("gives 2^-ΔΔCq = 4-fold for a 2-cycle shift at 100 % efficiency", () => {
    const { cq, layout } = setup();
    const r = geneExpression(cq, layout, { references: ["Ref"], controlCondition: "control" });
    const tr = r.conditions.find((c) => c.condition === "treated" && c.target === "Gene")!;
    const ct = r.conditions.find((c) => c.condition === "control" && c.target === "Gene")!;
    expect(tr.meanLog2).toBeCloseTo(2, 6);
    expect(tr.fold).toBeCloseTo(4, 5);
    expect(tr.n).toBe(3);
    expect(ct.meanLog2).toBeCloseTo(0, 9);
    expect(tr.pValue).toBeLessThan(0.001);
    expect(r.targets).toEqual(["Gene"]);
  });

  it("uses per-target efficiency: 1.9^2 = 3.61-fold", () => {
    const { cq, layout } = setup();
    const r = geneExpression(cq, layout, { references: ["Ref"], controlCondition: "control", efficiencies: { Gene: 1.9, Ref: 2 } });
    const tr = r.conditions.find((c) => c.condition === "treated" && c.target === "Gene")!;
    expect(tr.fold).toBeCloseTo(1.9 ** 2, 4);
  });

  it("ignores NTC wells and reports wells that did not amplify", () => {
    const { cq, layout } = setup();
    const l = applyToWells(layout, ["D1"], { sample: "C1", target: "Gene", type: "NTC" }).layout;
    cq[wellIndex("D1")] = 30; // contaminated NTC must not enter the mean
    cq[wellIndex("A2")] = NaN; // one replicate failed
    const r = geneExpression(cq, l, { references: ["Ref"], controlCondition: "control" });
    const rep = r.replicates.find((x) => x.sample === "C1" && x.target === "Gene")!;
    expect(rep.n).toBe(2);
    expect(rep.nNoCq).toBe(1);
    expect(r.warnings.join(" ")).toMatch(/did not amplify/);
  });

  it("explains missing results instead of inventing them", () => {
    const { cq, layout } = setup();
    for (const r of ["A", "B", "C"]) cq[wellIndex(`${r}3`)] = NaN; // T1 Ref failed entirely
    const res = geneExpression(cq, layout, { references: ["Ref"], controlCondition: "control" });
    const t1 = res.samples.find((s) => s.sample === "T1")!;
    expect(Number.isNaN(t1.log2Nrq)).toBe(true);
    expect(t1.note).toMatch(/missing reference/);
  });
});

describe("welchTTest", () => {
  it("matches scipy.stats.ttest_ind(equal_var=False)", () => {
    // scipy: t = -3.6742346, p = 0.0213116 (df = 4)
    const r = welchTTest([1, 2, 3], [4, 5, 6]);
    expect(r.t).toBeCloseTo(-3.6742346, 6);
    expect(r.df).toBeCloseTo(4, 9);
    expect(r.p).toBeCloseTo(0.0213116, 6);
    // unequal variances: scipy t = -2.1828206, df = 3.6445586, p = 0.1010833
    const u = welchTTest([1, 2, 3, 4], [2, 6, 9, 11]);
    expect(u.t).toBeCloseTo(-2.1828206, 6);
    expect(u.df).toBeCloseTo(3.6445586, 6);
    expect(u.p).toBeCloseTo(0.1010833, 6);
  });

  it("returns no p-value with fewer than two values per group", () => {
    expect(Number.isNaN(welchTTest([1], [2, 3]).p)).toBe(true);
  });
});
