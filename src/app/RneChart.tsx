// Relative normalized expression: one panel per gene, stacked vertically, bars per sample on a
// linear, zero-based scale with ±1 SEM. The same samples sit in the same place and colour in
// every panel. Data come from the Cq values (geneExpressionOf) or straight from a CFX Maestro
// gene expression export (its Expression and Expression SEM columns).

import { maestroExpressionFromCsv, type MaestroExpression } from "../core";
import { ChartFrame, niceTicks } from "./ExprCharts";
import { SERIES } from "./colors";

export interface RneData {
  targets: string[];   // one panel each, in this order
  samples: string[];   // the same order in every panel
  bars: { target: string; sample: string; value: number; sem: number }[]; // sem NaN = no error bar
}

/** A Maestro export opened in the Gene expression tab (kept by the app, never saved). */
export interface MaestroFile {
  name: string;
  data: MaestroExpression;
  show: boolean;       // plot it instead of the values from Cq
}

export function maestroRne(m: MaestroExpression): RneData {
  return {
    targets: m.targets,
    samples: m.samples,
    bars: m.rows.filter((r) => Number.isFinite(r.expression)).map((r) => ({ target: r.target, sample: r.sample, value: r.expression, sem: r.sem })),
  };
}

const PLOT_H = 200, TITLE_H = 24, GAP = 18, L = 64, R = 16;

