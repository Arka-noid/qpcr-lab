import { describe, expect, it } from "vitest";
import {
  applyToWells, betaInc, boxStats, combinePlates, geneExpressionOf, geneStability, hclust, oneWayAnova, recordsFromPlate,
  stabilityVerdict, suggestCalibrators, wellIndex, N_WELLS, type Layout, type WellRecord,
} from "../src/core";

/** One plate: for each [sample, condition, target, Cq] a triplicate down a column (A-C). */
function plate(rows: [string, string, string, number][]) {
  let layout: Layout = {};
  const cq = new Float64Array(N_WELLS).fill(NaN);
  rows.forEach(([sample, condition, target, v], k) => {
    const wells = ["A", "B", "C"].map((r) => `${r}${k + 1}`);
    layout = applyToWells(layout, wells, { sample, condition, target, type: "Unknown" }).layout;
    wells.forEach((w, j) => (cq[wellIndex(w)] = v + (j - 1) * 0.02));
  });
  return { cq, layout };
}

describe("oneWayAnova", () => {
  it("matches the closed form for df1 = 2: p = (1 + 2F/df2)^(-df2/2)", () => {
    const r = oneWayAnova([[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
    expect(r.F).toBeCloseTo(27, 10);
    expect([r.df1, r.df2]).toEqual([2, 6]);
    expect(r.pValue).toBeCloseTo(0.001, 10);
  });

  it("agrees with the t-test for two groups (F = t^2, same p)", () => {
    const a = [1.1, 2.3, 1.9, 2.8], b = [3.2, 3.9, 4.4, 3.1];
    const r = oneWayAnova([a, b]);
    const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
    const ss = (x: number[]) => x.reduce((s, v) => s + (v - mean(x)) ** 2, 0);
    const t = (mean(a) - mean(b)) / Math.sqrt(((ss(a) + ss(b)) / 6) * (1 / 4 + 1 / 4)); // Student, pooled SD, 6 df
    expect(r.F).toBeCloseTo(t * t, 10);
    expect(r.pValue).toBeCloseTo(betaInc(3, 0.5, 6 / (6 + t * t)), 12);
  });

  it("is NaN when it cannot be tested", () => {
    expect(oneWayAnova([[1], [2]]).pValue).toBeNaN();
    expect(oneWayAnova([[1, 2, 3]]).pValue).toBeNaN();
  });

  it("is reported per target by geneExpression", () => {
    const { cq, layout } = plate([
      ["C1", "ctrl", "Ref", 18], ["C1", "ctrl", "G", 25], ["C2", "ctrl", "Ref", 18.2], ["C2", "ctrl", "G", 25.3],
      ["A1", "a", "Ref", 18], ["A1", "a", "G", 23], ["A2", "a", "Ref", 18.1], ["A2", "a", "G", 23.2],
      ["B1", "b", "Ref", 18], ["B1", "b", "G", 24], ["B2", "b", "Ref", 17.9], ["B2", "b", "G", 23.8],
    ]);
    const r = geneExpressionOf(recordsFromPlate(cq, layout), { references: ["Ref"], controlCondition: "ctrl" });
    expect(r.anova).toHaveLength(1);
    expect(r.anova[0]).toMatchObject({ target: "G", k: 3, n: 6, df1: 2, df2: 3 });
    expect(r.anova[0].pValue).toBeLessThan(0.01);
  });
});

describe("combinePlates (inter-run calibration)", () => {
  // Plate 2 reads every Cq of G 0.6 cycle late and Ref 0.3 late (plate effect).
  const p1 = plate([["IRC", "irc", "G", 22], ["IRC", "irc", "Ref", 17], ["S1", "ctrl", "G", 25], ["S1", "ctrl", "Ref", 18]]);
  const p2 = plate([["IRC", "irc", "G", 22.6], ["IRC", "irc", "Ref", 17.3], ["S2", "trt", "G", 23.6], ["S2", "trt", "Ref", 18.3]]);
  const plates = [{ run: "r1", ...p1 }, { run: "r2", ...p2 }];

  it("shifts each plate and target onto the common IRC level", () => {
    const d = combinePlates(plates, ["IRC"]);
    const f = (run: string, t: string) => d.factors.find((x) => x.run === run && x.target === t)!.shift;
    expect(f("r1", "G")).toBeCloseTo(-0.3, 9);
    expect(f("r2", "G")).toBeCloseTo(0.3, 9);
    expect(f("r2", "Ref")).toBeCloseTo(0.15, 9);
    const irc = d.records.filter((r) => r.sample === "IRC" && r.target === "G" && r.id.endsWith(":B1")).map((r) => r.cq);
    expect(irc[0]).toBeCloseTo(irc[1], 9); // same after calibration
    expect(d.records.every((r) => /^r[12]:/.test(r.id))).toBe(true);
  });

  it("gives the plate-effect-free fold change across plates", () => {
    // without the plate effect S2 has G at 23.0 and Ref at 18.0, S1 has 25 and 18: 2 cycles -> log2 FC = 2
    const d = combinePlates(plates, ["IRC"]);
    const r = geneExpressionOf(d.records, { references: ["Ref"], controlCondition: "ctrl" });
    const trt = r.conditions.find((c) => c.condition === "trt" && c.target === "G")!;
    expect(trt.meanLog2).toBeCloseTo(2, 6);
  });

  it("warns when pooling without calibrators or when a target lacks a shared one", () => {
    expect(combinePlates(plates).warnings.join(" ")).toMatch(/without correcting/);
    expect(combinePlates(plates, ["S1"]).warnings.join(" ")).toMatch(/G: no calibrator/);
  });

  it("drops wells excluded on their plate", () => {
    const d = combinePlates([{ run: "r1", ...p1, exclude: new Set(["A1"]) }]);
    expect(d.records.some((r) => r.id === "r1:A1")).toBe(false);
    expect(d.records.some((r) => r.id === "r1:B1")).toBe(true);
  });
});

describe("geneStability (geNorm M, CV)", () => {
  // 6 samples with different input amounts; R1-R3 follow the input closely,
  // U varies on its own.
  const input = [0, 1.2, -0.8, 0.5, 2.0, -1.5];
  const wobble = [0.05, -0.04, 0.02, -0.03, 0.04, -0.02];
  const unstable = [0.9, -1.1, 0.4, 1.3, -0.7, 0.2];
  const recs: WellRecord[] = [];
  input.forEach((x, s) => {
    const add = (target: string, cq: number) => recs.push({ id: `${target}${s}`, cq, sample: `S${s}`, target, type: "Unknown", condition: "" });
    add("R1", 20 + x + wobble[s]);
    add("R2", 22 + x - wobble[s]);
    add("R3", 18 + x + wobble[(s + 1) % 6]);
    add("U", 24 + x + unstable[s]);
  });

  it("ranks the gene that does not follow the others last", () => {
    const r = geneStability(recs, ["R1", "R2", "R3", "U"]);
    expect(r.genes.at(-1)!.target).toBe("U");
    const u = r.genes.at(-1)!;
    expect(u.m).toBeGreaterThan(0.5);
    expect(r.genes.slice(0, 3).every((g) => g.m < u.m && g.cv < u.cv)).toBe(true);
    expect(r.steps.at(-1)!.m.every((m) => m < 0.15)).toBe(true); // the best pair is very stable
    expect(r.steps.map((s) => s.genes.length)).toEqual([4, 3, 2]);
    expect(r.pairwiseV[0].n).toBe(2);
    expect(r.pairwiseV[0].v).toBeLessThan(0.15);
    expect(r.samples).toHaveLength(6);
  });

  it("with two genes, M is the SD of their log2 ratio", () => {
    const r = geneStability(recs, ["R1", "U"]);
    const diff = input.map((_, s) => (20 + input[s] + wobble[s]) - (24 + input[s] + unstable[s]));
    const m = diff.reduce((a, b) => a + b, 0) / diff.length;
    const sd = Math.sqrt(diff.reduce((a, x) => a + (x - m) ** 2, 0) / (diff.length - 1));
    expect(r.genes[0].m).toBeCloseTo(sd, 9);
    expect(r.genes[1].m).toBeCloseTo(sd, 9);
  });

  it("explains what is missing", () => {
    expect(geneStability(recs, ["R1"]).warnings.join(" ")).toMatch(/two candidate/);
    expect(geneStability(recs.filter((x) => x.sample === "S0"), ["R1", "R2"]).warnings.join(" ")).toMatch(/two samples/);
  });
});

describe("hclust and boxStats", () => {
  it("puts close rows next to each other", () => {
    const { order, tree } = hclust([[0, 0], [10, 10], [0, 1], [10, 11], [5, 30]]);
    const pos = (i: number) => order.indexOf(i);
    expect(Math.abs(pos(0) - pos(2))).toBe(1);
    expect(Math.abs(pos(1) - pos(3))).toBe(1);
    expect(tree && "size" in tree ? tree.size : 0).toBe(5);
  });

  it("copes with missing values and single rows", () => {
    expect(hclust([[1, NaN], [1, 2], [9, 9]]).order).toHaveLength(3);
    expect(hclust([[1]]).order).toEqual([0]);
    expect(hclust([]).order).toEqual([]);
  });

  it("gives NumPy-style quartiles and Tukey whiskers", () => {
    const b = boxStats([1, 2, 3, 4, 5, 6, 7, 8, 9, 100])!;
    expect([b.q1, b.median, b.q3]).toEqual([3.25, 5.5, 7.75]);
    expect(b.highWhisker).toBe(9);
    expect(b.outliers).toEqual([100]);
    expect(boxStats([])).toBeNull();
  });
});

describe("Maestro-style extras", () => {
  it("detects calibrators present on every plate", () => {
    const p1 = plate([["IRC", "irc", "G", 22], ["S1", "ctrl", "G", 25]]);
    const p2 = plate([["IRC", "irc", "G", 22.5], ["S2", "trt", "G", 24]]);
    expect(suggestCalibrators([{ run: "a", ...p1 }, { run: "b", ...p2 }])).toEqual(["IRC"]);
    expect(suggestCalibrators([{ run: "a", ...p1 }])).toEqual([]);
  });

  it("reports Tukey pairs, BH, CI, normality and the chosen t-test", () => {
    const { cq, layout } = plate([
      ["C1", "ctrl", "Ref", 18], ["C1", "ctrl", "G", 25], ["C2", "ctrl", "Ref", 18.2], ["C2", "ctrl", "G", 25.3], ["C3", "ctrl", "Ref", 18], ["C3", "ctrl", "G", 24.9],
      ["A1", "a", "Ref", 18], ["A1", "a", "G", 23], ["A2", "a", "Ref", 18.1], ["A2", "a", "G", 23.2], ["A3", "a", "Ref", 18], ["A3", "a", "G", 22.7],
    ]);
    const recs = recordsFromPlate(cq, layout);
    const w = geneExpressionOf(recs, { references: ["Ref"], controlCondition: "ctrl" });
    const s = geneExpressionOf(recs, { references: ["Ref"], controlCondition: "ctrl", tTest: "student" });
    const pa = (r: typeof w) => r.conditions.find((x) => x.condition === "a")!;
    expect(pa(s).pValue).not.toBeCloseTo(pa(w).pValue, 8);
    expect(pa(w).ciLo).toBeLessThan(pa(w).meanLog2);
    expect(pa(w).normalityP).toBeGreaterThan(0);
    const an = w.anova[0];
    expect(an.pBH).toBeCloseTo(an.pValue, 12); // one target: BH = raw
    expect(an.tukey).toHaveLength(1);
    expect(an.tukey[0].p).toBeCloseTo(an.pValue, 4); // two groups: Tukey = ANOVA = Student
    expect(an.pValue).toBeCloseTo(pa(s).pValue, 10);
  });

  it("classes reference genes like Maestro's selector", () => {
    expect(stabilityVerdict(0.3, 0.1)).toBe("ideal");
    expect(stabilityVerdict(0.7, 0.3)).toBe("acceptable");
    expect(stabilityVerdict(1.2, 0.2)).toBe("unstable");
  });
});

describe("scaling without a control", () => {
  const { cq, layout } = plate([
    ["S1", "a", "Ref", 18], ["S1", "a", "G", 25], ["S2", "a", "Ref", 18], ["S2", "a", "G", 24],
    ["S3", "b", "Ref", 18], ["S3", "b", "G", 22], ["S4", "b", "Ref", 18], ["S4", "b", "G", 23],
  ]);
  const recs = recordsFromPlate(cq, layout);
  const run = (scaling?: "highest" | "lowest" | "average" | "control", control = "") =>
    geneExpressionOf(recs, { references: ["Ref"], controlCondition: control, scaling });
  const fold = (r: ReturnType<typeof run>, s: string) => r.samples.find((x) => x.sample === s)!.fold;

  it("sets the highest, lowest or geometric-mean sample to 1", () => {
    expect(fold(run("highest"), "S3")).toBeCloseTo(1, 9);
    expect(fold(run("highest"), "S1")).toBeCloseTo(2 ** -3, 9);
    expect(fold(run("lowest"), "S1")).toBeCloseTo(1, 9);
    const avg = run("average").samples.map((x) => Math.log2(x.fold));
    expect(avg.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 9);
    expect(run().warnings.join(" ")).not.toMatch(/control condition/);
  });

  it("gives no p-values against a control but keeps ANOVA", () => {
    const r = run("highest");
    expect(r.conditions.every((c) => Number.isNaN(c.pValue))).toBe(true);
    expect(r.anova[0].pValue).toBeCloseTo(run("control", "a").anova[0].pValue, 12);
  });

  it("with a control, rescaling moves values but not tests", () => {
    const c = run("control", "a"), h = run("highest", "a");
    const pb = (r: ReturnType<typeof run>) => r.conditions.find((x) => x.condition === "b")!;
    expect(pb(h).pValue).toBeCloseTo(pb(c).pValue, 12);
    expect(pb(c).meanLog2).toBeCloseTo(2, 9);
  });
});
