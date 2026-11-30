import { describe, expect, it } from "vitest";
import {
  analyse, assaysFromCsv, assaysToCsv, detectStructure, isLikelyReference, learnAssays, matchAssays, mergeAssays,
  proposeLayout, qcReport, readZpcr, referenceGeneSuggestions, wellIndex, N_COLS, N_WELLS, ROWS, WELLS, type Assay,
} from "../src/core";
import { buildZpcr, type SynthWell } from "./synthetic";

// A plate built like the lab's real ones: 7 targets in blocks of 3 columns
// (cols 1-15 and 19-24; 16-18 empty), one sample per row; rows I-P use only
// the first 2 wells of each block. Blocks 1 and 2 melt at the same
// temperature, so only the block width tells them apart.
const BLOCK_TM = [80, 80, 84, 77, 86, 82, 88];
const BLOCK_START = [0, 3, 6, 9, 12, 18, 21]; // 0-based first column

function plate(transpose = false): (SynthWell | undefined)[] {
  const wells: (SynthWell | undefined)[] = new Array(N_WELLS).fill(undefined);
  ROWS.forEach((_, r) => BLOCK_START.forEach((c0, k) => {
    for (let d = 0; d < 3; d++) {
      if (r >= 8 && d === 2) continue;
      const [row, col] = transpose ? [c0 + d, r] : [r, c0 + d];
      if (transpose && row >= 16) return;
      wells[row * N_COLS + col] = { n0: 1e-3 / 2 ** (r % 5), efficiency: 1.95, tm: BLOCK_TM[k] };
    }
  }));
  return wells;
}

const an = analyse(readZpcr(buildZpcr({ wells: plate(), noise: 1 }), "blocks.zpcr"));

describe("detectStructure", () => {
  const s = detectStructure(an)!;

  it("finds 7 targets in 3-column blocks, splitting the two neighbours that melt alike", () => {
    expect(s.orientation).toBe("cols");
    expect(s.replicates).toBe(3);
    expect(s.blocks.map((b) => b.lines)).toEqual(BLOCK_START.map((c) => [c, c + 1, c + 2]));
    s.blocks.forEach((b, k) => expect(b.tm).toBeCloseTo(BLOCK_TM[k], 0));
  });

  it("finds one sample per row and lists the unused wells", () => {
    expect(s.sampleLines).toEqual([...Array(16).keys()]);
    expect(s.unassigned).toHaveLength(8 * 7); // third well of each block in rows I-P
    expect(s.unassigned).toContain("I3");
    expect(s.unassigned).not.toContain("A3");
  });

  it("proposes names for the amplified wells only", () => {
    const l = proposeLayout(s, ["GAPDH", "ACTB"], ROWS.map((r) => `S${r}`));
    expect(l.A1).toEqual({ sample: "SA", target: "GAPDH", type: "Unknown", condition: "" });
    expect(l.P5.target).toBe("ACTB");
    expect(l.A7.target).toBe(""); // no name given for block 3
    expect(l.I3).toBeUndefined();
    expect(l.A16).toBeUndefined();
  });

  it("detects the transposed layout (targets in blocks of rows)", () => {
    const t = analyse(readZpcr(buildZpcr({ wells: plate(true), noise: 1 }), "t.zpcr"));
    const st = detectStructure(t)!;
    expect(st.orientation).toBe("rows");
    expect(st.blocks[0].lines).toEqual([0, 1, 2]);
  });

  it("returns null for a nearly empty plate", () => {
    const w: (SynthWell | undefined)[] = new Array(N_WELLS).fill(undefined);
    w[0] = { n0: 1e-3, tm: 80 };
    expect(detectStructure(analyse(readZpcr(buildZpcr({ wells: w }), "e.zpcr")))).toBeNull();
  });
});

describe("assay library", () => {
  const lib: Assay[] = [
    { name: "GAPDH", tm: 80.2, efficiency: 1.98, reference: true },
    { name: "IL6", tm: 80.9, efficiency: null, reference: false },
    { name: "TNF", tm: 86, efficiency: 1.9, reference: false },
    { name: "NoTm", tm: null, efficiency: 2, reference: false },
  ];

  it("matches a melt peak to assays within the tolerance, closest first", () => {
    expect(matchAssays(80.3, lib).map((m) => m.assay.name)).toEqual(["GAPDH", "IL6"]);
    expect(matchAssays(80.3, lib, 0.5).map((m) => m.assay.name)).toEqual(["GAPDH"]);
    expect(matchAssays(70, lib)).toEqual([]);
    expect(matchAssays(NaN, lib)).toEqual([]);
  });

  it("learns Tm and efficiency per target from a named plate", () => {
    const s = detectStructure(an)!;
    const l = proposeLayout(s, ["GAPDH", "T2", "T3"], ROWS.map((r) => r));
    const learned = learnAssays(an, l);
    expect(learned.map((a) => a.name)).toEqual(["GAPDH", "T2", "T3"]);
    expect(learned[0].tm).toBeCloseTo(80, 0);
    expect(learned[0].reference).toBe(true);
    expect(learned[2].efficiency).toBeGreaterThan(1.8);
    expect(learned[0].n).toBe(8 * 3 + 8 * 2);
  });

  it("merges by name without losing values", () => {
    const m = mergeAssays(lib, [{ name: "gapdh", tm: 81, efficiency: null, reference: false }, { name: "ACTB", tm: 83, efficiency: null, reference: true }]);
    expect(m.find((a) => a.name === "GAPDH")).toEqual({ name: "GAPDH", tm: 81, efficiency: 1.98, reference: true });
    expect(m.map((a) => a.name)).toContain("ACTB");
  });

  it("round-trips through CSV, and reads other column names and decimal commas", () => {
    expect(assaysFromCsv(assaysToCsv(lib))).toEqual(lib);
    const other = assaysFromCsv("Gene;Tm;E;Ref\nB2M;79,5;1,95;x\n");
    expect(other).toEqual([{ name: "B2M", tm: 79.5, efficiency: 1.95, reference: true }]);
    expect(() => assaysFromCsv("foo,bar\n1,2\n")).toThrow(/name/);
  });

  it("knows common reference genes in human and mouse spelling", () => {
    expect(isLikelyReference("Gapdh")).toBe(true);
    expect(isLikelyReference("Rpl13a")).toBe(true);
    expect(isLikelyReference("IL6")).toBe(false);
    expect(referenceGeneSuggestions()).toEqual(expect.arrayContaining(["GAPDH", "Gapdh", "18S rRNA"]));
  });

  it("feeds QC: warns when a target melts away from its library Tm", () => {
    const s = detectStructure(an)!;
    const l = proposeLayout(s, BLOCK_TM.map((_, k) => `T${k + 1}`), ROWS.map((r) => r));
    const ok = qcReport(an, l, {}, new Set(), { T1: 80.2 });
    expect(ok.flags.some((f) => f.rule === "tm-expected")).toBe(false);
    const off = qcReport(an, l, {}, new Set(), { T1: 82.5 });
    const f = off.flags.find((x) => x.rule === "tm-expected")!;
    expect(f.target).toBe("T1");
    expect(f.wells).toContain("A1");
    expect(WELLS.indexOf(f.wells[0])).toBe(wellIndex("A1"));
  });
});
