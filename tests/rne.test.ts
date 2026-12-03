import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXPRESSION, geneExpressionOf, parseProject, maestroExpressionFromCsv, parseLocaleNumber, relativeNormalizedExpression, type WellRecord,
} from "../src/core";

// Two reference genes and one target, three samples, technical replicates on one plate.
const cqs: Record<string, Record<string, number[]>> = {
  S1: { Gene: [24.0, 24.2, 24.1], RefA: [18.0, 18.1, 18.2], RefB: [20.0, 20.0, 20.3] },
  S2: { Gene: [22.0, 22.1, 21.9], RefA: [18.5, 18.4, 18.6], RefB: [20.4, 20.6, 20.5] },
  S3: { Gene: [26.0, 26.4],       RefA: [17.9, 18.0, 18.1], RefB: [19.9, 20.1, 20.0] },
  S4: { Gene: [23.0],             RefA: [18.0, 18.1, 18.2], RefB: [20.0, 20.1, 20.2] },
};
const records: WellRecord[] = Object.entries(cqs).flatMap(([sample, t]) =>
  Object.entries(t).flatMap(([target, v]) => v.map((cq, k) => ({ id: `${sample}-${target}-${k}`, cq, sample, target, type: "Unknown" as const, condition: "" }))));

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + (x - mean(v)) ** 2, 0) / (v.length - 1));

describe("relative normalized expression (no control, unscaled)", () => {
  const E: Record<string, number> = { Gene: 1.95, RefA: 2, RefB: 1.9 };
  const res = geneExpressionOf(records, { references: ["RefA", "RefB"], controlCondition: "", scaling: "none", efficiencies: E });
  const bars = relativeNormalizedExpression(res);
  const minCq = (t: string) => Math.min(...Object.values(cqs).map((s) => mean(s[t])));
  const rq = (s: string, t: string) => E[t] ** (minCq(t) - mean(cqs[s][t]));
  const relSem = (s: string, t: string) => Math.log(E[t]) * sd(cqs[s][t]) / Math.sqrt(cqs[s][t].length);

  it("is E^(lowest mean Cq − sample mean Cq) over the geometric mean of the references' RQ", () => {
    for (const s of ["S1", "S2", "S3", "S4"]) {
      const ne = rq(s, "Gene") / Math.sqrt(rq(s, "RefA") * rq(s, "RefB"));
      expect(bars.find((b) => b.sample === s)!.value).toBeCloseTo(ne, 10);
    }
    expect(bars.map((b) => b.target)).toEqual(["Gene", "Gene", "Gene", "Gene"]);
  });

  it("propagates the technical SEM as CFX Maestro does", () => {
    for (const s of ["S1", "S2", "S3"]) {
      const b = bars.find((x) => x.sample === s)!;
      const nf = Math.sqrt((relSem(s, "RefA") / 2) ** 2 + (relSem(s, "RefB") / 2) ** 2);
      expect(b.sem).toBeCloseTo(b.value * Math.sqrt(relSem(s, "Gene") ** 2 + nf ** 2), 10);
    }
  });

  it("has no error bar where a gene has a single well", () => {
    expect(bars.find((b) => b.sample === "S4")!.sem).toBeNaN();
  });

  it("matches the other scalings up to a factor per target", () => {
    const avg = relativeNormalizedExpression(geneExpressionOf(records, { references: ["RefA", "RefB"], controlCondition: "", scaling: "average", efficiencies: E }));
    const ratio = bars.map((b, i) => b.value / avg[i].value);
    ratio.forEach((r) => expect(r).toBeCloseTo(ratio[0], 10));
  });
});

describe("parseLocaleNumber", () => {
  it("reads decimal points and decimal commas", () => {
    expect(parseLocaleNumber("1.234")).toBe(1.234);
    expect(parseLocaleNumber("1,234")).toBe(1.234);
    expect(parseLocaleNumber(" 0,056 ")).toBe(0.056);
    expect(parseLocaleNumber("1.234,5")).toBe(1234.5);
    expect(parseLocaleNumber("1,234.5")).toBe(1234.5);
    expect(parseLocaleNumber("1,2E-03")).toBeCloseTo(0.0012, 12);
    expect(parseLocaleNumber("-3,5")).toBe(-3.5);
  });
  it("gives NaN for blanks and text", () => {
    for (const s of ["", "N/A", "abc", "1,2,3"]) expect(parseLocaleNumber(s)).toBeNaN();
  });
});

describe("maestroExpressionFromCsv", () => {
  it("reads a semicolon export with decimal commas and metadata lines above the table", () => {
    const text = [
      "File Name;run1.pcrd", "Created By User;someone", "",
      "Target;Sample;Ctrl;Expression;Expression SEM;Corrected Expression SEM;Mean Cq;Cq SEM",
      "Gene;S1;;1,000;0,052;0,061;24,10;0,06",
      "Gene;S2;;3,482;;;22,00;0,06",
      "Ref;S1;;0,998;0,031;0,031;18,10;0,06",
      "", "Something else;below",
    ].join("\r\n");
    const m = maestroExpressionFromCsv(text);
    expect(m.targets).toEqual(["Gene", "Ref"]);
    expect(m.samples).toEqual(["S1", "S2"]);
    expect(m.rows[0]).toMatchObject({ target: "Gene", sample: "S1", expression: 1, sem: 0.052 });
    expect(m.rows[1].expression).toBe(3.482);
    expect(m.rows[1].sem).toBeNaN();
    expect(m.rows).toHaveLength(3);
  });

  it("reads a comma export with quoted decimal commas and a Biological Set Name", () => {
    const text = 'Target,Sample,Biological Set Name,Expression,Expression SEM\nGene,S1,ctrl,"1,5","0,1"\nGene,S2,trt,2.25,0.2\n';
    const m = maestroExpressionFromCsv(text);
    expect(m.rows.map((r) => [r.sample, r.condition, r.expression, r.sem])).toEqual([["S1", "ctrl", 1.5, 0.1], ["S2", "trt", 2.25, 0.2]]);
  });

  it("reads tab-separated text and warns without an SEM column", () => {
    const m = maestroExpressionFromCsv("Target\tSample\tExpression\nGene\tS1\t0,5\n");
    expect(m.rows[0].expression).toBe(0.5);
    expect(m.warnings.join(" ")).toMatch(/no Expression SEM/);
  });

  it("refuses files without the needed columns, and Excel files", () => {
    expect(() => maestroExpressionFromCsv("Well,Sample,Target\nA1,S1,Gene\n")).toThrow(/Expression/);
    expect(() => maestroExpressionFromCsv("PK\u0003\u0004...")).toThrow(/Excel/);
  });
});

describe("project defaults", () => {
  it("default to no control, unscaled, and accept the new chart", () => {
    expect(DEFAULT_EXPRESSION).toMatchObject({ control: null, scaleTo: "none", chart: "rne" });
    const read = (expression: object) => parseProject(JSON.stringify({ format: "qpcr-lab-project", version: 2, expression })).project.expression;
    expect(read({ scaleTo: "none", chart: "rne" })).toMatchObject({ scaleTo: "none", chart: "rne" });
    expect(read({ scaleTo: "control", chart: "bar" })).toMatchObject({ scaleTo: "control", chart: "bar" });
  });
});
