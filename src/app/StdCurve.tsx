import type { StandardCurve } from "../core";
import { ChartFrame } from "./ExprCharts";
import { SERIES } from "./colors";

/** Standard curves of one run: Cq against log10 quantity with the fitted line, plus Maestro's table. */
export function StandardCurveCard({ curves, runName, onHoverWell }: {
  curves: StandardCurve[]; runName: string; onHoverWell?: (well: string | null) => void;
}) {
  const fitted = curves.filter((c) => Number.isFinite(c.slope));
  const pts = curves.flatMap((c) => c.points);
  const fmt = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : "–");
  return (
    <div className="card wide">
      <div className="card-head"><h2>Standard curve</h2>
        <span className="muted small">Cq of Standard wells against log10 starting quantity, least-squares fit per target</span></div>
      <div className="std-grid">
        {pts.length > 0 && (
          <ChartFrame name={`${runName}_standard_curve`}>
            {(ref) => <StdPlot curves={curves} svgRef={ref} onHoverWell={onHoverWell} />}
          </ChartFrame>
        )}
        <div>
          <table>
            <thead><tr><th>Target</th><th>Efficiency %</th><th>E</th><th>Slope</th><th>Y-intercept</th><th>R²</th><th>Points</th></tr></thead>
            <tbody>
              {curves.map((c, k) => (
                <tr key={c.target}>
                  <td><span className="sw inline" style={{ background: SERIES[k % SERIES.length] }} /> {c.target}</td>
                  <td><b>{fmt(c.efficiencyPct, 1)}</b></td><td>{fmt(c.efficiency)}</td><td>{fmt(c.slope)}</td>
                  <td>{fmt(c.intercept, 2)}</td><td>{fmt(c.r2, 4)}</td>
                  <td>{c.points.length} on {c.levels} levels{c.missing.length ? <span className="muted"> ({c.missing.length} no Cq)</span> : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {fitted.length < curves.length && <p className="hint">A curve needs at least 3 wells with a Cq on 2 or more quantities.</p>}
          <p className="hint">E = 10^(−1/slope); 100 % (E = 2) gives a slope of −3.32. Quantities of other wells of the same target
            are read off the curve (selected-wells table and CSV export).</p>
        </div>
      </div>
    </div>
  );
}

function StdPlot({ curves, svgRef, onHoverWell }: {
  curves: StandardCurve[]; svgRef: React.RefObject<SVGSVGElement | null>; onHoverWell?: (well: string | null) => void;
}) {
  const pts = curves.flatMap((c) => c.points);
  const lx = pts.map((p) => Math.log10(p.quantity)), cy = pts.map((p) => p.cq);
  const x0 = Math.floor(Math.min(...lx) - 0.3), x1 = Math.ceil(Math.max(...lx) + 0.3);
  const y0 = Math.floor(Math.min(...cy) - 1), y1 = Math.ceil(Math.max(...cy) + 1);
  const W = 440, H = 280, L = 46, B = 38, T = 10, R = 12;
  const x = (v: number) => L + ((v - x0) / (x1 - x0)) * (W - L - R), y = (v: number) => T + ((y1 - v) / (y1 - y0)) * (H - T - B);
  const yt: number[] = []; for (let v = Math.ceil(y0); v <= y1; v += Math.max(1, Math.round((y1 - y0) / 6))) yt.push(v);
  const xt: number[] = []; for (let v = x0; v <= x1; v++) xt.push(v);
  return (
    <svg ref={svgRef} width={W} height={H} role="img" aria-label="Standard curve" className="foldchart">
      {xt.map((t) => <g key={"x" + t}><line x1={x(t)} x2={x(t)} y1={T} y2={H - B} className="gridline" />
        <text x={x(t)} y={H - B + 14} textAnchor="middle" className="axis">{t}</text></g>)}
      {yt.map((t) => <g key={"y" + t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="gridline" />
        <text x={L - 6} y={y(t) + 4} textAnchor="end" className="axis">{t}</text></g>)}
      <text x={(L + W - R) / 2} y={H - 6} textAnchor="middle" className="axis">log10 starting quantity</text>
      <text transform={`translate(12 ${(T + H - B) / 2}) rotate(-90)`} textAnchor="middle" className="axis">Cq</text>
      {curves.map((c, k) => {
        const col = SERIES[k % SERIES.length];
        const q = c.points.map((p) => Math.log10(p.quantity));
        return (
          <g key={c.target}>
            {Number.isFinite(c.slope) && (() => {
              const a = Math.min(...q) - 0.2, b = Math.max(...q) + 0.2;
              return <line x1={x(a)} x2={x(b)} y1={y(c.slope * a + c.intercept)} y2={y(c.slope * b + c.intercept)} stroke={col} strokeWidth={1.5} />;
            })()}
            {c.points.map((p) => (
              <circle key={p.well} cx={x(Math.log10(p.quantity))} cy={y(p.cq)} r={4} fill={col} fillOpacity={0.8}
                onMouseEnter={() => onHoverWell?.(p.well)} onMouseLeave={() => onHoverWell?.(null)}>
                <title>{`${p.well} · ${c.target}: quantity ${p.quantity}, Cq ${p.cq.toFixed(2)}`}</title>
              </circle>
            ))}
          </g>
        );
      })}
    </svg>
  );
}
