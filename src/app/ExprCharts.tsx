// Gene expression charts (SVG): bar, box-and-whisker, volcano, clustergram.
// Conventions follow CFX Maestro's (docs/maestro-reference.md): log2 scale,
// up = red, down = green or blue, black = no change, X = no value.

import { useRef, useState, type ReactNode } from "react";
import { boxStats, hclust, type Dendrogram, type ExpressionResult } from "../core";
import { SERIES } from "./colors";
import { savePng, saveSvg } from "./chartExport";

export type ErrMode = "sd" | "sem" | "ci";
export type Scheme = "red-green" | "red-blue";

/** Card body for one chart, with SVG / PNG export. `children` receives the ref to put on the <svg>. */
export function ChartFrame({ name, controls, children }: {
  name: string; controls?: ReactNode; children: (ref: React.RefObject<SVGSVGElement | null>) => ReactNode;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [scale, setScale] = useState(3);
  return (
    <div>
      <div className="chart-tools">
        {controls}
        <span className="chart-export">
          <button onClick={() => ref.current && saveSvg(ref.current, name)} title="Vector image for editing or publication">SVG</button>
          <button onClick={() => ref.current && savePng(ref.current, name, scale)}>PNG</button>
          <select value={scale} onChange={(e) => setScale(Number(e.target.value))} aria-label="PNG resolution">
            {[1, 2, 3, 4, 6, 8].map((s) => <option key={s} value={s}>{s}×</option>)}
          </select>
        </span>
      </div>
      <div className="chart-scroll">{children(ref)}</div>
    </div>
  );
}

export function niceTicks(lo: number, hi: number, n = 6): number[] {
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(Number(t.toPrecision(6)));
  return out;
}

const err = (c: ExpressionResult["conditions"][number], mode: ErrMode, mult: number): [number, number] => {
  if (mode === "ci") return [c.ciLo, c.ciHi];
  const e = (mode === "sem" ? c.sdLog2 / Math.sqrt(c.n) : c.sdLog2) * mult;
  return [c.meanLog2 - e, c.meanLog2 + e];
};

// ------------------------------------------------------------------ bar chart

export function BarChart({ res, control, errMode, mult, svgRef }: {
  res: ExpressionResult; control: string; errMode: ErrMode; mult: number; svgRef: React.RefObject<SVGSVGElement | null>;
}) {
  const conds = [...new Set(res.conditions.map((c) => c.condition))];
  const targets = res.targets.filter((t) => res.conditions.some((c) => c.target === t));
  const vals = res.conditions.flatMap((c) => err(c, errMode, mult)).concat(res.conditions.map((c) => c.meanLog2))
    .concat(res.samples.map((s) => s.log2Nrq)).filter(Number.isFinite);
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const pad = (hi - lo || 1) * 0.1; lo -= pad; hi += pad;
  const W = Math.max(380, targets.length * (conds.length * 34 + 40) + 70), H = 280, L = 50, B = 50, T = 10;
  const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const groupW = (W - L - 10) / Math.max(1, targets.length), barW = Math.min(30, (groupW - 20) / conds.length);
  return (
    <svg ref={svgRef} width={W} height={H} role="img" aria-label="log2 fold change by target and condition" className="foldchart">
      {niceTicks(lo, hi).map((t) => (
        <g key={t}><line x1={L} x2={W - 10} y1={y(t)} y2={y(t)} className="gridline" />
          <text x={L - 6} y={y(t) + 4} textAnchor="end" className="axis">{t}</text></g>
      ))}
      <line x1={L} x2={W - 10} y1={y(0)} y2={y(0)} className="zero" />
      <text transform={`translate(12 ${(T + H - B) / 2}) rotate(-90)`} textAnchor="middle" className="axis">log2 relative expression</text>
      {targets.map((t, ti) => {
        const gx = L + ti * groupW + (groupW - barW * conds.length) / 2;
        return (
          <g key={t}>
            {conds.map((c, ci) => {
              const row = res.conditions.find((r) => r.target === t && r.condition === c);
              if (!row) return null;
              const x = gx + ci * barW, color = SERIES[ci % SERIES.length];
              const [e0, e1] = err(row, errMode, mult);
              const pts = res.samples.filter((s) => s.target === t && s.condition === c && Number.isFinite(s.log2Nrq));
              return (
                <g key={c}>
                  <title>{`${t} · ${c}: fold ${row.fold.toFixed(2)} (n = ${row.n})`}</title>
                  <rect x={x + 3} width={barW - 6} y={Math.min(y(0), y(row.meanLog2))} height={Math.abs(y(row.meanLog2) - y(0))}
                    fill={color} opacity={c === control ? 0.35 : 0.75} />
                  {Number.isFinite(e0) && Number.isFinite(e1) && (
                    <g className="err">
                      <line x1={x + barW / 2} x2={x + barW / 2} y1={y(e0)} y2={y(e1)} />
                      <line x1={x + barW / 2 - 5} x2={x + barW / 2 + 5} y1={y(e1)} y2={y(e1)} />
                      <line x1={x + barW / 2 - 5} x2={x + barW / 2 + 5} y1={y(e0)} y2={y(e0)} />
                    </g>
                  )}
                  {pts.map((p, k) => (
                    <circle key={p.sample} cx={x + barW / 2 + (k - (pts.length - 1) / 2) * 3} cy={y(p.log2Nrq)} r={2.6} className="dot">
                      <title>{`${p.sample}: fold ${p.fold.toFixed(2)}`}</title></circle>
                  ))}
                </g>
              );
            })}
            <text x={L + ti * groupW + groupW / 2} y={H - B + 16} textAnchor="middle" className="label">{t}</text>
          </g>
        );
      })}
      <Legend conds={conds} control={control} x={L} y={H - 12} />
    </svg>
  );
}

function Legend({ conds, control, x, y }: { conds: string[]; control: string; x: number; y: number }) {
  return (
    <>
      {conds.map((c, ci) => (
        <g key={c} transform={`translate(${x + ci * 130} ${y})`}>
          <rect width={10} height={10} y={-9} fill={SERIES[ci % SERIES.length]} opacity={c === control ? 0.35 : 0.75} />
          <text x={14} className="axis">{c}{c === control ? " (control)" : ""}</text>
        </g>
      ))}
    </>
  );
}

// ------------------------------------------------------------------ box and whisker

export function BoxChart({ res, control, svgRef }: { res: ExpressionResult; control: string; svgRef: React.RefObject<SVGSVGElement | null> }) {
  const conds = [...new Set(res.conditions.map((c) => c.condition))];
  const targets = res.targets.filter((t) => res.conditions.some((c) => c.target === t));
  const values = (t: string, c: string) => res.samples.filter((s) => s.target === t && s.condition === c && Number.isFinite(s.log2Nrq));
  const all = res.samples.map((s) => s.log2Nrq).filter(Number.isFinite);
  let lo = Math.min(0, ...all), hi = Math.max(0, ...all);
  const pad = (hi - lo || 1) * 0.1; lo -= pad; hi += pad;
  const W = Math.max(380, targets.length * (conds.length * 36 + 40) + 70), H = 280, L = 50, B = 50, T = 10;
  const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const groupW = (W - L - 10) / Math.max(1, targets.length), bw = Math.min(30, (groupW - 20) / conds.length);
  return (
    <svg ref={svgRef} width={W} height={H} role="img" aria-label="Box-and-whisker plot of log2 expression" className="foldchart">
      {niceTicks(lo, hi).map((t) => (
        <g key={t}><line x1={L} x2={W - 10} y1={y(t)} y2={y(t)} className="gridline" />
          <text x={L - 6} y={y(t) + 4} textAnchor="end" className="axis">{t}</text></g>
      ))}
      <line x1={L} x2={W - 10} y1={y(0)} y2={y(0)} className="zero" />
      <text transform={`translate(12 ${(T + H - B) / 2}) rotate(-90)`} textAnchor="middle" className="axis">log2 normalised expression</text>
      {targets.map((t, ti) => {
        const gx = L + ti * groupW + (groupW - bw * conds.length) / 2;
        return (
          <g key={t}>
            {conds.map((c, ci) => {
              const pts = values(t, c), st = boxStats(pts.map((p) => p.log2Nrq));
              if (!st) return null;
              const x = gx + ci * bw, cx = x + bw / 2, color = SERIES[ci % SERIES.length];
              if (st.n === 1) return <circle key={c} cx={cx} cy={y(st.median)} r={4} fill={color}><title>{`${pts[0].sample}: ${st.median.toFixed(2)}`}</title></circle>;
              return (
                <g key={c}>
                  <title>{`${t} · ${c} (n = ${st.n}): median ${st.median.toFixed(2)}, Q1 ${st.q1.toFixed(2)}, Q3 ${st.q3.toFixed(2)}`}</title>
                  <line x1={cx} x2={cx} y1={y(st.highWhisker)} y2={y(st.q3)} className="whisker" />
                  <line x1={cx} x2={cx} y1={y(st.q1)} y2={y(st.lowWhisker)} className="whisker" />
                  <line x1={cx - 6} x2={cx + 6} y1={y(st.highWhisker)} y2={y(st.highWhisker)} className="whisker" />
                  <line x1={cx - 6} x2={cx + 6} y1={y(st.lowWhisker)} y2={y(st.lowWhisker)} className="whisker" />
                  <rect x={x + 3} width={bw - 6} y={y(st.q3)} height={Math.max(1, y(st.q1) - y(st.q3))} fill={color} opacity={c === control ? 0.35 : 0.6} className="box" />
                  <line x1={x + 3} x2={x + bw - 3} y1={y(st.median)} y2={y(st.median)} className="median" />
                  {st.outliers.map((o, k) => <circle key={k} cx={cx} cy={y(o)} r={3} className="outlier" />)}
                </g>
              );
            })}
            <text x={L + ti * groupW + groupW / 2} y={H - B + 16} textAnchor="middle" className="label">{t}</text>
          </g>
        );
      })}
      <Legend conds={conds} control={control} x={L} y={H - 12} />
    </svg>
  );
}

// ------------------------------------------------------------------ volcano

export function VolcanoChart({ res, control, fcThreshold, pThreshold, scheme, svgRef, only }: {
  res: ExpressionResult; control: string; fcThreshold: number; pThreshold: number; scheme: Scheme;
  svgRef: React.RefObject<SVGSVGElement | null>; only: string; // "" = all conditions
}) {
  const pts = res.conditions.filter((c) => c.condition !== control && (!only || c.condition === only) && Number.isFinite(c.meanLog2) && Number.isFinite(c.pValue));
  const lfc = Math.log2(fcThreshold), lp = -Math.log10(pThreshold);
  const xs = pts.map((p) => p.meanLog2), ys = pts.map((p) => -Math.log10(Math.max(p.pValue, 1e-300)));
  const xm = Math.max(1, lfc * 1.3, ...xs.map(Math.abs)) * 1.1, ym = Math.max(lp * 1.3, 1, ...ys) * 1.1;
  const W = 520, H = 340, L = 50, B = 40, T = 10, R = 16;
  const x = (v: number) => L + ((v + xm) / (2 * xm)) * (W - L - R), y = (v: number) => T + ((ym - v) / ym) * (H - T - B);
  const down = scheme === "red-blue" ? "#2563eb" : "#2f9e44";
  return (
    <svg ref={svgRef} width={W} height={H} role="img" aria-label="Volcano plot" className="foldchart">
      {niceTicks(-xm, xm).map((t) => <g key={"x" + t}><line x1={x(t)} x2={x(t)} y1={T} y2={H - B} className="gridline" />
        <text x={x(t)} y={H - B + 14} textAnchor="middle" className="axis">{t}</text></g>)}
      {niceTicks(0, ym, 5).map((t) => <g key={"y" + t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="gridline" />
        <text x={L - 6} y={y(t) + 4} textAnchor="end" className="axis">{t}</text></g>)}
      <text x={(L + W - R) / 2} y={H - 6} textAnchor="middle" className="axis">log2 fold change vs {control}</text>
      <text transform={`translate(12 ${(T + H - B) / 2}) rotate(-90)`} textAnchor="middle" className="axis">−log10 p</text>
      <line x1={x(-lfc)} x2={x(-lfc)} y1={T} y2={H - B} className="threshold" />
      <line x1={x(lfc)} x2={x(lfc)} y1={T} y2={H - B} className="threshold" />
      <line x1={L} x2={W - R} y1={y(lp)} y2={y(lp)} className="threshold" />
      {pts.map((p, k) => {
        const sig = p.pValue < pThreshold && Math.abs(p.meanLog2) >= lfc;
        const col = !sig ? undefined : p.meanLog2 > 0 ? "#d92d20" : down;
        return (
          <g key={p.target + p.condition}>
            <circle cx={x(xs[k])} cy={y(ys[k])} r={5} fill={col} className={sig ? "vpt sig" : "vpt"}>
              <title>{`${p.target} · ${p.condition}: fold ${p.fold.toFixed(2)}, p ${p.pValue.toPrecision(2)}`}</title>
            </circle>
            {sig && <text x={x(xs[k]) + 7} y={y(ys[k]) + 4} className="label small-label">{p.target}{only ? "" : ` · ${p.condition}`}</text>}
          </g>
        );
      })}
    </svg>
  );
}

// ------------------------------------------------------------------ clustergram

export function Clustergram({ res, clusterBy, scheme, svgRef }: {
  res: ExpressionResult; clusterBy: "both" | "targets" | "samples" | "none"; scheme: Scheme; svgRef: React.RefObject<SVGSVGElement | null>;
}) {
  const targets = res.targets.filter((t) => res.samples.some((s) => s.target === t));
  const samples = [...new Set(res.samples.map((s) => s.sample))];
  const val = (s: string, t: string) => res.samples.find((x) => x.sample === s && x.target === t)?.log2Nrq ?? NaN;
  const m = samples.map((s) => targets.map((t) => val(s, t)));
  const rowsC = clusterBy === "both" || clusterBy === "samples" ? hclust(m) : { tree: null, order: samples.map((_, i) => i) };
  const colsC = clusterBy === "both" || clusterBy === "targets" ? hclust(targets.map((_, j) => m.map((r) => r[j]))) : { tree: null, order: targets.map((_, j) => j) };
  const vmax = Math.max(1, ...m.flat().filter(Number.isFinite).map(Math.abs));
  const cell = Math.max(14, Math.min(34, 520 / Math.max(targets.length, 1)));
  const rowH = Math.max(12, Math.min(26, 420 / Math.max(samples.length, 1)));
  const dendW = rowsC.tree ? 70 : 0, dendH = colsC.tree ? 60 : 0, labelW = 110, top = dendH + 8;
  const left = dendW + 4;
  const W = left + targets.length * cell + labelW + 10, H = top + samples.length * rowH + 80;
  const color = (v: number) => {
    if (!Number.isFinite(v)) return "#000";
    const t = Math.min(1, Math.abs(v) / vmax);
    const [r, g, b] = v >= 0 ? [255, 40, 40] : scheme === "red-blue" ? [50, 110, 255] : [40, 220, 70];
    return `rgb(${Math.round(r * t)},${Math.round(g * t)},${Math.round(b * t)})`; // black = no change, as in Maestro
  };
  return (
    <svg ref={svgRef} width={W} height={H} role="img" aria-label="Clustergram of log2 normalised expression" className="foldchart clustergram">
      {rowsC.tree && <Dendro tree={rowsC.tree} order={rowsC.order} orient="left" x0={0} y0={top} span={rowH} depth={dendW - 6} />}
      {colsC.tree && <Dendro tree={colsC.tree} order={colsC.order} orient="top" x0={left} y0={0} span={cell} depth={dendH - 4} />}
      {rowsC.order.map((si, r) => (
        <g key={samples[si]}>
          {colsC.order.map((tj, c) => {
            const v = m[si][tj], x = left + c * cell, y = top + r * rowH;
            return (
              <g key={tj}>
                <rect x={x} y={y} width={cell - 1} height={rowH - 1} fill={color(v)}>
                  <title>{`${samples[si]} · ${targets[tj]}: ${Number.isFinite(v) ? `log2 ${v.toFixed(2)} (fold ${(2 ** v).toFixed(2)})` : "no value"}`}</title>
                </rect>
                {!Number.isFinite(v) && <path d={`M${x + 3} ${y + 3} L${x + cell - 4} ${y + rowH - 4} M${x + cell - 4} ${y + 3} L${x + 3} ${y + rowH - 4}`} stroke="#fff" strokeWidth={1.2} />}
              </g>
            );
          })}
          <text x={left + targets.length * cell + 6} y={top + r * rowH + rowH / 2 + 4} className="label small-label">{samples[si]}</text>
        </g>
      ))}
      {colsC.order.map((tj, c) => (
        <text key={tj} transform={`translate(${left + c * cell + cell / 2 + 4} ${top + samples.length * rowH + 6}) rotate(60)`} className="label small-label">{targets[tj]}</text>
      ))}
      <g transform={`translate(${left} ${H - 14})`}>
        {[-1, -0.5, 0, 0.5, 1].map((f, k) => <rect key={k} x={k * 22} y={-10} width={22} height={10} fill={color(f * vmax)} />)}
        <text x={0} y={12} className="axis">{(-vmax).toFixed(1)}</text>
        <text x={110} y={12} textAnchor="end" className="axis">+{vmax.toFixed(1)} log2</text>
      </g>
    </svg>
  );
}

/** Dendrogram drawn with straight elbows; leaves at the cell centres in `order`. */
function Dendro({ tree, order, orient, x0, y0, span, depth }: {
  tree: Dendrogram; order: number[]; orient: "left" | "top"; x0: number; y0: number; span: number; depth: number;
}) {
  const maxH = "size" in tree ? tree.height || 1 : 1;
  const paths: string[] = [];
  // returns [position along the leaves, height]
  const walk = (t: Dendrogram): [number, number] => {
    if ("leaf" in t) return [order.indexOf(t.leaf) * span + span / 2, 0];
    const [a, ha] = walk(t.left), [b, hb] = walk(t.right), h = t.height;
    const d = (v: number) => depth * (1 - v / maxH); // distance from the root edge
    if (orient === "left") {
      paths.push(`M${x0 + d(ha)} ${y0 + a} H${x0 + d(h)} V${y0 + b} H${x0 + d(hb)}`);
    } else {
      paths.push(`M${x0 + a} ${y0 + d(ha)} V${y0 + d(h)} H${x0 + b} V${y0 + d(hb)}`);
    }
    return [(a + b) / 2, h];
  };
  walk(tree);
  return <path d={paths.join(" ")} className="dendro" />;
}

// ------------------------------------------------------------------ scatter (control sample vs experimental sample)

export function ScatterChart({ res, xSample, ySample, fcThreshold, scheme, svgRef }: {
  res: ExpressionResult; xSample: string; ySample: string; fcThreshold: number; scheme: Scheme;
  svgRef: React.RefObject<SVGSVGElement | null>;
}) {
  const val = (s: string, t: string) => res.samples.find((r) => r.sample === s && r.target === t)?.log2Nrq ?? NaN;
  const pts = res.targets.map((t) => ({ t, x: val(xSample, t), y: val(ySample, t) })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const lfc = Math.log2(fcThreshold);
  const all = pts.flatMap((p) => [p.x, p.y]);
  let lo = Math.min(-1, ...all), hi = Math.max(1, ...all);
  const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
  const W = 420, H = 400, L = 50, B = 40, T = 10, R = 14;
  const x = (v: number) => L + ((v - lo) / (hi - lo)) * (W - L - R), y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const down = scheme === "red-blue" ? "#2563eb" : "#2f9e44";
  return (
    <svg ref={svgRef} width={W} height={H} role="img" aria-label="Scatter plot of normalised expression, experimental vs control sample" className="foldchart">
      {niceTicks(lo, hi).map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={T} y2={H - B} className="gridline" /><text x={x(t)} y={H - B + 14} textAnchor="middle" className="axis">{t}</text>
          <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="gridline" /><text x={L - 6} y={y(t) + 4} textAnchor="end" className="axis">{t}</text>
        </g>
      ))}
      <text x={(L + W - R) / 2} y={H - 6} textAnchor="middle" className="axis">log2 expression, {xSample}</text>
      <text transform={`translate(12 ${(T + H - B) / 2}) rotate(-90)`} textAnchor="middle" className="axis">log2 expression, {ySample}</text>
      <line x1={x(lo)} y1={y(lo)} x2={x(hi)} y2={y(hi)} className="zero" />
      <line x1={x(lo)} y1={y(lo + lfc)} x2={x(hi - lfc)} y2={y(hi)} className="threshold" />
      <line x1={x(lo + lfc)} y1={y(lo)} x2={x(hi)} y2={y(hi - lfc)} className="threshold" />
      {pts.map((p) => {
        const d = p.y - p.x, col = d >= lfc ? "#d92d20" : d <= -lfc ? down : undefined;
        return (
          <g key={p.t}>
            <circle cx={x(p.x)} cy={y(p.y)} r={5} fill={col} className={col ? "vpt sig" : "vpt"}>
              <title>{`${p.t}: ${ySample} vs ${xSample} fold ${(2 ** d).toFixed(2)}`}</title>
            </circle>
            <text x={x(p.x) + 7} y={y(p.y) + 4} className="label small-label">{p.t}</text>
          </g>
        );
      })}
    </svg>
  );
}

// ------------------------------------------------------------------ plate heat map

const PLATE_ROWS = "ABCDEFGHIJKLMNOP";

export function PlateHeatMap({ res, layout, scheme, svgRef }: {
  res: ExpressionResult; layout: Record<string, { sample: string; target: string; type: string }>; scheme: Scheme;
  svgRef: React.RefObject<SVGSVGElement | null>;
}) {
  const value = new Map(res.samples.map((s) => [`${s.sample}\u0000${s.target}`, s.log2Nrq]));
  const vmax = Math.max(1, ...res.samples.map((s) => Math.abs(s.log2Nrq)).filter(Number.isFinite));
  const cell = 24, L = 22, T = 18, W = L + 24 * cell + 10, H = T + 16 * cell + 34;
  const color = (v: number) => {
    const t = Math.min(1, Math.abs(v) / vmax);
    const [r, g, b] = v >= 0 ? [255, 40, 40] : scheme === "red-blue" ? [50, 110, 255] : [40, 220, 70];
    return `rgb(${Math.round(r * t)},${Math.round(g * t)},${Math.round(b * t)})`;
  };
  return (
    <svg ref={svgRef} width={W} height={H} role="img" aria-label="Plate heat map of fold change by well" className="foldchart">
      {Array.from({ length: 24 }, (_, c) => <text key={c} x={L + c * cell + cell / 2} y={T - 5} textAnchor="middle" className="axis">{c + 1}</text>)}
      {PLATE_ROWS.split("").map((r, ri) => (
        <g key={r}>
          <text x={L - 6} y={T + ri * cell + cell / 2 + 4} textAnchor="end" className="axis">{r}</text>
          {Array.from({ length: 24 }, (_, c) => {
            const w = `${r}${c + 1}`, d = layout[w];
            const v = d ? value.get(`${d.sample}\u0000${d.target}`) : undefined;
            const x0 = L + c * cell, y0 = T + ri * cell;
            if (!d) return <rect key={w} x={x0} y={y0} width={cell - 2} height={cell - 2} rx={3} className="hm-empty" />;
            const ok = v !== undefined && Number.isFinite(v);
            return (
              <g key={w}>
                <rect x={x0} y={y0} width={cell - 2} height={cell - 2} rx={3} fill={ok ? color(v!) : "#000"} />
                {!ok && <path d={`M${x0 + 6} ${y0 + 6} L${x0 + cell - 8} ${y0 + cell - 8} M${x0 + cell - 8} ${y0 + 6} L${x0 + 6} ${y0 + cell - 8}`} stroke="#fff" strokeWidth={1.2} />}
                <title>{`${w} · ${d.sample || "–"} · ${d.target || "–"}: ${ok ? `fold ${(2 ** v!).toFixed(2)}` : "no value (reference gene, control type or missing data)"}`}</title>
              </g>
            );
          })}
        </g>
      ))}
      <g transform={`translate(${L} ${H - 12})`}>
        {[-1, -0.5, 0, 0.5, 1].map((fr, k) => <rect key={k} x={k * 22} y={-10} width={22} height={10} fill={color(fr * vmax)} />)}
        <text x={118} y={-1} className="axis">log2 fold, −{vmax.toFixed(1)} … +{vmax.toFixed(1)} · X = no value · grey = not named</text>
      </g>
    </svg>
  );
}
