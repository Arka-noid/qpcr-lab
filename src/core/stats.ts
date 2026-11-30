// Statistical tests used in gene expression, matching what CFX Maestro reports
// (see docs/maestro-reference.md): Student's t-test (Maestro's default) next
// to Welch's, one-way ANOVA with Benjamini-Hochberg across targets, Tukey's
// HSD for pairwise group comparisons, Shapiro-Wilk normality and t-based
// confidence intervals. Distribution functions are ports of the standard
// algorithms used by R (ptukey: Copenhaver & Holland 1988; swilk: Royston
// 1995, AS R94); tests compare them with SciPy.

import { betaInc, lgamma } from "./expression";

// ------------------------------------------------------------------ normal distribution

/** Regularised lower incomplete gamma P(a, x) (series / continued fraction). */
function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let sum = 1 / a, del = sum, ap = a;
    for (let n = 0; n < 500; n++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-16) break; }
    return sum * Math.exp(-x + a * Math.log(x) - lgamma(a));
  }
  let b = x + 1 - a, c = 1 / 1e-300, d = 1 / b, h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-16) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
}

/** Standard normal cumulative distribution. */
export function pnorm(x: number): number {
  const p = 0.5 * gammaP(0.5, (x * x) / 2); // = erf(|x|/sqrt2) / 2
  return x >= 0 ? 0.5 + p : 0.5 - p;
}

/** Standard normal quantile (Acklam's approximation plus one Halley refinement step). */
export function qnorm(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  let x: number;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= 1 - lo) {
    const q = p - 0.5, r = q * q;
    x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const e = pnorm(x) - p, u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2);
  return x - u / (1 + (x * u) / 2);
}

// ------------------------------------------------------------------ t distribution

/** P(T <= t) for Student's t with df degrees of freedom. */
export function pt(t: number, df: number): number {
  const tail = 0.5 * betaInc(df / 2, 0.5, df / (df + t * t));
  return t >= 0 ? 1 - tail : tail;
}

