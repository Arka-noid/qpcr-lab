import { describe, expect, it } from "vitest";
import { applyToWells, analyse, qcReport, readZpcr, wellIndex, N_WELLS, type Analysis, type Layout, type WellType } from "../src/core";
import { analyseRun, DEFAULT_SETTINGS } from "../src/app/settings";
import { buildZpcr, type SynthWell } from "./synthetic";

// Two targets in triplicate: "T80" (Tm 80) for samples S1-S3 in rows A-C, cols 1-3,
// and "T84" (Tm 84, 85 % efficient) in cols 4-6. NTCs in row E.
function plate(): (SynthWell | undefined)[] {
  const wells: (SynthWell | undefined)[] = new Array(N_WELLS).fill(undefined);
  ["A", "B", "C"].forEach((row, s) => {
    for (let k = 1; k <= 3; k++) {
      wells[wellIndex(`${row}${k}`)] = { n0: 1e-3 / 4 ** s, efficiency: 2, tm: 80 };
      wells[wellIndex(`${row}${k + 3}`)] = { n0: 1e-3 / 4 ** s, efficiency: 1.85, tm: 84 };
    }
  });
  for (const w of ["E1", "E4"]) wells[wellIndex(w)] = { n0: null };
  return wells;
}

function layout(): Layout {
  const l: Layout = {};
  const put = (w: string, sample: string, target: string, type: WellType) => (l[w] = { sample, target, type, condition: "" });
  ["A", "B", "C"].forEach((row, s) => {
    for (let k = 1; k <= 3; k++) {
      put(`${row}${k}`, `S${s + 1}`, "T80", "Unknown");
      put(`${row}${k + 3}`, `S${s + 1}`, "T84", "Unknown");
    }
  });
  put("E1", "NTC", "T80", "NTC");
  put("E4", "NTC", "T84", "NTC");
  return l;
}

const base = analyse(readZpcr(buildZpcr({ wells: plate(), noise: 1 }), "qc.zpcr"));

/** Copy of an analysis with some Cq / Tm values replaced. */
function tweak(an: Analysis, cq: Record<string, number> = {}, tm: Record<string, number> = {}): Analysis {
  const c = Float64Array.from(an.cq), t = Float64Array.from(an.tm);
  for (const [w, v] of Object.entries(cq)) c[wellIndex(w)] = v;
  for (const [w, v] of Object.entries(tm)) t[wellIndex(w)] = v;
  return { ...an, cq: c, tm: t };
}

