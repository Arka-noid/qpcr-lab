import { describe, expect, it } from "vitest";
import { DEFAULT_ANALYSIS, DEFAULT_QC, makeProject, parseProject, projectToJson, sha256Hex, type ProjectRun } from "../src/core";

const run: ProjectRun = {
  name: "run1", sha256: "a".repeat(64),
  layout: { A1: { sample: "S1", target: "GAPDH", type: "Unknown", condition: "ctrl" }, B2: { sample: "", target: "G", type: "Standard", condition: "", quantity: 1e5 } },
  excluded: ["A1"],
  settings: { wellFactors: false, threshold: 120, baseline: { ...DEFAULT_ANALYSIS, baseline: "fixed", first: 4, last: 14 } },
};

describe("project files", () => {
  it("round-trip through JSON", () => {
    const p = makeProject("0.1.0", [run], { ...DEFAULT_QC, lateCq: 33 }, [{ name: "GAPDH", tm: 82.4, efficiency: 1.95, reference: true }], new Date("2026-12-01T10:00:00Z"));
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

  it("fingerprints run files with SHA-256", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