/** Quantile of Student's t (bisection on pt; accurate to ~1e-12). */
export function qt(p: number, df: number): number {
  if (p === 0.5) return 0;
  if (p < 0.5) return -qt(1 - p, df);
  let lo = 0, hi = 1;
  while (pt(hi, df) < p) hi *= 2;
  for (let i = 0; i < 200 && hi - lo > 1e-13 * hi; i++) {
    const mid = (lo + hi) / 2;
    if (pt(mid, df) < p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
const ss = (x: number[]) => { const m = mean(x); return x.reduce((a, v) => a + (v - m) ** 2, 0); };

/** Student's two-sample t-test with pooled variance (two-sided); what Maestro uses. */
export function studentTTest(a: number[], b: number[]): { t: number; df: number; p: number } {
  if (a.length < 2 || b.length < 2) return { t: NaN, df: NaN, p: NaN };
  const df = a.length + b.length - 2;
  const sp2 = (ss(a) + ss(b)) / df;
  const diff = mean(a) - mean(b);
  if (sp2 === 0) return { t: diff === 0 ? 0 : Infinity, df, p: diff === 0 ? 1 : 0 };
  const t = diff / Math.sqrt(sp2 * (1 / a.length + 1 / b.length));
  return { t, df, p: betaInc(df / 2, 0.5, df / (df + t * t)) };
}

/** Two-sided confidence interval of the mean (t-based). NaN bounds if n < 2. */
export function meanCI(x: number[], level = 0.95): { mean: number; lo: number; hi: number } {
  const m = x.length ? mean(x) : NaN;
  if (x.length < 2) return { mean: m, lo: NaN, hi: NaN };
  const h = qt(1 - (1 - level) / 2, x.length - 1) * Math.sqrt(ss(x) / (x.length - 1) / x.length);
  return { mean: m, lo: m - h, hi: m + h };
}

// ------------------------------------------------------------------ multiple testing

/** Benjamini-Hochberg adjusted p-values (NaN stays NaN and is not counted). */
export function benjaminiHochberg(p: number[]): number[] {
  const idx = p.map((v, i) => [v, i] as const).filter(([v]) => !Number.isNaN(v)).sort((x, y) => x[0] - y[0]);
  const m = idx.length, out = p.map(() => NaN);
  let prev = 1;
  for (let r = m - 1; r >= 0; r--) {
    const [v, i] = idx[r];
    prev = Math.min(prev, (v * m) / (r + 1));
    out[i] = prev;
  }
  return out;
}

// ------------------------------------------------------------------ studentized range (Tukey)

const XLEG = [0.98156063424671925, 0.90411725637047486, 0.76990267419430469, 0.58731795428661745, 0.36783149899818019, 0.12523340851146892];
const ALEG = [0.04717533638651183, 0.10693932599531843, 0.16007832854334623, 0.20316742672306592, 0.23349253653835481, 0.24914704581340279];

/** P(range of cc standard normals <= w), rr independent ranges. */
function wprob(w: number, rr: number, cc: number): number {
  const bb = 8, C1 = -30, C3 = 60, nleg = 12, ihalf = 6;
  const qsqz = w * 0.5;
  if (qsqz >= bb) return 1;
  let prW = 2 * pnorm(qsqz) - 1;
  prW = prW >= 1 ? 1 : prW ** cc;
  const wincr = w > 3 ? 2 : 3;
  let blb = qsqz;
  const binc = (bb - qsqz) / wincr;
  let bub = blb + binc, einsum = 0;
  const cc1 = cc - 1;
  for (let wi = 1; wi <= wincr; wi++) {
    let elsum = 0;
    const a = 0.5 * (bub + blb), b = 0.5 * (bub - blb);
    for (let jj = 1; jj <= nleg; jj++) {
      let j: number, xx: number;
      if (ihalf < jj) { j = nleg - jj + 1; xx = XLEG[j - 1]; } else { j = jj; xx = -XLEG[j - 1]; }
      const ac = a + b * xx, qexpo = ac * ac;
      if (qexpo > C3) break;
      const pplus = 2 * pnorm(ac), pminus = 2 * pnorm(ac - w);
      let rinsum = pplus * 0.5 - pminus * 0.5;
      if (rinsum >= Math.exp(C1 / cc1)) {
        rinsum = ALEG[j - 1] * Math.exp(-(0.5 * qexpo)) * rinsum ** cc1;
        elsum += rinsum;
      }
    }
    elsum *= (2 * b * cc) / Math.sqrt(2 * Math.PI);
    einsum += elsum;
    blb = bub;
    bub += binc;
  }
  prW += einsum;
  if (prW <= Math.exp(C1 / rr)) return 0;
  prW **= rr;
  return prW >= 1 ? 1 : prW;
}

const XLEGQ = [0.98940093499164993, 0.94457502307323258, 0.86563120238783174, 0.75540440835500303,
  0.61787624440264375, 0.45801677765722739, 0.28160355077925891, 0.09501250983763744];
const ALEGQ = [0.02715245941175409, 0.06225352393864789, 0.09515851168249278, 0.12462897125553387,
  0.14959598881657673, 0.16915651939500254, 0.18260341504492359, 0.18945061045506850];

/** CDF of the studentized range for k means and df degrees of freedom. */
export function ptukey(q: number, k: number, df: number, rr = 1): number {
  if (q <= 0) return 0;
  if (df < 2 || k < 2) return NaN;
  if (df > 25000) return wprob(q, rr, k);
  const nlegq = 16, ihalfq = 8, eps1 = -30, eps2 = 1e-14;
  const f2 = df * 0.5;
  let f2lf = f2 * Math.log(df) - df * Math.LN2 - lgamma(f2);
  const f21 = f2 - 1, ff4 = df * 0.25;
  const ulen = df <= 100 ? 1 : df <= 800 ? 0.5 : df <= 5000 ? 0.25 : 0.125;
  f2lf += Math.log(ulen);
  let ans = 0;
  for (let i = 1; i <= 50; i++) {
    let otsum = 0;
    const twa1 = (2 * i - 1) * ulen;
    for (let jj = 1; jj <= nlegq; jj++) {
      let j: number, t1: number, qsqz: number;
      if (ihalfq < jj) {
        j = jj - ihalfq - 1;
        t1 = f2lf + f21 * Math.log(twa1 + XLEGQ[j] * ulen) - (XLEGQ[j] * ulen + twa1) * ff4;
        qsqz = q * Math.sqrt((XLEGQ[j] * ulen + twa1) * 0.5);
      } else {
        j = jj - 1;
        t1 = f2lf + f21 * Math.log(twa1 - XLEGQ[j] * ulen) + (XLEGQ[j] * ulen - twa1) * ff4;
        qsqz = q * Math.sqrt((-(XLEGQ[j] * ulen) + twa1) * 0.5);
      }
      if (t1 >= eps1) otsum += wprob(qsqz, rr, k) * ALEGQ[j] * Math.exp(t1);
    }
    if (i * ulen >= 1 && otsum <= eps2) break;
    ans += otsum;
  }
  return Math.min(ans, 1);
}

/** Quantile of the studentized range (bisection on ptukey). */
export function qtukey(p: number, k: number, df: number): number {
  let lo = 0, hi = 2;
  while (ptukey(hi, k, df) < p) hi *= 2;
  for (let i = 0; i < 100 && hi - lo > 1e-9; i++) {
    const mid = (lo + hi) / 2;
    if (ptukey(mid, k, df) < p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface TukeyPair {
  a: number; b: number;   // group indices
  diff: number;           // mean(a) - mean(b)
  lo: number; hi: number; // simultaneous confidence interval of diff
  p: number;              // family-wise adjusted p-value
}

/** Tukey's HSD (Tukey-Kramer for unequal group sizes) for all pairs of groups. */
export function tukeyHSD(groups: number[][], level = 0.95): TukeyPair[] {
  const k = groups.length, n = groups.reduce((a, g) => a + g.length, 0), df = n - k;
  if (k < 2 || df < 1 || groups.some((g) => !g.length)) return [];
  const mse = groups.reduce((a, g) => a + ss(g), 0) / df;
  const qcrit = qtukey(level, k, df);
  const out: TukeyPair[] = [];
  for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++) {
    const diff = mean(groups[i]) - mean(groups[j]);
    const se = Math.sqrt((mse / 2) * (1 / groups[i].length + 1 / groups[j].length));
    const p = se === 0 ? (diff === 0 ? 1 : 0) : 1 - ptukey(Math.abs(diff) / se, k, df);
    out.push({ a: i, b: j, diff, lo: diff - qcrit * se, hi: diff + qcrit * se, p: Math.max(0, Math.min(1, p)) });
  }
  return out;
}

// ------------------------------------------------------------------ Shapiro-Wilk

const poly = (cc: number[], x: number) => {
  let ret = cc[0];
  if (cc.length > 1) {
    let p = x * cc[cc.length - 1];
    for (let j = cc.length - 2; j > 0; j--) p = (p + cc[j]) * x;
    ret += p;
  }
  return ret;
};

/** Shapiro-Wilk W and p-value (Royston 1995, AS R94), for 3 <= n <= 5000. */
export function shapiroWilk(values: number[]): { w: number; p: number } {
  const x = values.filter((v) => !Number.isNaN(v)).sort((a, b) => a - b);
  const n = x.length;
  if (n < 3 || n > 5000) return { w: NaN, p: NaN };
  const range = x[n - 1] - x[0];
  if (range < 1e-19) return { w: NaN, p: NaN };
  const nn2 = Math.floor(n / 2);
  const a = new Array(nn2 + 1).fill(0); // 1-based
  if (n === 3) a[1] = Math.sqrt(0.5);
  else {
    const an25 = n + 0.25;
    let summ2 = 0;
    for (let i = 1; i <= nn2; i++) { a[i] = qnorm((i - 0.375) / an25); summ2 += a[i] ** 2; }
    summ2 *= 2;
    const ssumm2 = Math.sqrt(summ2), rsn = 1 / Math.sqrt(n);
    const a1 = poly([0, 0.221157, -0.147981, -2.07119, 4.434685, -2.706056], rsn) - a[1] / ssumm2;
    let i1: number, fac: number;
    if (n > 5) {
      i1 = 3;
      const a2 = -a[2] / ssumm2 + poly([0, 0.042981, -0.293762, -1.752461, 5.682633, -3.582633], rsn);
      fac = Math.sqrt((summ2 - 2 * a[1] ** 2 - 2 * a[2] ** 2) / (1 - 2 * a1 ** 2 - 2 * a2 ** 2));
      a[2] = a2;
    } else {
      i1 = 2;
      fac = Math.sqrt((summ2 - 2 * a[1] ** 2) / (1 - 2 * a1 ** 2));
    }
    a[1] = a1;
    for (let i = i1; i <= nn2; i++) a[i] /= -fac;
  }
  // W as the squared correlation between data and coefficients
  let sa = -a[1], sx = x[0] / range;
  for (let i = 1, j = n - 1; i < n; j--) {
    sx += x[i] / range;
    i++;
    if (i !== j) sa += Math.sign(i - j) * a[Math.min(i, j)];
  }
  sa /= n; sx /= n;
  let ssa = 0, ssx = 0, sax = 0;
  for (let i = 0, j = n - 1; i < n; i++, j--) {
    const asa = i !== j ? Math.sign(i - j) * a[1 + Math.min(i, j)] - sa : -sa;
    const xsx = x[i] / range - sx;
    ssa += asa * asa; ssx += xsx * xsx; sax += asa * xsx;
  }
  const ssassx = Math.sqrt(ssa * ssx);
  const w1 = ((ssassx - sax) * (ssassx + sax)) / (ssa * ssx);
  const w = 1 - w1;
  if (n === 3) {
    const p = (6 / Math.PI) * (Math.asin(Math.sqrt(w)) - Math.PI / 3);
    return { w, p: Math.max(0, p) };
  }
  let y = Math.log(w1);
  const xx = Math.log(n);
  let m: number, s: number;
  if (n <= 11) {
    const gamma = poly([-2.273, 0.459], n);
    if (y >= gamma) return { w, p: 1e-99 };
    y = -Math.log(gamma - y);
    m = poly([0.544, -0.39978, 0.025054, -6.714e-4], n);
    s = Math.exp(poly([1.3822, -0.77857, 0.062767, -0.0020322], n));
  } else {
    m = poly([-1.5861, -0.31082, -0.083751, 0.0038915], xx);
    s = Math.exp(poly([-0.4803, -0.082676, 0.0030302], xx));
  }
  return { w, p: 1 - pnorm((y - m) / s) };
}