export function RneChart({ data, svgRef }: { data: RneData; svgRef: React.RefObject<SVGSVGElement | null> }) {
  const { samples } = data;
  const targets = data.targets.filter((t) => data.bars.some((b) => b.target === t));
  const slot = Math.max(26, Math.min(110, 640 / Math.max(1, samples.length)));
  const W = Math.max(420, L + R + samples.length * slot);
  const longest = Math.max(1, ...samples.map((s) => s.length));
  const rotate = longest * 6.5 > slot - 4;
  const labelH = rotate ? Math.min(120, 14 + longest * 5) : 22;
  const panelH = TITLE_H + PLOT_H + labelH + GAP;
  const H = Math.max(1, targets.length) * panelH;
  const color = (i: number) => SERIES[i % SERIES.length];
  const barW = Math.min(36, slot * 0.7);
  return (
    <svg ref={svgRef} width={W} height={H} role="img" aria-label="Relative normalized expression by gene and sample" className="foldchart">
      {targets.map((t, ti) => {
        const top = ti * panelH + TITLE_H, base = top + PLOT_H;
        const bars = data.bars.filter((b) => b.target === t);
        const hi0 = Math.max(0, ...bars.map((b) => b.value + (Number.isFinite(b.sem) ? b.sem : 0)));
        const ticks = niceTicks(0, hi0 > 0 ? hi0 * 1.05 : 1, 5);
        const hi = Math.max(ticks[ticks.length - 1] ?? 1, hi0 * 1.05) || 1;
        const y = (v: number) => base - (v / hi) * PLOT_H;
        const x = (i: number) => L + (i + 0.5) * slot;
        return (
          <g key={t}>
            <text x={L} y={top - 8} className="label" fontWeight="600">{t}</text>
            {ticks.map((v) => (
              <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="gridline" />
                <text x={L - 6} y={y(v) + 4} textAnchor="end" className="axis">{v}</text></g>
            ))}
            <line x1={L} x2={L} y1={top} y2={base} className="zero" />
            <line x1={L} x2={W - R} y1={base} y2={base} className="zero" />
            <text transform={`translate(14 ${top + PLOT_H / 2}) rotate(-90)`} textAnchor="middle" className="axis">Relative Normalized Expression</text>
            {samples.map((s, si) => {
              const b = bars.find((r) => r.sample === s);
              const cx = x(si);
              return (
                <g key={s}>
                  {b ? (
                    <>
                      <rect x={cx - barW / 2} y={y(b.value)} width={barW} height={Math.max(0, base - y(b.value))} fill={color(si)} fillOpacity={0.85}>
                        <title>{`${t} · ${s}: ${fmt(b.value)}${Number.isFinite(b.sem) ? ` ± ${fmt(b.sem)} SEM` : " (no SEM)"}`}</title>
                      </rect>
                      {Number.isFinite(b.sem) && b.sem > 0 && (
                        <g className="err">
                          <line x1={cx} x2={cx} y1={y(Math.max(0, b.value - b.sem))} y2={y(b.value + b.sem)} />
                          <line x1={cx - 5} x2={cx + 5} y1={y(b.value + b.sem)} y2={y(b.value + b.sem)} />
                          <line x1={cx - 5} x2={cx + 5} y1={y(Math.max(0, b.value - b.sem))} y2={y(Math.max(0, b.value - b.sem))} />
                        </g>
                      )}
                    </>
                  ) : <text x={cx} y={base - 4} textAnchor="middle" className="axis">–</text>}
                  {rotate
                    ? <text transform={`translate(${cx + 3} ${base + 10}) rotate(-45)`} textAnchor="end" className="axis">{s}</text>
                    : <text x={cx} y={base + 15} textAnchor="middle" className="axis">{s}</text>}
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

function fmt(v: number): string {
  return Math.abs(v) >= 100 ? v.toFixed(1) : v.toPrecision(3);
}

/**
 * The chart with its source: values from Cq (`raw`, null when the data give none) or a Maestro
 * export the user opens here.
 */
export function RneView({ name, raw, rawNote, maestro, setMaestro }: {
  name: string; raw: RneData | null; rawNote: string;
  maestro: MaestroFile | null; setMaestro: (m: MaestroFile | null) => void;
}) {
  const useMaestro = !!maestro && (maestro.show || !raw);
  const data = useMaestro ? maestroRne(maestro!.data) : raw;
  const baseName = useMaestro ? maestro!.name.replace(/\.[^.]*$/, "") : name;
  const exportExcel = async () => {
    if (!data) return;
    try {
      const { default: writeExcel } = await import("write-excel-file/browser");
      const rows = data.bars.map(b => [b.target, b.sample, b.value, Number.isFinite(b.sem) ? b.sem : null]);
      await writeExcel([["Gene", "Sample", "Expression", "Expression SEM"], ...rows], {
        sheet: "Gene expression", columns: [22, 24, 20, 20].map(width => ({ width })),
      }).toFile(`${baseName}_relative_normalized_expression.xlsx`);
    } catch (e) {
      alert(`Could not export gene expression: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const open = async (f: File) => {
    try {
      setMaestro({ name: f.name, data: maestroExpressionFromCsv(await f.text()), show: true });
    } catch (e) {
      alert(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return (
    <>
      <ChartFrame name={`${useMaestro ? maestro!.name.replace(/\.[^.]*$/, "") : name}_relative_normalized_expression`} controls={<>
        <label>Values from <select value={useMaestro ? "maestro" : "cq"} onChange={(e) => maestro && setMaestro({ ...maestro, show: e.target.value === "maestro" })}>
          <option value="cq" disabled={!raw}>Cq values (this data)</option>
          {maestro && <option value="maestro">Maestro export: {maestro.name}</option>}
        </select></label>
        <label className="button small" title="CFX Maestro's gene expression results exported as CSV or text (Target, Sample, Expression, Expression SEM)">
          Open Maestro export…
          <input type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) open(f); e.target.value = ""; }} />
        </label>
        {data && data.bars.length > 0 && <button onClick={exportExcel}>Export Excel (.xlsx)</button>}
        {maestro && <button className="linklike" onClick={() => setMaestro(null)}>close export</button>}
      </>}>
        {(ref) => data && data.bars.length
          ? <RneChart data={data} svgRef={ref} />
          : <p className="hint">{raw || maestro ? "No values to plot." : "Name the wells (Plate layout) or open a Maestro gene expression export."}</p>}
      </ChartFrame>
      {useMaestro && maestro!.data.warnings.length > 0 && <ul className="hint">{maestro!.data.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <p className="hint">{useMaestro
        ? "Expression and Expression SEM as exported by CFX Maestro, not recalculated. Error bars: ±1 SEM; none where the export has no SEM."
        : rawNote}</p>
    </>
  );
}