describe("qcReport", () => {
  it("regroups a target from horizontal triplicates into vertical pairs without a sample template", () => {
    const original = layout();
    original.B1.condition = "treated";
    const wells = ["A1", "A2", "A3", "B1", "B2", "B3", "C1"];
    const result = applyToWells(original, wells, { target: "T80" },
      { replicates: 2, start: 1, order: "col", groupSamples: true });
    const groups = qcReport(base, result.layout).replicates.filter(g => g.sample.startsWith("Sample "));
    expect(groups.map(g => g.wells)).toEqual([["A1", "B1"], ["C1"], ["A2", "B2"], ["A3", "B3"]]);
    expect(result.layout.B1.condition).toBe("treated");
    expect(result.layout.A4).toEqual(original.A4);
  });

  it("recalculates Cq and replicate statistics only for the target with a manual threshold", () => {
    const run = readZpcr(buildZpcr({ wells: plate(), noise: 1 }), "qc.zpcr");
    const l = layout();
    const adjusted = analyseRun(run, { ...DEFAULT_SETTINGS, targetThresholds: { T80: 100 } }, l).an;
    const before = qcReport(base, l), after = qcReport(adjusted, l);
    expect(adjusted.cq[wellIndex("A1")]).toBeGreaterThan(base.cq[wellIndex("A1")]);
    expect(after.replicates.find(g => g.target === "T80")!.sdCq)
      .not.toEqual(before.replicates.find(g => g.target === "T80")!.sdCq);
    expect(after.replicates.filter(g => g.target === "T84")).toEqual(before.replicates.filter(g => g.target === "T84"));
  });

  it("passes a clean plate", () => {
    const r = qcReport(base, layout());
    expect(r.flags.filter((f) => f.rule !== "efficiency")).toEqual([]);
    expect(r.replicates).toHaveLength(6);
    const g = r.replicates.find((x) => x.sample === "S1" && x.target === "T80")!;
    expect(g.n).toBe(3);
    expect(g.sdCq).toBeLessThan(0.1);
  });

  it("fails an amplified NTC and reports its Cq on the target", () => {
    const r = qcReport(tweak(base, { E1: 33.2 }, { E1: 76 }), layout());
    const f = r.flags.find((x) => x.rule === "ntc-amplified")!;
    expect(f.severity).toBe("fail");
    expect(f.wells).toEqual(["E1"]);
    expect(r.targets.find((t) => t.target === "T80")!.lowestNegativeCq).toBeCloseTo(33.2);
    expect(r.byWell.get("E1")!.map((x) => x.rule)).toContain("tm-off"); // primer dimer
  });

  it("ignores NTC amplification later than ntcMinCq", () => {
    const r = qcReport(tweak(base, { E1: 39 }), layout());
    expect(r.flags.some((x) => x.rule === "ntc-amplified")).toBe(false);
  });

  it("flags a high replicate SD and names the outlier", () => {
    const shifted = base.cq[wellIndex("B2")] + 1.5;
    const r = qcReport(tweak(base, { B2: shifted }), layout());
    expect(r.flags.find((x) => x.rule === "replicate-sd")!.wells.sort()).toEqual(["B1", "B2", "B3"]);
    expect(r.suggestedExclusions).toEqual(["B2"]);
  });

  it("recomputes without excluded wells", () => {
    const an = tweak(base, { B2: base.cq[wellIndex("B2")] + 1.5 });
    const r = qcReport(an, layout(), {}, new Set(["B2"]));
    expect(r.flags.some((x) => x.rule === "replicate-sd" || x.rule === "outlier")).toBe(false);
    const g = r.replicates.find((x) => x.sample === "S2" && x.target === "T80")!;
    expect(g.excluded).toEqual(["B2"]);
    expect(g.n).toBe(2);
  });

  it("does not guess an outlier in a pair", () => {
    const r = qcReport(tweak(base, { B2: base.cq[wellIndex("B2")] + 1.5 }), layout(), {}, new Set(["B3"]));
    expect(r.flags.some((x) => x.rule === "replicate-sd")).toBe(true);
    expect(r.suggestedExclusions).toEqual([]);
  });

  it("warns about missing amplification, late Cq and a shifted melt peak", () => {
    const r = qcReport(tweak(base, { A1: NaN, A2: 36 }, { C6: 78 }), layout());
    const rules = (w: string) => (r.byWell.get(w) ?? []).map((x) => x.rule);
    expect(rules("A1")).toContain("no-amplification");
    expect(rules("A2")).toContain("late-cq");
    expect(rules("C6")).toContain("tm-off");
  });

  it("flags target efficiency outside the range", () => {
    const r = qcReport(base, layout(), { effMin: 1.9, effMax: 2.2 });
    const f = r.flags.filter((x) => x.rule === "efficiency").map((x) => x.target);
    expect(f).toEqual(["T84"]);
  });

  it("works without a layout, grouping by melt peak", () => {
    const r = qcReport(base, {});
    expect(r.replicates).toEqual([]);
    expect(r.targets.map((t) => t.target)).toHaveLength(2);
    expect(r.targets.every((t) => t.nAmplified === 9)).toBe(true);
  });
});

describe("analyse options", () => {
  const run = readZpcr(buildZpcr({ wells: plate(), noise: 1 }), "opts.zpcr");

  it("defaults equal explicit adaptive settings", () => {
    const b = analyse(run, null, { baseline: "adaptive", first: 3, last: 10, span: 8, gap: 3, minRise: 10 });
    expect(Array.from(b.cq)).toEqual(Array.from(base.cq));
    expect(b.threshold).toBe(base.threshold);
  });

  it("fixed baseline fits the chosen window in every well", () => {
    const b = analyse(run, null, { baseline: "fixed", first: 4, last: 12 });
    const w = wellIndex("A1");
    const win = b.bs[w].slice(3, 12); // cycles 4..12
    expect(Math.abs(win.reduce((s, v) => s + v, 0))).toBeLessThan(1e-6); // least-squares residuals sum to 0
    // The background drifts and levels off, so a fixed early window misplaces
    // later baselines (why adaptive is the default); Cq ordering still holds.
    const c = (x: string) => b.cq[wellIndex(x)];
    expect(c("A1")).toBeLessThan(c("B1"));
    expect(c("B1")).toBeLessThan(c("C1"));
    expect(Number.isNaN(c("E1"))).toBe(true);
  });

  it("a manual threshold moves Cq the expected way", () => {
    const b = analyse(run, base.threshold * 4);
    const w = wellIndex("A1");
    expect(b.threshold).toBe(base.threshold * 4);
    expect(b.cq[w] - base.cq[w]).toBeCloseTo(2, 0); // 4x signal = 2 cycles at E = 2
  });
});
