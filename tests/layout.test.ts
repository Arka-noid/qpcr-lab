import { describe, expect, it } from "vitest";
import { applyToWells, clearWells, layoutFromCsv, layoutToCsv, normaliseWell, pasteGrid, type Layout } from "../src/core";

describe("layout editing", () => {
  it("auto-numbers samples in triplicates across rows", () => {
    const { layout, next } = applyToWells({}, ["A3", "A1", "A2", "B1", "B2", "B3"], { sample: "S#", target: "GAPDH" },
      { replicates: 3, start: 1, order: "row" });
    expect(["A1", "A2", "A3"].map((w) => layout[w].sample)).toEqual(["S1", "S1", "S1"]);
    expect(layout.B3.sample).toBe("S2");
    expect(layout.B3.target).toBe("GAPDH");
    expect(next).toBe(3);
  });

  it("numbers down columns when asked", () => {
    const { layout } = applyToWells({}, ["A1", "A2", "B1", "B2"], { sample: "S#" }, { replicates: 1, start: 5, order: "col" });
    expect([layout.A1.sample, layout.B1.sample, layout.A2.sample, layout.B2.sample]).toEqual(["S5", "S6", "S7", "S8"]);
  });

  it("leaves fields that were not given unchanged", () => {
    let l: Layout = applyToWells({}, ["A1"], { sample: "x", target: "T1", type: "Unknown" }).layout;
    l = applyToWells(l, ["A1"], { type: "NTC" }).layout;
    expect(l.A1).toMatchObject({ sample: "x", target: "T1", type: "NTC" });
    expect(clearWells(l, ["A1"]).A1).toBeUndefined();
  });

  it("pastes an Excel grid from the top-left well", () => {
    const l = pasteGrid({}, "a\tb\nc\td\n", "B2", "sample");
    expect([l.B2.sample, l.B3.sample, l.C2.sample, l.C3.sample]).toEqual(["a", "b", "c", "d"]);
  });
});

describe("layout CSV", () => {
  it("round-trips through our own format", () => {
    const l = applyToWells({}, ["A1", "P24"], { sample: 'Donor "1", day 2', target: "IL6", type: "Unknown", condition: "treated" }).layout;
    const back = layoutFromCsv(layoutToCsv(l));
    expect(back.layout).toEqual(l);
    expect(back.wells).toBe(2);
  });

  it("reads the original Python editor's files (no condition column)", () => {
    const csv = "well,row,column,sample,target,type\nA1,A,1,S1,GAPDH,\nA2,A,2,,,NTC\nA3,A,3,,,\n";
    const r = layoutFromCsv(csv);
    expect(r.layout.A1).toEqual({ sample: "S1", target: "GAPDH", type: "", condition: "" });
    expect(r.layout.A2.type).toBe("NTC");
    expect(r.layout.A3).toBeUndefined();
  });

  it("reads a Maestro-style export with A01 wells, Content and preamble lines", () => {
    const csv = "File Name;run.pcrd\n\n;Well;Fluor;Target;Content;Sample;Biological Set Name;Cq\n" +
      ";A01;SYBR;Actb;Unkn-01;Ctrl 1;control;18.2\n;A02;SYBR;Actb;NTC;;;\n;B10;SYBR;Il6;Unkn-02;Tr 1;treated;25\n";
    const r = layoutFromCsv(csv);
    expect(r.layout.A1).toEqual({ sample: "Ctrl 1", target: "Actb", type: "Unknown", condition: "control" });
    expect(r.layout.A2).toMatchObject({ target: "Actb", type: "NTC" });
    expect(r.layout.B10.condition).toBe("treated");
  });

  it("normalises well names and rejects impossible ones", () => {
    expect(normaliseWell(" a01 ")).toBe("A1");
    expect(normaliseWell("P24")).toBe("P24");
    expect(normaliseWell("Q1")).toBeNull();
    expect(normaliseWell("A25")).toBeNull();
  });
});
