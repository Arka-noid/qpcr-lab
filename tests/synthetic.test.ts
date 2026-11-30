import { describe, expect, it } from "vitest";
import { analyse, readZpcr, ZpcrFormatError, wellIndex, N_WELLS } from "../src/core";
import { buildZpcr, synthCurves, type SynthWell } from "./synthetic";

// Plate: a 10-fold dilution series of one target in A1..A5 (triplicates in rows A-C),
// a second target with lower efficiency in D1..D5, NTC in E1..E3, everything else empty.
function plate(): (SynthWell | undefined)[] {
  const wells: (SynthWell | undefined)[] = new Array(N_WELLS).fill(undefined);
  for (const row of ["A", "B", "C"]) {
    for (let k = 0; k < 5; k++) wells[wellIndex(`${row}${k + 1}`)] = { n0: 1e-2 / 10 ** k, efficiency: 2, tm: 80 };
  }
  for (let k = 0; k < 5; k++) wells[wellIndex(`D${k + 1}`)] = { n0: 1e-2 / 10 ** k, efficiency: 1.85, tm: 84 };
  for (const w of ["E1", "E2", "E3"]) wells[wellIndex(w)] = { n0: null };
  return wells;
}

describe("readZpcr", () => {
  it("reads every plate read back in row-major well order", () => {
    const opts = { wells: plate() };
    const run = readZpcr(buildZpcr(opts), "synthetic.zpcr");
    const { amp, melt } = synthCurves(opts);
    expect(run.name).toBe("synthetic");
    expect(run.cycles).toHaveLength(40);
    expect(run.temps[0]).toBe(65);
    expect(run.temps.at(-1)).toBe(95);
    for (const w of [0, 37, 383]) {
      expect(run.ampRaw[w][12]).toBeCloseTo(Math.fround(amp[w][12]), 6);
      expect(run.meltRaw[w][30]).toBeCloseTo(Math.fround(melt[w][30]), 6);
    }
  });

  it("applies the channel-0 flyover well factors (raw x factor)", () => {
    const factors = Array.from({ length: 408 }, (_, i) => 0.9 + (i % 7) * 0.03);
    const run = readZpcr(buildZpcr({ wells: plate(), wellFactors: factors }), "f.zpcr");
    expect(run.wellFactors![10]).toBeCloseTo(factors[10]);
    expect(run.amp[10][5]).toBeCloseTo(run.ampRaw[10][5] * factors[10], 6);
    const off = readZpcr(buildZpcr({ wells: plate(), wellFactors: factors }), "f.zpcr", { wellFactors: false });
    expect(off.wellFactors).toBeNull();
    expect(off.amp[10][5]).toBe(off.ampRaw[10][5]);
  });

  it("warns, and still reads, when there are no well factors", () => {
    const run = readZpcr(buildZpcr({ wells: plate(), wellFactors: null }), "n.zpcr");
    expect(run.wellFactors).toBeNull();
    expect(run.warnings.join(" ")).toMatch(/well factors/i);
  });

  it("rejects files it does not understand instead of reading them wrongly", () => {
    expect(() => readZpcr(new Uint8Array([1, 2, 3]), "x.pcrd")).toThrow(ZpcrFormatError);
    expect(() => readZpcr(buildZpcr({ wells: plate(), rows: 8, cols: 12 }), "96.zpcr")).toThrow(/384-well/);
  });
});

describe("analyse: noise-free curves (checks the maths exactly)", () => {
  const a = analyse(readZpcr(buildZpcr({ wells: plate(), noise: 0 }), "clean.zpcr"));
  const cq = (w: string) => a.cq[wellIndex(w)];

  // Residual error (~0.05) comes from fitting a straight baseline under a
  // background that drifts along a curve; it is far below replicate scatter.
  it("gives 10-fold dilutions a Cq step of log2(10) = 3.32 at 100 % efficiency", () => {
    for (let k = 1; k < 5; k++) expect(Math.abs(cq(`A${k + 1}`) - cq(`A${k}`) - Math.log2(10))).toBeLessThan(0.08);
  });

  it("gives a larger step, log(10)/log(1.85) = 3.75, for the 85 % efficient target", () => {
    for (let k = 1; k < 5; k++) expect(Math.abs(cq(`D${k + 1}`) - cq(`D${k}`) - Math.log(10) / Math.log(1.85))).toBeLessThan(0.1);
  });

  it("gives identical amplification identical Cq (up to float32 storage rounding)", () => {
    for (let k = 1; k <= 5; k++) expect(Math.abs(cq(`A${k}`) - cq(`C${k}`))).toBeLessThan(1e-4);
  });

  // Known limitation, kept visible on purpose: the fit window reaches up to
  // where growth starts to slow, so efficiency reads ~0.05-0.1 low on ideal
  // logistic curves. Ordering between targets is right. A model-based
  // estimator should replace this; tighten these bounds when it does.
  it("estimates efficiency within 0.12 of the truth, ranking targets correctly (known low bias)", () => {
    const e = (w: string) => a.efficiency[wellIndex(w)];
    const meanOf = (r: string) => [1, 2, 3, 4, 5].reduce((s, k) => s + e(`${r}${k}`), 0) / 5;
    for (let k = 1; k <= 5; k++) {
      expect(Math.abs(e(`A${k}`) - 2)).toBeLessThan(0.12);
      expect(Math.abs(e(`D${k}`) - 1.85)).toBeLessThan(0.12);
    }
    expect(meanOf("A") - meanOf("D")).toBeGreaterThan(0.08);
  });
});

describe("analyse: noisy curves (checks robustness)", () => {
  const a = analyse(readZpcr(buildZpcr({ wells: plate(), noise: 2 }), "noisy.zpcr"));
  const cq = (w: string) => a.cq[wellIndex(w)];

  it("finds amplification only where there is template", () => {
    expect(Number.isNaN(cq("E1"))).toBe(true); // NTC
    expect(Number.isNaN(cq("P24"))).toBe(true); // empty
    for (let k = 1; k <= 5; k++) expect(Number.isNaN(cq(`A${k}`))).toBe(false);
  });

  it("keeps dilution steps and triplicates within noise", () => {
    for (let k = 1; k < 5; k++) expect(Math.abs(cq(`A${k + 1}`) - cq(`A${k}`) - Math.log2(10))).toBeLessThan(0.25);
    for (let k = 1; k <= 5; k++) {
      const v = ["A", "B", "C"].map((r) => cq(`${r}${k}`));
      expect(Math.max(...v) - Math.min(...v)).toBeLessThan(0.5);
    }
  });

  it("finds the melt peak and groups wells by amplicon", () => {
    expect(a.tm[wellIndex("A1")]).toBeCloseTo(80, 0);
    expect(a.tm[wellIndex("D1")]).toBeCloseTo(84, 0);
    expect(a.amplicon[wellIndex("A1")]).not.toBe(a.amplicon[wellIndex("D1")]);
    expect(a.amplicon[wellIndex("E1")]).toBeNull();
  });

  it("removes the drifting background so curves sit near zero before take-off", () => {
    const w = wellIndex("A5");
    const before = Math.floor(cq("A5")) - 3;
    expect(Math.abs(a.bs[w][before - 1])).toBeLessThan(10);
  });
});
