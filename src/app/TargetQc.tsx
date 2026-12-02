import { memo, useMemo, useState, type ReactNode } from "react";
import { WELLS, type Analysis, type Layout, type ReplicateQc } from "../core";
import { SERIES } from "./colors";
import { CurveChart } from "./CurveChart";

interface Props {
  target: string;
  children: ReactNode;
  cycles: number[];
  an: Analysis;
  layout: Layout;
  replicates: ReplicateQc[];
  exclude: Set<string>;
  maxSd: number;
  onThreshold: (target: string, value: number | null) => void;
}

const noHighlight = new Set<number>();

export const TargetQc = memo(function TargetQc({ children, target, cycles, an, layout, replicates, exclude, maxSd, onThreshold }: Props) {
  const [sample, setSample] = useState("");
  const samples = useMemo(() => [...new Set(Object.values(layout).filter(d => !target || d.target === target)
    .map(d => d.sample).filter(Boolean))].sort((a,b) => a.localeCompare(b, undefined, { numeric: true })), [target, layout]);
  const filter = samples.includes(sample) ? sample : "";
  const colors = useMemo(() => WELLS.map(w => {
    const d = layout[w];
    if (!d || (target && d.target !== target) || exclude.has(w) || (filter && d.sample !== filter)) return "";
    return SERIES[samples.indexOf(d.sample) % SERIES.length] ?? "#64748b";
  }), [target, samples, layout, exclude, filter]);
  const manual = an.targetThresholds && Object.hasOwn(an.targetThresholds, target);
  const level = manual ? an.targetThresholds![target] : an.threshold;
  const groups = replicates.filter(g => !filter || g.sample === filter);
  const evaluable = replicates.filter(g => g.n > 1 && Number.isFinite(g.sdCq));
  const measured = new Set(evaluable.map(g => g.sample));
  const above = new Set(evaluable.filter(g => g.sdCq > maxSd).map(g => g.sample));
  const unmeasured = new Set(replicates.filter(g => !measured.has(g.sample)).map(g => g.sample));
  const apply = (value: number) => {
    if (Number.isFinite(value) && value > 0) onThreshold(target, Number(value.toPrecision(6)));
  };
  return <section className="card wide">
    <div className="card-head"><h2>Target amplification</h2>
      <label>Sample <select aria-label="Sample" value={filter} onChange={e => setSample(e.target.value)}>
        <option value="">All samples</option>{samples.map(s => <option key={s}>{s}</option>)}</select></label>
    </div>
    <CurveChart x={cycles} series={an.bs} colors={colors} highlight={noHighlight} logY zoomKey={JSON.stringify([target, filter])}
      hline={target ? level : undefined} onHlineChange={target ? apply : undefined} xLabel="Cycle" yLabel="Baseline-subtracted RFU (log)"
      label={i => [WELLS[i], layout[WELLS[i]]?.sample, layout[WELLS[i]]?.target].filter(Boolean).join(" · ")} />
    <div className="sd-feedback">
      {children}
      <strong role="status" className={above.size ? "warn-text" : ""}>{above.size} of {measured.size} evaluable samples above the SD limit{target ? ` for ${target}` : " across all genes"}</strong>
      {unmeasured.size > 0 && <span>{unmeasured.size} without an evaluable SD</span>}
    </div>
    {target && <form className="btns" key={JSON.stringify([target,level])} onSubmit={e => {
      e.preventDefault();
      apply(Number(new FormData(e.currentTarget).get("level")));
    }}>
      <label>Threshold (RFU) <input name="level" type="number" step="any" min="0" required defaultValue={Number(level.toPrecision(6))} /></label>
      <button>Apply threshold</button>
      <button type="button" disabled={!manual} onClick={() => onThreshold(target, null)}>Use run threshold</button>
    </form>}
    <p className="hint">{target ? `Drag the threshold line and release to update ${target} and its warning count.` : "Select a gene to adjust its amplification threshold."} The SD limit applies to all genes and runs.</p>
    {groups.length ? <table><thead><tr><th>Sample</th>{!target && <th>Gene</th>}<th>Included wells</th><th>Valid Cq</th><th>Mean Cq</th><th>Replicate SD</th></tr></thead>
      <tbody>{groups.map(g => <tr key={JSON.stringify([g.target, g.sample, g.type])} className={g.sdCq > maxSd ? "hi" : ""}>
        <td><span className="key" style={{ background: SERIES[samples.indexOf(g.sample) % SERIES.length] }} /> {g.sample}</td>{!target && <td>{g.target}</td>}
        <td>{g.wells.join(", ") || "–"}</td><td>{g.n} / {g.wells.length}</td>
        <td>{g.n ? g.meanCq.toFixed(2) : "–"}</td><td>{g.n > 1 ? g.sdCq.toFixed(3) : "–"}</td>
      </tr>)}</tbody></table> : <p>No replicate groups for this selection.</p>}
  </section>;
});
