// Small numeric helpers that reproduce the NumPy / pandas behaviour the
// Python reference implementation relies on. Keep them exact: the parity
// tests compare results to the Python code to 1e-6.

export type Vec = ArrayLike<number>;

export function mean(v: Vec): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i];
  return s / v.length;
}

/** Variance with `ddof` delta degrees of freedom (NumPy convention). */
export function variance(v: Vec, ddof = 0): number {
  const m = mean(v);
  let s = 0;
  for (let i = 0; i < v.length; i++) s += (v[i] - m) ** 2;
  return s / (v.length - ddof);
}

export function std(v: Vec, ddof = 0): number {
  return Math.sqrt(variance(v, ddof));
}

/** Median ignoring NaN (like pandas Series.median). */
export function median(v: Vec): number {
  const a = Array.from(v).filter((x) => !Number.isNaN(x)).sort((p, q) => p - q);
  if (a.length === 0) return NaN;
  const h = a.length >> 1;
  return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2;
}

/** Least-squares straight line: returns [slope, intercept] (np.polyfit(x, y, 1)). */
export function linfit(x: Vec, y: Vec): [number, number] {
  const mx = mean(x), my = mean(y);
  let sxy = 0, sxx = 0;
  for (let i = 0; i < x.length; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
  }
  const slope = sxy / sxx;
  return [slope, my - slope * mx];
}

/**
 * np.gradient: second-order central differences inside, first-order at the
 * edges. With `x`, uses NumPy's formula for (possibly) uneven spacing.
 */
export function gradient(f: Vec, x?: Vec): Float64Array {
  const n = f.length;
  const g = new Float64Array(n);
  if (n < 2) return g;
  if (!x) {
    g[0] = f[1] - f[0];
    g[n - 1] = f[n - 1] - f[n - 2];
    for (let i = 1; i < n - 1; i++) g[i] = (f[i + 1] - f[i - 1]) / 2;
    return g;
  }
  g[0] = (f[1] - f[0]) / (x[1] - x[0]);
  g[n - 1] = (f[n - 1] - f[n - 2]) / (x[n - 1] - x[n - 2]);
  for (let i = 1; i < n - 1; i++) {
    const hs = x[i] - x[i - 1], hd = x[i + 1] - x[i];
    g[i] = (hs * hs * f[i + 1] + (hd * hd - hs * hs) * f[i] - hd * hd * f[i - 1]) / (hs * hd * (hd + hs));
  }
  return g;
}

/** pandas rolling(window, center=True, min_periods=1).mean() for odd windows. */
export function rollingMean(f: Vec, window = 3): Float64Array {
  const n = f.length, h = (window - 1) >> 1;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - h); k <= Math.min(n - 1, i + h); k++) { s += f[k]; c++; }
    out[i] = s / c;
  }
  return out;
}

/** First index of the maximum (np.argmax). */
export function argmax(v: Vec): number {
  let best = 0;
  for (let i = 1; i < v.length; i++) if (v[i] > v[best]) best = i;
  return best;
}

/** Format with one decimal using round-half-to-even, like Python's f"{x:.1f}". */
export function fmt1(x: number): string {
  const t = x * 10, fl = Math.floor(t), frac = t - fl;
  let r: number;
  if (Math.abs(frac - 0.5) < 1e-9) r = fl % 2 === 0 ? fl : fl + 1;
  else r = Math.round(t);
  return (r / 10).toFixed(1);
}
