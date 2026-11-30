// Reference values computed with SciPy 1.18.1 (scipy.stats: ttest_ind,
// t.ppf, studentized_range.cdf, tukey_hsd, false_discovery_control, shapiro,
// f_oneway). SciPy's shapiro uses the same AS R94 algorithm as R.
import { describe, expect, it } from "vitest";
import {
  benjaminiHochberg, meanCI, oneWayAnova, pnorm, ptukey, qnorm, qt, qtukey, shapiroWilk, studentTTest, tukeyHSD, welchTTest,
} from "../src/core";

const a = [1.1, 2.3, 1.9, 2.8], b = [3.2, 3.9, 4.4, 3.1], c = [2.0, 2.6, 2.2, 3.0, 2.4];

describe("distributions", () => {
  it("normal CDF and quantile", () => {
    expect(pnorm(1.959963984540054)).toBeCloseTo(0.975, 13);
    expect(pnorm(-3)).toBeCloseTo(0.0013498980316301, 14);
    for (const p of [1e-10, 0.001, 0.2, 0.5, 0.9, 0.999999]) expect(pnorm(qnorm(p))).toBeCloseTo(p, 12);
  });

  it("t quantiles", () => {
    const ref: [number, number, number][] = [[0.975, 1, 12.706204736174694], [0.975, 3, 3.1824463052837078],
      [0.975, 10, 2.228138851986274], [0.95, 7, 1.8945786050900058], [0.995, 30, 2.7499956535672254]];
    for (const [p, df, v] of ref) expect(qt(p, df)).toBeCloseTo(v, 9);
  });

  it("studentized range CDF", () => {
    const ref: [number, number, number, number][] = [[3.877, 3, 10, 0.9500129112467469], [3.958, 4, 20, 0.9499787888648475],
      [2.0, 3, 6, 0.6077439238862422], [5.5, 5, 12, 0.9849817074934044], [1.0, 2, 4, 0.48148148148148145],
      [8.0, 6, 3, 0.9493730790677098], [3.3, 10, 60, 0.6163497774656319]];
    for (const [q, k, df, v] of ref) expect(ptukey(q, k, df)).toBeCloseTo(v, 6);
    expect(qtukey(0.95, 3, 10)).toBeCloseTo(3.877, 3);
  });
});

describe("tests", () => {
  it("Student and Welch t-tests", () => {
    expect(studentTTest(a, b).p).toBeCloseTo(0.013798158030638276, 12);
    expect(welchTTest(a, b).p).toBeCloseTo(0.014332455532897631, 9);
    expect(studentTTest([1], b).p).toBeNaN();
  });

  it("one-way ANOVA", () => {
    expect(oneWayAnova([a, b, c]).pValue).toBeCloseTo(0.006198745139639412, 12);
  });

  it("Tukey HSD p-values", () => {
    const r = tukeyHSD([a, b, c]);
    const p = (i: number, j: number) => r.find((x) => x.a === i && x.b === j)!.p;
    expect(p(0, 1)).toBeCloseTo(0.006273815006819006, 6);
    expect(p(0, 2)).toBeCloseTo(0.5457914180463241, 6);
    expect(p(1, 2)).toBeCloseTo(0.02537244910065206, 6);
    const ab = r.find((x) => x.a === 0 && x.b === 1)!;
    expect(ab.hi).toBeLessThan(0); // significant: interval excludes 0
    expect(tukeyHSD([a])).toEqual([]);
  });

  it("Benjamini-Hochberg", () => {
    const r = benjaminiHochberg([0.01, 0.04, 0.03, 0.2, 0.5, 0.001]);
    [0.03, 0.06, 0.06, 0.24, 0.5, 0.006].forEach((v, i) => expect(r[i]).toBeCloseTo(v, 12));
    expect(benjaminiHochberg([NaN, 0.01])).toEqual([NaN, 0.01]);
  });

  it("Shapiro-Wilk W and p", () => {
    const big = [0.3456, 0.8216, 0.3304, -1.3032, 0.9054, 0.4464, -0.537, 0.5811, 0.3646, 0.2941, 0.0284, 0.5467, -0.7365,
      -0.1629, -0.4821, 0.5988, 0.0397, -0.2925, -0.7819, -0.2572, 0.0081, -0.2756, 1.2941, 1.0067, -2.7112, -1.889, -0.1748,
      -0.4222, 0.2136, 0.2173, 2.1178, -1.112, -0.3776, 2.0428, 0.6467, 0.6631, -0.514, -1.6481, 0.1675, 0.109];
    const ref: [number[], number, number][] = [
      [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.970164611230666, 0.8923673075239242],
      [[1, 1.2, 1.1, 1.3, 1.25, 5.0, 1.15, 1.05], 0.49026145336843097, 7.884969415098914e-6],
      [[2.1, 3.4, 2.9], 0.9825581395348839, 0.7470303510341705],
      [[4.2, 5.1, 3.9, 4.8, 5.5, 4.4, 4.9, 5.0, 4.1, 4.6, 5.3, 4.7], 0.9810747601935148, 0.9875637166511193],
      [big, 0.965084706638686, 0.24888858924445417],
    ];
    for (const [x, w, p] of ref) {
      const r = shapiroWilk(x);
      expect(r.w).toBeCloseTo(w, 5);
      expect(r.p).toBeCloseTo(p, 4);
    }
    expect(shapiroWilk([1, 2]).p).toBeNaN();
  });

  it("t-based confidence interval", () => {
    const r = meanCI([1, 2, 3, 4]);
    const h = 3.1824463052837078 * Math.sqrt(5 / 3 / 4);
    expect(r.lo).toBeCloseTo(2.5 - h, 9);
    expect(r.hi).toBeCloseTo(2.5 + h, 9);
  });
});
