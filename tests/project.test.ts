import { describe, expect, it } from "vitest";
import { DEFAULT_ANALYSIS, DEFAULT_EXPRESSION, DEFAULT_QC, makeProject, parseProject, projectToJson, sha256Hex, type ProjectRun } from "../src/core";

const run: ProjectRun = {
  name: "run1", sha256: "a".repeat(64),
  layout: { A1: { sample: "S1", target: "GAPDH", type: "Unknown", condition: "ctrl" }, B2: { sample: "", target: "G", type: "Standard", condition: "", quantity: 1e5 } },
  excluded: ["A1"],
  settings: { wellFactors: false, threshold: 120, targetThresholds: { GAPDH: 75 }, baseline: { ...DEFAULT_ANALYSIS, baseline: "fixed", first: 4, last: 14 } },
};

describe("project files", () => {
  it("round-trip through JSON", () => {
    const expression = { ...DEFAULT_EXPRESSION, source: "study" as const, studyRuns: ["run1", "run2"], calibrators: [], references: ["GAPDH"],
      control: "", scaleTo: "average" as const, tTest: "student" as const, efficiency: "custom" as const, customEfficiencies: { GAPDH: 1.93 },
      chart: "volcano" as const, errorBars: "ci" as const, errorMultiple: 2, foldThreshold: 1.5, pThreshold: 0.01, volcanoCondition: "treated",
      clusterBy: "samples" as const, colours: "red-blue" as const, scatterX: "S1", scatterY: "S2", heatPlate: "run2" };
    const p = makeProject("0.1.0", [run], { ...DEFAULT_QC, lateCq: 33 }, [{ name: "GAPDH", tm: 82.4, efficiency: 1.95, reference: true }],
      expression, new Date("2026-12-01T10:00:00Z"));
    const { project, warnings } = parseProject(projectToJson(p));
    expect(warnings).toEqual([]);
    expect(project).toEqual(p);
  });

  it("refuses files that are not projects", () => {
    expect(() => parseProject("not json")).toThrow(/could not be read/);
    expect(() => parseProject('{"runs": []}')).toThrow(/Not a qPCR Lab project/);
  });

  it("cleans malformed content instead of trusting it", () => {
    const text = JSON.stringify({
      format: "qpcr-lab-project", version: 9, runs: [
        { name: "r", sha256: "nothex", layout: { a01: { sample: 5, target: "T", type: "Bogus", quantity: -1 }, Z99: { sample: "x" } },
          excluded: ["A01", "Q1", 3], settings: { wellFactors: "yes", threshold: -5, baseline: { baseline: "weird", first: 0, span: 6 } } },
        { name: "r" }, "junk", { name: "" },
      ],
      qc: { lateCq: "36", maxReplicateSd: 0.2, extra: 1 }, assays: [{ name: "X", tm: 500, reference: "true" }, { tm: 80 }],
    });
    const { project, warnings } = parseProject(text);
    expect(warnings.join(" ")).toMatch(/newer version/);
    expect(project.runs).toHaveLength(1);
    const r = project.runs[0];
    expect(r.sha256).toBe("");
    expect(r.layout).toEqual({ A1: { sample: "", target: "T", type: "", condition: "" } });
    expect(r.excluded).toEqual(["A1"]);
    expect(r.settings).toEqual({ wellFactors: true, threshold: null, baseline: { ...DEFAULT_ANALYSIS, span: 6 } });
    expect(project.qc.lateCq).toBe(DEFAULT_QC.lateCq);
    expect(project.qc.maxReplicateSd).toBe(0.2);
    expect("extra" in project.qc).toBe(false);
    expect(project.assays).toEqual([{ name: "X", tm: null, efficiency: null, reference: false }]);
  });

  it("opens version 1 files (no Gene expression choices) with the defaults", () => {
    const { project, warnings } = parseProject(JSON.stringify({ format: "qpcr-lab-project", version: 1, runs: [run] }));
    expect(warnings).toEqual([]);
    expect(project.expression).toEqual(DEFAULT_EXPRESSION);
    expect(project.runs[0]).toEqual(run);
  });

  it("cleans malformed Gene expression choices", () => {
    const text = JSON.stringify({ format: "qpcr-lab-project", version: 2, expression: {
      source: "everything", studyRuns: ["a", "a", 7, ""], calibrators: "x", references: [], control: 3, scaleTo: "max",
      tTest: "welch", efficiency: "guess", customEfficiencies: { A: 1.9, B: 9, C: "2" }, chart: "pie", errorBars: "sem",
      errorMultiple: 5, foldThreshold: 0.5, pThreshold: 2, volcanoCondition: null, clusterBy: "none", colours: "pink",
    } });
    const e = parseProject(text).project.expression;
    expect(e).toEqual({ ...DEFAULT_EXPRESSION, studyRuns: ["a"], references: [], errorBars: "sem", clusterBy: "none",
      customEfficiencies: { A: 1.9 } });
    // an explicit "no control" is kept apart from "not chosen"
    expect(parseProject(JSON.stringify({ format: "qpcr-lab-project", expression: { control: "" } })).project.expression.control).toBe("");
  });

  it("fingerprints run files with SHA-256", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
