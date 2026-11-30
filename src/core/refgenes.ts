// Reference gene stability (which reference genes to trust).
//
// geNorm M (Vandesompele et al. 2002): for candidate j, the mean over the
// other candidates k of the SD across samples of log2(RQ_j / RQ_k). A gene
// that varies with the other candidates has a high M. Genes are ranked by
// removing the least stable one and recomputing until two remain.
// Pairwise variation V(n/n+1): SD across samples of log2(NF_n / NF_n+1),
// where NF_n is the geometric mean of the n most stable genes; below 0.15
// means adding gene n+1 is not needed.
// CV (Hellemans et al. 2007): coefficient of variation of a candidate's
// relative quantity normalised to the other candidates.
// Usual limits: M < 0.5 (homogeneous samples) or < 1 (heterogeneous);
// CV < 0.25 or < 0.5.

import { replicateStatsOf, type WellRecord } from "./expression";

export interface GeneStability {
  target: string;
  m: number;    // geNorm M among all candidates
  cv: number;   // CV of normalised relative quantity among all candidates
  rank: number; // 1 = most stable (stepwise geNorm ranking; the last two share rank 1)
  verdict: "ideal" | "acceptable" | "unstable";
}

/**
 * Maestro's Ideal / Acceptable / Unstable classes; its guide gives no cut-offs,
 * so these use the published ones (Hellemans et al. 2007): ideal if
 * M < 0.5 and CV < 0.25, acceptable if M < 1 and CV < 0.5.
 */
export function stabilityVerdict(m: number, cv: number): GeneStability["verdict"] {
  if (m < 0.5 && cv < 0.25) return "ideal";
  if (m < 1 && cv < 0.5) return "acceptable";
  return "unstable";
}

export interface StabilityResult {
  genes: GeneStability[];         // sorted by rank
  steps: { genes: string[]; m: number[] }[]; // M at each elimination step
  pairwiseV: { n: number; v: number }[];      // V(n/n+1), n = 2..
  samples: string[];              // samples with a value for every candidate
  warnings: string[];
}

const sd = (v: number[]) => {
  if (v.length < 2) return NaN;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / (v.length - 1));
};

export function geneStability(
  records: WellRecord[], candidates: string[], opts: { efficiencies?: Record<string, number>; excludeWells?: Set<string> } = {},
): StabilityResult {
  const warnings: string[] = [];
  const reps = replicateStatsOf(records, opts.excludeWells).filter((r) => candidates.includes(r.target) && r.n > 0);
  const samples = [...new Set(reps.map((r) => r.sample))]
    .filter((s) => candidates.every((t) => reps.some((r) => r.sample === s && r.target === t)))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const empty = { genes: [], steps: [], pairwiseV: [], samples, warnings };
  if (candidates.length < 2) { warnings.push("Choose at least two candidate reference genes."); return empty; }
  if (samples.length < 2) { warnings.push("Need at least two samples measured with every candidate."); return empty; }
  const dropped = new Set(reps.map((r) => r.sample)).size - samples.length;
  if (dropped) warnings.push(`${dropped} sample(s) left out: not measured with every candidate.`);

  // a[t][s] = log2 relative quantity (offset irrelevant: only differences are used)
  const a = new Map(candidates.map((t) => {
    const l = Math.log2(opts.efficiencies?.[t] ?? 2);
    return [t, samples.map((s) => -reps.find((r) => r.sample === s && r.target === t)!.meanCq * l)];
  }));
  const mOf = (genes: string[]) => genes.map((j) => {
    const others = genes.filter((k) => k !== j);
    return others.reduce((acc, k) => acc + sd(a.get(j)!.map((v, i) => v - a.get(k)![i])), 0) / others.length;
  });
  const cvOf = (j: string) => {
    const others = candidates.filter((k) => k !== j);
    const nrq = a.get(j)!.map((v, i) => 2 ** (v - others.reduce((acc, k) => acc + a.get(k)![i], 0) / others.length));
    const mean = nrq.reduce((x, y) => x + y, 0) / nrq.length;
    return sd(nrq) / mean;
  };

  const steps: { genes: string[]; m: number[] }[] = [];
  const removed: string[] = [];
  let cur = [...candidates];
  while (cur.length >= 2) {
    const m = mOf(cur);
    steps.push({ genes: [...cur], m });
    if (cur.length === 2) break;
    const worst = m.indexOf(Math.max(...m));
    removed.push(cur[worst]);
    cur = cur.filter((_, k) => k !== worst);
  }
  const order = [...cur, ...removed.reverse()]; // most stable first
  const allM = mOf(candidates);
  const genes = order.map((t, k) => {
    const m = allM[candidates.indexOf(t)], cv = cvOf(t);
    return { target: t, m, cv, rank: Math.max(1, k), verdict: stabilityVerdict(m, cv) };
  });

  const nf = (n: number) => samples.map((_, i) => order.slice(0, n).reduce((acc, t) => acc + a.get(t)![i], 0) / n);
  const pairwiseV: { n: number; v: number }[] = [];
  for (let n = 2; n < order.length; n++) {
    const x = nf(n), y = nf(n + 1);
    pairwiseV.push({ n, v: sd(x.map((v, i) => v - y[i])) });
  }
  return { genes, steps, pairwiseV, samples, warnings };
}
