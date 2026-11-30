import { useMemo, useState } from "react";
import { WELLS, conditionOf, geneExpression, type Analysis, type ExpressionResult, type Layout } from "../core";
import { version } from "../../package.json";
import { SERIES } from "./colors";
import { downloadText } from "./storage";

const REF_GUESS = /^(gapdh|actb|b2m|hprt1?|rplp0|rpl\d+|18s|tbp|ppia|ywhaz|ubc|sdha|hmbs|gusb|pgk1|tubb|eef1a1)$/i;
const CTRL_GUESS = /ctrl|control|untreated|vehicle|mock|wt|baseline|dmso/i;

type EffMode = "assume" | "measured" | "custom";

interface Props {
  runName: string;
  an: Analysis;
  layout: Layout;
  exclude: Set<string>;  // wells excluded in the QC tab
}

export function Expression({ runName, an, layout, exclude }: Props) {
  const usable = Object.entries(layout).filter(([, d]) => d.target && d.sample && ["", "Unknown"].includes(d.type));
  const targets = [...new Set(usable.map(([, d]) => d.target))].sort(natural);
  const conditions = [...new Set(usable.map(([, d]) => conditionOf(d)))].sort(natural);

  const [refs, setRefs] = useState<string[]>(() => targets.filter((t) => REF_GUESS.test(t)));
  const [control, setControl] = useState(() => conditions.find((c) => CTRL_GUESS.test(c)) ?? conditions[0] ?? "");
  const [mode, setMode] = useState<EffMode>("assume");
  const [custom, setCustom] = useState<Record<string, string>>({});

  const measured = useMemo(() => {
    const out: Record<string, number> = {};
    for (const t of targets) {
      const v = WELLS.map((w, i) => (layout[w]?.target === t ? an.efficiency[i] : NaN)).filter((x) => !Number.isNaN(x));
      if (v.length) out[t] = v.reduce((a, b) => a + b, 0) / v.length;
    }
    return out;
  }, [targets.join("|"), layout, an]);

  const efficiencies = useMemo(() => {
    if (mode === "assume") return {};
    if (mode === "measured") return measured;
    return Object.fromEntries(Object.entries(custom).map(([t, v]) => [t, Number(v)]).filter(([, v]) => (v as number) > 1 && (v as number) <= 2.2));
  }, [mode, measured, custom]);

  const res: ExpressionResult | null = useMemo(() => {
    if (!targets.length) return null;
    return geneExpression(an.cq, layout, { references: refs, controlCondition: control, efficiencies, excludeWells: exclude });
  }, [an, layout, refs, control, efficiencies, exclude]);

  if (!targets.length) {
    return (
      <div className="card empty-card">
        <p><strong>Name the wells first.</strong> Gene expression needs each well's sample and target (and, for statistics,
          the condition each sample belongs to). Use the <em>Plate layout</em> tab.</p>
      </div>
    );
  }

  // "+ 0" turns -0 into 0, so a rounded −0.001 shows as 0.00, not −0.00
  const fmt = (v: number, d = 2) => (Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d + 0).toFixed(d) : "–");
  const fmtP = (p: number) => (Number.isNaN(p) ? "–" : p < 0.001 ? "<0.001" : p.toFixed(3));
  const effLabel = (t: string) => (efficiencies[t] ?? 2).toFixed(2);

  return (
    <div className="expr">
      <div className="card controls">
        <div>
          <h2>Reference genes</h2>
          <div className="checks-row">
            {targets.map((t) => (
              <label key={t} className="pill">
                <input type="checkbox" checked={refs.includes(t)}
                  onChange={(e) => setRefs(e.target.checked ? [...refs, t] : refs.filter((r) => r !== t))} /> {t}
              </label>
            ))}
          </div>
        </div>
        <div>
          <h2>Control condition</h2>
          <select value={control} onChange={(e) => setControl(e.target.value)}>
            {conditions.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <div>
          <h2>Efficiency</h2>
          <select value={mode} onChange={(e) => setMode(e.target.value as EffMode)}>
            <option value="assume">Assume 100 % (2^−ΔΔCq)</option>
            <option value="measured">Measured from curves (mean per target)</option>
            <option value="custom">Enter per target (e.g. from a standard curve)</option>
          </select>
          {mode === "measured" && <p className="hint">Curve-based efficiency reads ~0.05–0.1 low and scatters; prefer a dilution series.</p>}
          {mode === "custom" && (
            <div className="effs">
              {targets.map((t) => (
                <label key={t}>{t}
                  <input type="number" step="0.01" min="1.5" max="2.2" placeholder="2.00" value={custom[t] ?? ""}
                    onChange={(e) => setCustom({ ...custom, [t]: e.target.value })} /></label>
              ))}
            </div>
          )}
        </div>
        <div className="export">
          <button disabled={!res?.samples.length} onClick={() => res && downloadText(`${runName}_expression.csv`, toCsv(runName, res, refs, control, mode, effLabel))}>
            Export CSV
          </button>
        </div>
      </div>

      {res && res.warnings.length > 0 && (
        <details className="warning" open={res.warnings.length < 4}>
          <summary>{res.warnings.length} note{res.warnings.length > 1 ? "s" : ""} about the data</summary>
          <ul>{res.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </details>
      )}

      {res && res.conditions.length > 0 && (
        <>
          <div className="card">
            <div className="card-head">
              <h2>Fold change vs {control} (normalised to {refs.join(", ")})</h2>
              <span className="muted">bars: mean of biological replicates · whiskers: SD · dots: samples</span>
            </div>
            <FoldChart res={res} control={control} />
          </div>

          <div className="card">
            <h2>By condition</h2>
            <table>
              <thead><tr><th>Target</th><th>Condition</th><th>n</th><th>Fold change</th><th>log2 FC (mean ± SD)</th><th>p (Welch, vs {control})</th><th>Efficiency used</th></tr></thead>
              <tbody>
                {res.conditions.map((c) => (
                  <tr key={c.target + c.condition}>
                    <td>{c.target}</td><td>{c.condition}</td><td>{c.n}</td><td><b>{fmt(c.fold)}</b></td>
                    <td>{fmt(c.meanLog2)} ± {fmt(c.sdLog2)}</td><td>{fmtP(c.pValue)}</td><td>{effLabel(c.target)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">n counts samples (biological replicates), not wells. p-values are not corrected for multiple testing
              and need n ≥ 2 in both groups.</p>
          </div>
        </>
      )}

      {res && (
        <div className="grid2">
          <div className="card">
            <h2>By sample</h2>
            <table>
              <thead><tr><th>Sample</th><th>Condition</th><th>Target</th><th>Fold</th><th>log2 ± SE</th><th></th></tr></thead>
              <tbody>
                {res.samples.map((s) => (
                  <tr key={s.sample + s.target}>
                    <td>{s.sample}</td><td>{s.condition}</td><td>{s.target}</td><td>{fmt(s.fold)}</td>
                    <td>{fmt(s.log2Nrq)} ± {fmt(s.seLog2)}</td><td className="muted">{s.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card">
            <h2>Technical replicates</h2>
            <table>
              <thead><tr><th>Sample</th><th>Target</th><th>Mean Cq</th><th>SD</th><th>Wells</th></tr></thead>
              <tbody>
                {res.replicates.map((r) => (
                  <tr key={r.sample + r.target} className={r.sd > 0.5 ? "hi" : ""}>
                    <td>{r.sample}</td><td>{r.target}{refs.includes(r.target) ? " (ref)" : ""}</td><td>{fmt(r.meanCq)}</td>
                    <td>{fmt(r.sd)}</td><td title={r.wells.join(" ")}>{r.n}{r.nNoCq ? ` (+${r.nNoCq} no Cq)` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">Rows with SD above 0.5 cycles are highlighted.</p>
          </div>
        </div>
      )}
    </div>
  );
}

function FoldChart({ res, control }: { res: ExpressionResult; control: string }) {
  const conds = [...new Set(res.conditions.map((c) => c.condition))];
  const targets = res.targets.filter((t) => res.conditions.some((c) => c.target === t));
  const vals = res.conditions.flatMap((c) => [c.meanLog2 + (c.sdLog2 || 0), c.meanLog2 - (c.sdLog2 || 0)])
    .concat(res.samples.map((s) => s.log2Nrq)).filter(Number.isFinite);
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const pad = (hi - lo || 1) * 0.1; lo -= pad; hi += pad;
  const W = Math.max(360, targets.length * (conds.length * 34 + 40) + 70), H = 260, L = 50, B = 46, T = 10;
  const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const groupW = (W - L - 10) / targets.length, barW = Math.min(30, (groupW - 20) / conds.length);
  const ticks = niceTicks(lo, hi);

  return (
    <div className="chart-scroll">
      <svg width={W} height={H} role="img" aria-label="log2 fold change by target and condition" className="foldchart">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - 10} y1={y(t)} y2={y(t)} className="gridline" />
            <text x={L - 6} y={y(t) + 4} textAnchor="end" className="axis">{t}</text>
          </g>
        ))}
        <line x1={L} x2={W - 10} y1={y(0)} y2={y(0)} className="zero" />
        <text transform={`translate(12 ${(T + H - B) / 2}) rotate(-90)`} textAnchor="middle" className="axis">log2 fold change</text>
        {targets.map((t, ti) => {
          const gx = L + ti * groupW + (groupW - barW * conds.length) / 2;
          return (
            <g key={t}>
              {conds.map((c, ci) => {
                const row = res.conditions.find((r) => r.target === t && r.condition === c);
                if (!row) return null;
                const x = gx + ci * barW, color = SERIES[ci % SERIES.length];
                const pts = res.samples.filter((s) => s.target === t && s.condition === c && Number.isFinite(s.log2Nrq));
                return (
                  <g key={c}>
                    <title>{`${t} · ${c}: fold ${row.fold.toFixed(2)} (n = ${row.n})`}</title>
                    <rect x={x + 3} width={barW - 6} y={Math.min(y(0), y(row.meanLog2))} height={Math.abs(y(row.meanLog2) - y(0))}
                      fill={color} opacity={c === control ? 0.35 : 0.75} />
                    {Number.isFinite(row.sdLog2) && (
                      <g className="err">
                        <line x1={x + barW / 2} x2={x + barW / 2} y1={y(row.meanLog2 - row.sdLog2)} y2={y(row.meanLog2 + row.sdLog2)} />
                        <line x1={x + barW / 2 - 5} x2={x + barW / 2 + 5} y1={y(row.meanLog2 + row.sdLog2)} y2={y(row.meanLog2 + row.sdLog2)} />
                        <line x1={x + barW / 2 - 5} x2={x + barW / 2 + 5} y1={y(row.meanLog2 - row.sdLog2)} y2={y(row.meanLog2 - row.sdLog2)} />
                      </g>
                    )}
                    {pts.map((p, k) => (
                      <circle key={p.sample} cx={x + barW / 2 + (k - (pts.length - 1) / 2) * 3} cy={y(p.log2Nrq)} r={2.6} className="dot" />
                    ))}
                  </g>
                );
              })}
              <text x={L + ti * groupW + groupW / 2} y={H - B + 16} textAnchor="middle" className="label">{t}</text>
            </g>
          );
        })}
        {conds.map((c, ci) => (
          <g key={c} transform={`translate(${L + ci * 120} ${H - 12})`}>
            <rect width={10} height={10} y={-9} fill={SERIES[ci % SERIES.length]} opacity={c === control ? 0.35 : 0.75} />
            <text x={14} className="axis">{c}{c === control ? " (control)" : ""}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function niceTicks(lo: number, hi: number): number[] {
  const raw = (hi - lo) / 6, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(Number(t.toPrecision(6)));
  return out;
}

function toCsv(run: string, res: ExpressionResult, refs: string[], control: string, mode: string, eff: (t: string) => string): string {
  const esc = (s: string | number) => { const v = String(s); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const n = (v: number, d = 4) => (Number.isFinite(v) ? v.toFixed(d) : "");
  const lines = [
    `# qpcr-lab,${version}`, `# run,${esc(run)}`, `# references,${esc(refs.join("; "))}`, `# control,${esc(control)}`,
    `# efficiency,${mode}`, "",
    "level,target,condition,sample,n,fold_change,log2_fc,sd_or_se_log2,p_welch,efficiency,note",
    ...res.conditions.map((c) => ["condition", c.target, c.condition, "", c.n, n(c.fold), n(c.meanLog2), n(c.sdLog2), n(c.pValue, 6), eff(c.target), ""].map(esc).join(",")),
    ...res.samples.map((s) => ["sample", s.target, s.condition, s.sample, "", n(s.fold), n(s.log2Nrq), n(s.seLog2), "", eff(s.target), s.note].map(esc).join(",")),
    ...res.replicates.map((r) => ["replicates", r.target, r.condition, r.sample, r.n, "", "", n(r.sd), "", "", `mean Cq ${n(r.meanCq, 3)}; wells ${r.wells.join(" ")}`].map(esc).join(",")),
  ];
  return lines.join("\n") + "\n";
}

function natural(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}
