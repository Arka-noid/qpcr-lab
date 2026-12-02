import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_QC, QC_RULE_LABELS, WELLS, type Analysis, type Layout, type QcFlag, type QcReport, type QcSettings } from "../core";
import { TargetQc } from "./TargetQc";
import { PlateMap } from "./PlateMap";

interface Props {
  cycles: number[];
  onThreshold: (target: string, value: number | null) => void;
  an: Analysis;
  layout: Layout;
  report: QcReport;
  exclude: Set<string>;
  setExclude: (s: Set<string>) => void;
  qc: QcSettings;
  setQc: (s: QcSettings) => void;
}

const FAIL = "#d92d20", WARN = "#f79009", OK = "#32a46a";

export function QcView({ cycles, onThreshold, an, layout, report, exclude, setExclude, qc, setQc }: Props) {
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [hover, setHover] = useState<number | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const genes = useMemo(() => [...new Set(Object.values(layout).map(d => d.target).filter(Boolean))].sort(), [layout]);
  const [picked, setPicked] = useState<string | null>(null);
  const target = picked === null ? genes[0] ?? "" : genes.includes(picked) ? picked : "";
  const visible = (w: string) => !target || layout[w]?.target === target;
  const flags = target ? report.flags.filter(f => f.target === target) : report.flags;
  const failures = flags.filter(f => f.severity === "fail").length;
  const warnings = flags.length - failures;
  const replicates = target ? report.replicates.filter(g => g.target === target) : report.replicates;
  const targets = target ? report.targets.filter(t => t.target === target) : report.targets;
  const excluded = [...exclude].filter(visible);
  const named = Object.keys(layout).length > 0;
  const fmt = (v: number, d = 2) => (Number.isNaN(v) ? "–" : v.toFixed(d));

  const status = (w: string): "fail" | "warn" | "ok" | null => {
    const f = report.byWell.get(w);
    if (f?.some((x) => x.severity === "fail")) return "fail";
    if (f?.length) return "warn";
    const i = WELLS.indexOf(w);
    if (named ? !!layout[w] && layout[w].type !== "Empty" : !Number.isNaN(an.cq[i])) return "ok";
    return null;
  };

  const toggle = (wells: string[], on: boolean) => {
    const s = new Set(exclude);
    wells.forEach((w) => (on ? s.add(w) : s.delete(w)));
    setExclude(s);
  };
  const selWells = [...sel].sort((a, b) => a - b).map((i) => WELLS[i]);
  const pending = report.suggestedExclusions.filter((w) => visible(w) && !exclude.has(w));
  const hoverWell = hover !== null && visible(WELLS[hover]) ? WELLS[hover] : null;

  const wellChip = (w: string, outlier = false) => (
    <button key={w} className={"wchip" + (exclude.has(w) ? " out" : "") + (outlier ? " outlier" : "")}
      title={exclude.has(w) ? `${w} is excluded; click to include` : `Click to exclude ${w}`}
      onClick={() => toggle([w], !exclude.has(w))}
      onMouseEnter={() => setHover(WELLS.indexOf(w))} onMouseLeave={() => setHover(null)}>
      {w}{!exclude.has(w) && !Number.isNaN(an.cq[WELLS.indexOf(w)]) && <span className="cq">{fmt(an.cq[WELLS.indexOf(w)])}</span>}
    </button>
  );

  return (
    <section className="qc">
      <div className="stats">
        {genes.length > 0 && <label>Gene <select aria-label="Gene" value={target} onChange={e => {
          setPicked(e.target.value); setSel(new Set()); setHover(null);
        }}>
          <option value="">All genes</option>{genes.map(g => <option key={g}>{g}</option>)}
        </select></label>}
        <span className={"qc-count" + (failures ? " fail" : "")}><b>{failures}</b> fail</span>
        <span className={"qc-count" + (warnings ? " warn" : "")}><b>{warnings}</b> warning{warnings === 1 ? "" : "s"}</span>
        <span><b>{excluded.length}</b> well{excluded.length === 1 ? "" : "s"} excluded</span>
        {!named && <span className="muted small">No plate layout: only checks that need no names run (late Cq, efficiency by melt peak).</span>}
        <span className="stats-actions">
          <button onClick={() => toggle(pending, true)} disabled={!pending.length}
            title="Exclude the one well that disagrees with its replicates in each flagged group of three or more">
            Exclude suggested outliers ({pending.length})
          </button>
          <button onClick={() => toggle(excluded, false)} disabled={!excluded.length}>Include all{target ? " for gene" : ""}</button>
          <button onClick={() => setRulesOpen(true)}>⚙ QC rules…</button>
        </span>
      </div>

      <div className="grid">
        {genes.length > 0 && <TargetQc key={target} target={target} cycles={cycles} onThreshold={onThreshold} an={an} layout={layout} replicates={replicates}
          exclude={exclude} maxSd={qc.maxReplicateSd}>
          <label>Replicate SD limit (cycles) <RuleNum label="Replicate SD limit" value={qc.maxReplicateSd} step={0.05}
            onCommit={value => setQc({ ...qc, maxReplicateSd: value })} /></label>
        </TargetQc>}
        <div className="card wide">
          <div className="card-head">
            <h2>Plate</h2>
            <span className="muted small qc-hover">
              {hoverWell
                ? [hoverWell, [layout[hoverWell]?.sample, layout[hoverWell]?.target].filter(Boolean).join(" · "),
                    exclude.has(hoverWell) ? "excluded" : "",
                    ...(report.byWell.get(hoverWell) ?? []).map((f) => QC_RULE_LABELS[f.rule])].filter(Boolean).join(" · ") || hoverWell
                : <>
                    <span className="key" style={{ background: FAIL }} /> fail <span className="key" style={{ background: WARN }} /> warning{" "}
                    <span className="key" style={{ background: OK }} /> passed <span className="key excl-key" /> excluded · drag to select wells
                  </>}
            </span>
            <span className="card-controls">
              <button onClick={() => toggle(selWells, true)} disabled={!sel.size}>Exclude selected</button>
              <button onClick={() => toggle(selWells, false)} disabled={!sel.size}>Include selected</button>
            </span>
          </div>
          <PlateMap selected={sel} onHover={setHover} hovered={hover}
            onSelect={wells => setSel(new Set([...wells].filter(i => visible(WELLS[i]))))}
            cell={(i) => {
              const w = WELLS[i];
              if (!visible(w)) return { label: "" };
              if (exclude.has(w)) return { label: "✕", className: "excl", title: `${w}: excluded` };
              const st = status(w);
              if (!st) return { label: "" };
              const flags = report.byWell.get(w) ?? [];
              return {
                label: Number.isNaN(an.cq[i]) ? "–" : an.cq[i].toFixed(1),
                background: st === "fail" ? FAIL : st === "warn" ? WARN : OK, className: "dark",
                title: [w, ...flags.map((f) => f.message)].join("\n"),
              };
            }} />
        </div>

        <div className="card wide">
          <div className="card-head"><h2>Flags ({flags.length})</h2></div>
          {flags.length === 0 ? <p className="muted">All checks passed.</p> : (
            <table className="qc-flags">
              <thead><tr><th></th><th>Check</th><th>Details</th><th>Wells</th></tr></thead>
              <tbody>
                {[...flags].sort(bySeverity).map((f, k) => (
                  <tr key={k} className={f.severity}>
                    <td><span className={"sev " + f.severity}>{f.severity === "fail" ? "Fail" : "Warn"}</span></td>
                    <td>{QC_RULE_LABELS[f.rule]}</td>
                    <td>{f.message}</td>
                    <td className="wells">{f.wells.length > 6
                      ? <>{f.wells.slice(0, 6).map((w) => wellChip(w))}<span className="muted"> +{f.wells.length - 6}</span></>
                      : f.wells.map((w) => wellChip(w, f.rule === "outlier"))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {replicates.length > 0 && (
          <div className="card wide">
            <div className="card-head">
              <h2>Replicate groups ({replicates.length})</h2>
              <span className="muted small">Click a well to exclude or include it. Statistics leave excluded wells out.</span>
            </div>
            <table>
              <thead><tr><th>Sample</th><th>Target</th><th>Type</th><th>Wells</th><th>n</th><th>Mean Cq</th><th>SD</th><th>SEM</th><th>Range</th></tr></thead>
              <tbody>
                {replicates.map((g) => (
                  <tr key={g.sample + "\u0000" + g.target + "\u0000" + g.type} className={g.sdCq > qc.maxReplicateSd ? "hi" : ""}>
                    <td>{g.sample}</td><td>{g.target}</td><td>{g.type || "–"}</td>
                    <td className="wells">{[...g.wells, ...g.excluded].sort(byWell).map((w) => wellChip(w, w === g.outlier))}</td>
                    <td>{g.n}{g.nNoCq ? <span className="muted"> (+{g.nNoCq} no Cq)</span> : ""}</td>
                    <td>{fmt(g.meanCq)}</td><td>{fmt(g.sdCq, 3)}</td><td>{fmt(g.semCq, 3)}</td><td>{fmt(g.rangeCq)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="card wide">
          <div className="card-head"><h2>{named ? "Targets" : "Melt-peak groups"}</h2></div>
          <table>
            <thead><tr><th>{named ? "Target" : "Group"}</th><th>Wells</th><th>Amplified</th><th>Mean efficiency</th><th>Median Tm (°C)</th><th>Lowest NTC/NRT Cq</th></tr></thead>
            <tbody>
              {targets.map((t) => (
                <tr key={t.target} className={!Number.isNaN(t.meanEfficiency) && (t.meanEfficiency < qc.effMin || t.meanEfficiency > qc.effMax) ? "hi" : ""}>
                  <td>{t.target}</td><td>{t.nWells}</td><td>{t.nAmplified}</td><td>{fmt(t.meanEfficiency)}</td>
                  <td>{fmt(t.medianTm, 1)}</td><td>{fmt(t.lowestNegativeCq)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">Efficiency is the mean of per-well estimates (2.0 = 100 %), which read about 0.05–0.1 low.</p>
        </div>
      </div>

      <QcRulesDialog open={rulesOpen} onClose={() => setRulesOpen(false)} qc={qc} setQc={setQc} />
    </section>
  );
}

const SEV = { fail: 0, warn: 1 };
const bySeverity = (a: QcFlag, b: QcFlag) => SEV[a.severity] - SEV[b.severity];
const byWell = (a: string, b: string) => WELLS.indexOf(a) - WELLS.indexOf(b);

const RULE_FIELDS: { key: keyof QcSettings; label: string; unit: string; step: number }[] = [
  { key: "ntcMinCq", label: "Fail NTC / NRT wells with Cq below", unit: "cycles", step: 0.5 },
  { key: "lateCq", label: "Warn when Cq is above", unit: "cycles", step: 0.5 },
  { key: "maxReplicateSd", label: "Warn when replicate Cq SD is above", unit: "cycles", step: 0.05 },
  { key: "outlierCq", label: "Suggest an outlier when one well is off its replicates by more than", unit: "cycles", step: 0.1 },
  { key: "tmTolerance", label: "Warn when a melt peak is off its target's Tm by more than", unit: "°C", step: 0.1 },
  { key: "effMin", label: "Warn when target mean efficiency is below", unit: "", step: 0.05 },
  { key: "effMax", label: "… or above", unit: "", step: 0.05 },
  { key: "stdMinR2", label: "Warn when a standard curve's R² is below", unit: "", step: 0.005 },
  { key: "stdEffMin", label: "Warn when standard-curve efficiency (E) is below", unit: "", step: 0.01 },
  { key: "stdEffMax", label: "… or above", unit: "", step: 0.01 },
];

function QcRulesDialog({ open, onClose, qc, setQc }: { open: boolean; onClose: () => void; qc: QcSettings; setQc: (s: QcSettings) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form method="dialog" onSubmit={(e) => e.preventDefault()}>
        <div className="dialog-head">
          <h2>QC rules</h2>
          <span className="muted small">Apply to every open run. Changes apply when you leave a field.</span>
        </div>
        <fieldset className="rules">
          {RULE_FIELDS.map((f) => (
            <label key={f.key} className="rule">
              <span>{f.label}</span>
              <RuleNum value={qc[f.key]} step={f.step} label={f.label}
                onCommit={(v) => setQc({ ...qc, [f.key]: v })} />
              <span className="muted">{f.unit}</span>
            </label>
          ))}
        </fieldset>
        <div className="dialog-foot">
          <button type="button" onClick={() => setQc(DEFAULT_QC)}>Reset to defaults</button>
          <button type="button" className="primary" onClick={onClose}>Close</button>
        </div>
      </form>
    </dialog>
  );
}

function RuleNum({ value, step, label, onCommit }: { value: number; step: number; label: string; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const v = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(v) && v >= 0 && v !== value) onCommit(v);
    setDraft(String(value));
  };
  return (
    <input type="number" className="num" min={0} step={step} value={draft} aria-label={label}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
  );
}
