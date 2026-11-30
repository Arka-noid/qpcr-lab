// Small statistics for charts: hierarchical clustering (clustergram) and
// box-plot summaries.

export type Dendrogram =
  | { leaf: number; height: 0 }
  | { left: Dendrogram; right: Dendrogram; height: number; size: number };

/**
 * Agglomerative clustering of the rows of `data` with average linkage
 * (UPGMA) on Euclidean distance. Missing values (NaN) are skipped pairwise
 * and the distance is scaled up to the full number of columns.
 * Returns the tree and the leaf order for drawing.
 */
export function hclust(data: number[][]): { tree: Dendrogram | null; order: number[] } {
  const n = data.length;
  if (!n) return { tree: null, order: [] };
  const dist = (x: number[], y: number[]) => {
    let s = 0, k = 0;
    for (let i = 0; i < x.length; i++) if (!Number.isNaN(x[i]) && !Number.isNaN(y[i])) { s += (x[i] - y[i]) ** 2; k++; }
    return k ? Math.sqrt((s * x.length) / k) : Infinity;
  };
  const d0 = data.map((x) => data.map((y) => dist(x, y)));
  let clusters: { node: Dendrogram; members: number[] }[] = data.map((_, i) => ({ node: { leaf: i, height: 0 }, members: [i] }));
  const between = (a: number[], b: number[]) => {
    let s = 0, k = 0;
    for (const i of a) for (const j of b) if (Number.isFinite(d0[i][j])) { s += d0[i][j]; k++; }
    return k ? s / k : Infinity;
  };
  while (clusters.length > 1) {
    let bi = 0, bj = 1, best = Infinity;
    for (let i = 0; i < clusters.length; i++)
      for (let j = i + 1; j < clusters.length; j++) {
        const v = between(clusters[i].members, clusters[j].members);
        if (v < best) { best = v; bi = i; bj = j; }
      }
    const a = clusters[bi], b = clusters[bj];
    const members = [...a.members, ...b.members];
    const node: Dendrogram = { left: a.node, right: b.node, height: Number.isFinite(best) ? best : 0, size: members.length };
    clusters = clusters.filter((_, k) => k !== bi && k !== bj);
    clusters.push({ node, members });
  }
  const order: number[] = [];
  const walk = (t: Dendrogram): void => {
    if ("leaf" in t) order.push(t.leaf);
    else { walk(t.left); walk(t.right); }
  };
  walk(clusters[0].node);
  return { tree: clusters[0].node, order };
}

export interface BoxStats {
  n: number;
  min: number; q1: number; median: number; q3: number; max: number;
  lowWhisker: number; highWhisker: number; // furthest points within 1.5 x IQR of the box
  outliers: number[];
}

/** Quartiles by linear interpolation (NumPy's default), Tukey whiskers. */
export function boxStats(values: number[]): BoxStats | null {
  const v = values.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (p: number) => {
    const h = (v.length - 1) * p, lo = Math.floor(h);
    return v[lo] + (h - lo) * ((v[Math.min(lo + 1, v.length - 1)]) - v[lo]);
  };
  const q1 = q(0.25), q3 = q(0.75), iqr = q3 - q1;
  const inside = v.filter((x) => x >= q1 - 1.5 * iqr && x <= q3 + 1.5 * iqr);
  return {
    n: v.length, min: v[0], q1, median: q(0.5), q3, max: v[v.length - 1],
    lowWhisker: inside[0], highWhisker: inside[inside.length - 1],
    outliers: v.filter((x) => x < q1 - 1.5 * iqr || x > q3 + 1.5 * iqr),
  };
}
