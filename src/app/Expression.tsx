import { useMemo, useState } from "react";
import {
  WELLS, combinePlates, conditionOf, sampleQuantities, standardCurves, geneExpressionOf, isLikelyReference, recordsFromPlate, suggestCalibrators,
  type Analysis, type Assay, type ChartKind, type EfficiencyMode, type ExpressionChoices, type ExpressionResult, type Layout,
  type PlateInput, type QuantityResult, type Run, type Scaling, relativeNormalizedExpression,
} from "../core";
import { fmtQty } from "./PlateEditor";
import { version } from "../../package.json";
import { BarChart, BoxChart, ChartFrame, Clustergram, PlateHeatMap, ScatterChart, VolcanoChart, type ErrMode, type Scheme } from "./ExprCharts";
import { RefGeneSelector } from "./RefGeneSelector";
import { RneView, type MaestroFile, type RneData } from "./RneChart";
import { downloadText } from "./storage";
import { downloadRdml } from "./rdmlExport";

const USABLE = new Set(["", "Unknown"]);


export interface RunData {
  name: string;
  an: Analysis;
  layout: Layout;
  exclude: Set<string>; // wells excluded in the QC tab
  run: Run;             // as analysed, for RDML export
  manualThreshold: boolean;
  method: string;       // baseline description
}

interface Props {
  runs: RunData[];
  active: number;
  assays: Assay[];      // assay library: reference flags and efficiencies as defaults
  // choices kept by the app (saved in project files); null fields fall back to defaults for the data shown
  choices: ExpressionChoices;
  setChoices: (patch: Partial<ExpressionChoices>) => void;
  // a CFX Maestro gene expression export opened for the relative normalized expression chart
  maestro: MaestroFile | null;
  setMaestro: (m: MaestroFile | null) => void;
}

export function Expression({ runs, active, assays, choices: ch, setChoices: set, maestro, setMaestro }: Props) {
  const cur = runs[active];
  const named = runs.filter((r) => Object.keys(r.layout).length);
  const studyKey = (ch.studyRuns ?? named.map((r) => r.name)).join("\n");
  const studyRuns = useMemo(() => (studyKey ? studyKey.split("\n") : []), [studyKey]);
  const calChoice = ch.calibrators;
  const { tTest, scaleTo, chart, clusterBy } = ch;
  const errMode: ErrMode = ch.errorBars, mult = ch.errorMultiple, fc = ch.foldThreshold, pThr = ch.pThreshold;
  const scheme: Scheme = ch.colours;
  const setScheme = (colours: Scheme) => set({ colours });
  const setRefs = (references: string[]) => set({ references });

  const study = ch.source === "study" && named.length >= 2;
  const plates: PlateInput[] = useMemo(() => (study ? runs.filter((r) => studyRuns.includes(r.name)) : [cur])
    .map((r) => ({ run: r.name, cq: r.an.cq, layout: r.layout, exclude: r.exclude })), [study, runs, studyRuns, cur]);
  const detected = useMemo(() => (study ? suggestCalibrators(plates) : []), [study, plates]);
  const calibrators = (calChoice ?? detected).filter((c) => detected.includes(c));
  const combined = useMemo(() => (study ? combinePlates(plates, calibrators) : null), [study, plates, calibrators.join("|")]);
  const records = useMemo(() => combined?.records ?? recordsFromPlate(cur.an.cq, cur.layout), [combined, cur]);
  const exclude = study ? undefined : cur.exclude;

  const usable = records.filter((d) => d.target && d.sample && USABLE.has(d.type));
  const targets = [...new Set(usable.map((d) => d.target))].sort(natural);
  const conditions = [...new Set(usable.map((d) => conditionOf(d)))].sort(natural);

  const lib = (t: string) => assays.find((a) => a.name.toLowerCase() === t.toLowerCase());
  const libEff = Object.fromEntries(targets.flatMap((t) => { const e = lib(t)?.efficiency; return e ? [[t, e]] : []; })) as Record<string, number>;
  // a saved choice that does not fit the data shown (another run, other names) gives way to the default
  const fromLib = targets.filter((t) => lib(t)?.reference);
  const defaultRefs = fromLib.length ? fromLib : targets.filter(isLikelyReference);
  const refs = ch.references && (ch.references.length === 0 || ch.references.some((t) => targets.includes(t))) ? ch.references : defaultRefs;
  const refsUsed = refs.filter((t) => targets.includes(t));
  // automatic (null) or a saved control that is not in the data: no control
  const control = ch.control !== null && conditions.includes(ch.control) ? ch.control : "";
  // with a control, "unscaled" is control = 1; without one, "control = 1" falls back to unscaled
  const scaling: Scaling = control ? (scaleTo === "none" ? "control" : scaleTo) : (scaleTo === "control" ? "none" : scaleTo);
  const mode: EfficiencyMode = ch.efficiency ?? (Object.keys(libEff).length ? "library" : "assume");
  // typed text stays here (it may be half a number); the parsed values go to the choices
  const [custom, setCustomText] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(Object.keys(ch.customEfficiencies).length ? ch.customEfficiencies : libEff).map(([t, e]) => [t, String(e)])));
  const parseCustom = (c: Record<string, string>) =>
    Object.fromEntries(Object.entries(c).map(([t, v]) => [t, Number(v)]).filter(([, v]) => (v as number) > 1 && (v as number) <= 2.2)) as Record<string, number>;
  const setCustom = (c: Record<string, string>) => { setCustomText(c); set({ customEfficiencies: parseCustom(c) }); };

  // curve-based efficiency: mean over the wells of each target on the plates in use
  const measured = useMemo(() => {
    const out: Record<string, number> = {};
    const src = study ? runs.filter((r) => studyRuns.includes(r.name)) : [cur];
    for (const t of targets) {
      const v = src.flatMap((r) => WELLS.map((w, i) => (r.layout[w]?.target === t ? r.an.efficiency[i] : NaN))).filter((x) => !Number.isNaN(x));
      if (v.length) out[t] = v.reduce((a, b) => a + b, 0) / v.length;
    }
    return out;
  }, [targets.join("|"), study, runs, studyRuns, cur]);

  // standard-curve efficiency per target: mean over the curves of the plates in use
  const fromCurves = useMemo(() => {
    const src = study ? runs.filter((r) => studyRuns.includes(r.name)) : [cur];
    const by = new Map<string, number[]>();
    for (const r of src) for (const c of standardCurves(r.an.cq, r.layout, r.exclude))
      if (Number.isFinite(c.efficiency)) by.set(c.target, [...(by.get(c.target) ?? []), c.efficiency]);
    return Object.fromEntries([...by].map(([t, v]) => [t, v.reduce((a, b) => a + b, 0) / v.length])) as Record<string, number>;
  }, [study, runs, studyRuns, cur]);

  const efficiencies = useMemo(() => {
    if (mode === "assume") return {};
    if (mode === "standard") return fromCurves;
    if (mode === "measured") return measured;
    if (mode === "library") return libEff;
    return parseCustom(custom);
  }, [mode, measured, fromCurves, custom, JSON.stringify(libEff)]);

  // absolute quantities: each plate's wells read off that plate's own standard curves
  const quant = useMemo(() => {
    const src = study ? runs.filter((r) => studyRuns.includes(r.name)) : [cur];
    return sampleQuantities(src.map((r) => ({ run: r.name, cq: r.an.cq, layout: r.layout, exclude: r.exclude })), refsUsed);
  }, [study, runs, studyRuns, cur, refsUsed.join("|")]);

  const res: ExpressionResult | null = useMemo(() => {
    if (!targets.length) return null;
    return geneExpressionOf(records, { references: refsUsed, controlCondition: control, efficiencies, excludeWells: exclude, tTest, scaling });
  }, [records, refsUsed.join("|"), control, efficiencies, exclude, tTest, scaling]);
  const scaleLabel = scaling === "control" ? `vs ${control}` : scaling === "none" ? "unscaled" : `scaled to the ${scaling} sample`;

  const dataName = study ? `study_${plates.length}_runs` : cur.name;
  const sourceCard = (
    <div className="card source">
      <div className="source-modes">
        <label className="opt"><input type="radio" checked={!study} onChange={() => set({ source: "run" })} /> This run <span className="muted">({cur.name})</span></label>
        <label className="opt" title={named.length < 2 ? "Open two or more runs with plate layouts to combine them" : ""}>
          <input type="radio" checked={study} disabled={named.length < 2} onChange={() => set({ source: "study" })} />
          Gene study: combine runs{named.length < 2 && <span className="muted"> (open two or more named runs)</span>}
        </label>
      </div>
      {study && (
        <div className="study">
          <div className="checks-row">
            <span className="muted small">Runs:</span>
            {named.map((r) => (
              <label key={r.name} className="pill">
                <input type="checkbox" checked={studyRuns.includes(r.name)}
                  onChange={(e) => set({ studyRuns: e.target.checked ? [...studyRuns, r.name] : studyRuns.filter((x) => x !== r.name) })} /> {r.name}
              </label>
            ))}
          </div>
          <div className="checks-row">
            <span className="muted small">Inter-run calibrators:</span>
            {detected.length === 0 && <span className="muted small">none found: no sample (same name and condition) is on every run</span>}
            {detected.map((s) => (
              <label key={s} className="pill">
                <input type="checkbox" checked={calibrators.includes(s)}
                  onChange={(e) => set({ calibrators: e.target.checked ? [...calibrators, s] : calibrators.filter((c) => c !== s) })} /> {s}
              </label>
            ))}
          </div>
          {combined && combined.factors.length > 0 && (
            <details>
              <summary className="small">Plate corrections applied ({combined.factors.length})</summary>
              <table className="small-table">
                <thead><tr><th>Run</th><th>Target</th><th>Cq shift</th><th>Calibrators</th></tr></thead>
                <tbody>{combined.factors.map((f) => (
                  <tr key={f.run + f.target}><td>{f.run}</td><td>{f.target}</td><td>{f.shift >= 0 ? "−" : "+"}{Math.abs(f.shift).toFixed(3)}</td><td>{f.calibrators.join(", ")}</td></tr>
                ))}</tbody>
              </table>
            </details>
          )}
          <p className="hint">Calibrators are samples measured on every run (same sample, target and condition), as in CFX Maestro.
            Each plate's Cq values for a target are shifted so its calibrators sit at their mean over all plates.</p>
        </div>
      )}
    </div>
  );

  // relative normalized expression from the Cq values: linear ratio and ±1 SEM per sample and gene
  const unscaled = useMemo(() => {
    if (!res || (!control && scaling === "none")) return res;
    return geneExpressionOf(records, { references: refsUsed, controlCondition: "", efficiencies, excludeWells: exclude, scaling: "none" });
  }, [res, control, scaling, records, refsUsed.join("|"), efficiencies, exclude]);
  const rneBars = unscaled ? relativeNormalizedExpression(unscaled) : [];
  const rawRne: RneData | null = unscaled && rneBars.length
    ? { targets: unscaled.targets, samples: [...new Set(rneBars.map((b) => b.sample))].sort(natural), bars: rneBars } : null;
  const rneNote = `Per-sample expression uses the lowest mean Cq for each gene and the selected references (${refsUsed.join(", ") || "none"}). `
    + "Error bars show ±1 propagated technical SEM where available. Select a control and use Fold change for the separate control comparison.";
  const rneView = (name: string) => <RneView name={name} raw={rawRne} rawNote={rneNote} maestro={maestro} setMaestro={setMaestro} />;
  const rneCard = (
    <div className="card">
      <h2>Relative normalized expression</h2>
      {rneView(cur.name)}
    </div>
  );

  if (!targets.length) {
    return (
      <div className="expr">
        {named.length >= 2 && sourceCard}
        <div className="card empty-card">
          <p><strong>Name the wells first.</strong> Gene expression needs each well's sample and target (and, for statistics,
            the condition each sample belongs to). Use the <em>Plate layout</em> tab.</p>
        </div>
        {rneCard}
      </div>
    );
  }

  // "+ 0" turns -0 into 0, so a rounded −0.001 shows as 0.00, not −0.00
  const fmt = (v: number, d = 2) => (Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d + 0).toFixed(d) : "–");
  const fmtP = (p: number) => (Number.isNaN(p) ? "–" : p < 0.001 ? "<0.001" : p.toFixed(3));
  const effLabel = (t: string) => (efficiencies[t] ?? 2).toFixed(2);
  const testName = tTest === "student" ? "Student" : "Welch";
  const warnings = [...(combined?.warnings ?? []), ...(res?.warnings ?? []), ...quant.warnings];
  const others = conditions.filter((c) => c !== control);
  const volcanoOnly = others.includes(ch.volcanoCondition) ? ch.volcanoCondition : "";
  const sampleList = [...new Set((res?.samples ?? []).filter((r) => Number.isFinite(r.log2Nrq)).map((r) => r.sample))].sort(natural);
  const condOf = (smp: string) => res?.samples.find((r) => r.sample === smp)?.condition ?? "";
  const xS = sampleList.includes(ch.scatterX) ? ch.scatterX : sampleList.find((x) => condOf(x) === control) ?? sampleList[0] ?? "";
  const yS = sampleList.includes(ch.scatterY) ? ch.scatterY : sampleList.find((x) => condOf(x) !== condOf(xS)) ?? sampleList[1] ?? xS;
  const plateNames = plates.map((p) => p.run);
  const hp = plateNames.includes(ch.heatPlate) ? ch.heatPlate : plateNames[0];
  const heatLayout = runs.find((r) => r.name === hp)?.layout ?? cur.layout;

  return (
    <div className="expr">
      {sourceCard}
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
          <select value={control} onChange={(e) => set({ control: e.target.value })}>
            {conditions.map((c) => <option key={c}>{c}</option>)}
            <option value="">(no control)</option>
          </select>
          <h2 className="mt">Scale to</h2>
          <select value={scaling} onChange={(e) => set({ scaleTo: e.target.value as typeof scaleTo })}>
            <option value="none" disabled={!!control}>Unscaled</option>
            <option value="control" disabled={!control}>Control = 1</option>
            <option value="highest">Highest sample = 1</option>
            <option value="lowest">Lowest sample = 1</option>
            <option value="average">Average (geometric mean) = 1</option>
          </select>
          <h2 className="mt">t-test</h2>
          <select value={tTest} onChange={(e) => set({ tTest: e.target.value as typeof tTest })}>
            <option value="welch">Welch (unequal variances)</option>
            <option value="student">Student (equal variances, as CFX Maestro)</option>
          </select>
        </div>
        <div>
          <h2>Efficiency</h2>
          <select value={mode} onChange={(e) => {
            const efficiency = e.target.value as EfficiencyMode;
            set(efficiency === "custom" ? { efficiency, customEfficiencies: parseCustom(custom) } : { efficiency });
          }}>
            <option value="assume">Assume 100 % (2^−ΔΔCq)</option>
            <option value="measured">Measured from curves (mean per target)</option>
            <option value="standard" disabled={!Object.keys(fromCurves).length}>From standard curves{Object.keys(fromCurves).length ? "" : " (none in this data)"}</option>
            <option value="library">From assay library</option>
            <option value="custom">Enter per target (e.g. from a standard curve)</option>
          </select>
          {mode === "library" && (() => {
            const missing = targets.filter((t) => !libEff[t]);
            return <p className="hint">{missing.length
              ? <>No library efficiency for {missing.join(", ")}: 2.00 (100 %) is used for {missing.length === 1 ? "it" : "them"}.</>
              : "Every target has a library efficiency."}</p>;
          })()}
          {mode === "standard" && (() => {
            const missing = targets.filter((t) => !fromCurves[t]);
            return <p className="hint">{Object.entries(fromCurves).map(([t, e]) => `${t} ${e.toFixed(3)}`).join(", ")}
              {missing.length ? `. No curve for ${missing.join(", ")}: 2.00 is used.` : ""}</p>;
          })()}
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
          <button disabled={!res?.samples.length} onClick={() => res && downloadText(`${dataName}_expression.csv`,
            toCsv(study ? plates.map((p) => p.run).join(" + ") : cur.name, res, refsUsed, control, mode, effLabel, testName, calibrators, quant))}>
            Export CSV
          </button>
          <button title="RDML 1.3 with the plates in use, these reference genes and efficiencies" onClick={() => {
            const use = study ? runs.filter((r) => studyRuns.includes(r.name)) : [cur];
            downloadRdml(dataName, use.map((r) => ({ name: r.name, run: r.run, an: r.an, layout: r.layout, exclude: r.exclude,
              manualThreshold: r.manualThreshold, method: r.method })), { app: version, references: refsUsed,
              efficiencies: mode === "assume" ? undefined : efficiencies });
          }}>Export RDML</button>
        </div>
      </div>

      {warnings.length > 0 && (
        <details className="warning" open={warnings.length < 4}>
          <summary>{warnings.length} note{warnings.length > 1 ? "s" : ""} about the data</summary>
          <ul>{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </details>
      )}

      {!(res && res.conditions.length > 0) && rneCard}
      {res && res.conditions.length > 0 && (
        <>
          <div className="card">
            <div className="card-head">
              <h2>{chart === "rne" ? "Relative normalized expression" : "Expression"}
                {chart === "rne" ? (maestro && (maestro.show || !rawRne) ? " (Maestro export)" : "") : ` ${scaleLabel} (normalised to ${refsUsed.join(", ") || "–"})`}</h2>
              <nav className="seg" role="tablist">
                {([["rne", "Relative normalized expression"], ["bar", "Fold change"], ["box", "Box"], ["volcano", "Volcano"], ["scatter", "Scatter"], ["cluster", "Clustergram"], ["heatmap", "Heat map"]] as [ChartKind, string][]).map(([k, l]) => (
                  <button key={k} role="tab" aria-selected={chart === k} className={chart === k ? "active" : ""} onClick={() => set({ chart: k })}>{l}</button>
                ))}
              </nav>
            </div>
            {chart === "rne" && rneView(dataName)}
            {chart === "bar" && (
              <ChartFrame name={`${dataName}_bar`} controls={<>
                <label>Error bars <select value={errMode} onChange={(e) => set({ errorBars: e.target.value as ErrMode })}>
                  <option value="sd">SD</option><option value="sem">SEM</option><option value="ci">95 % CI</option></select></label>
                {errMode !== "ci" && <label>× <select value={mult} onChange={(e) => set({ errorMultiple: Number(e.target.value) })}>
                  {[1, 2, 3].map((m) => <option key={m}>{m}</option>)}</select></label>}
                <span className="muted small">bars: mean log2 of biological replicates · dots: samples</span>
              </>}>
                {(ref) => <BarChart res={res} control={control} errMode={errMode} mult={mult} svgRef={ref} />}
              </ChartFrame>
            )}
            {chart === "box" && (
              <ChartFrame name={`${dataName}_box`} controls={<span className="muted small">Box: Q1–Q3 with median · whiskers: furthest values within 1.5 × IQR · circles beyond: outliers</span>}>
                {(ref) => <BoxChart res={res} control={control} svgRef={ref} />}
              </ChartFrame>
            )}
            {chart === "volcano" && (
              <ChartFrame name={`${dataName}_volcano`} controls={<>
                <label>Condition <select value={volcanoOnly} onChange={(e) => set({ volcanoCondition: e.target.value })}>
                  <option value="">All vs {control}</option>{others.map((c) => <option key={c}>{c}</option>)}</select></label>
                <label>Fold change ≥ <input type="number" className="num-s" min={1} step={0.1} value={fc} onChange={(e) => set({ foldThreshold: Math.max(1, Number(e.target.value) || 1) })} /></label>
                <label>p &lt; <input type="number" className="num-s" min={0.0001} max={1} step={0.01} value={pThr} onChange={(e) => set({ pThreshold: Math.min(1, Math.max(1e-6, Number(e.target.value) || 0.05)) })} /></label>
                <SchemeSelect scheme={scheme} setScheme={setScheme} />
              </>}>
                {(ref) => !control ? <p className="hint">The volcano plot compares conditions with a control; choose one.</p> : <VolcanoChart res={res} control={control} fcThreshold={fc} pThreshold={pThr} scheme={scheme} svgRef={ref} only={volcanoOnly} />}
              </ChartFrame>
            )}
            {chart === "scatter" && (
              <ChartFrame name={`${dataName}_scatter`} controls={<>
                <label>Control sample <select value={xS} onChange={(e) => set({ scatterX: e.target.value })}>
                  {sampleList.map((x) => <option key={x}>{x}</option>)}</select></label>
                <label>Experimental sample <select value={yS} onChange={(e) => set({ scatterY: e.target.value })}>
                  {sampleList.map((x) => <option key={x}>{x}</option>)}</select></label>
                <label>Fold change ≥ <input type="number" className="num-s" min={1} step={0.1} value={fc} onChange={(e) => set({ foldThreshold: Math.max(1, Number(e.target.value) || 1) })} /></label>
                <SchemeSelect scheme={scheme} setScheme={setScheme} />
              </>}>
                {(ref) => sampleList.length < 2 ? <p className="hint">Needs two samples with normalised expression.</p>
                  : <ScatterChart res={res} xSample={xS} ySample={yS} fcThreshold={fc} scheme={scheme} svgRef={ref} />}
              </ChartFrame>
            )}
            {chart === "heatmap" && (
              <ChartFrame name={`${dataName}_heatmap_${hp}`} controls={<>
                {plateNames.length > 1 && <label>Plate <select value={hp} onChange={(e) => set({ heatPlate: e.target.value })}>
                  {plateNames.map((x) => <option key={x}>{x}</option>)}</select></label>}
                <SchemeSelect scheme={scheme} setScheme={setScheme} />
                <span className="muted small">each well: its sample's expression for its target, {scaleLabel}</span>
              </>}>
                {(ref) => <PlateHeatMap res={res} layout={heatLayout} scheme={scheme} svgRef={ref} />}
              </ChartFrame>
            )}
            {chart === "cluster" && (
              <ChartFrame name={`${dataName}_clustergram`} controls={<>
                <label>Cluster by <select value={clusterBy} onChange={(e) => set({ clusterBy: e.target.value as typeof clusterBy })}>
                  <option value="both">Both</option><option value="targets">Targets</option><option value="samples">Samples</option><option value="none">None</option></select></label>
                <SchemeSelect scheme={scheme} setScheme={setScheme} />
                <span className="muted small">log2 expression vs {control}; average linkage, Euclidean distance</span>
              </>}>
                {(ref) => <Clustergram res={res} clusterBy={clusterBy} scheme={scheme} svgRef={ref} />}
              </ChartFrame>
            )}
          </div>

          <div className="card">
            <h2>By condition</h2>
            <table>
              <thead><tr><th>Target</th><th>Condition</th><th>n</th><th>Fold change</th><th>log2 FC (mean ± SD)</th><th>95 % CI (fold)</th>
                <th>p ({testName}, vs {control || "–"})</th><th title="Shapiro-Wilk test of the log2 values; small p = unlikely to be normal">Normality p</th><th>Efficiency used</th></tr></thead>
              <tbody>
                {res.conditions.map((c) => (
                  <tr key={c.target + c.condition}>
                    <td>{c.target}</td><td>{c.condition}</td><td>{c.n}</td><td><b>{fmt(c.fold)}</b></td>
                    <td>{fmt(c.meanLog2)} ± {fmt(c.sdLog2)}</td>
                    <td>{Number.isFinite(c.ciLo) ? `${fmt(2 ** c.ciLo)}–${fmt(2 ** c.ciHi)}` : "–"}</td>
                    <td>{fmtP(c.pValue)}</td><td>{fmtP(c.normalityP)}</td><td>{effLabel(c.target)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">n counts samples (biological replicates), not wells. t-test p-values are not corrected for multiple
              testing and need n ≥ 2 in both groups; Shapiro-Wilk needs n ≥ 3.</p>
          </div>

          {res.anova.length > 0 && (
            <div className="card">
              <h2>ANOVA and Tukey's HSD</h2>
              <table>
                <thead><tr><th>Target</th><th>Comparison</th><th>df</th><th>F</th><th>p ANOVA</th>
                  <th title="Benjamini-Hochberg across targets">p BH</th><th>Ratio</th><th>95 % CI (ratio)</th><th>p Tukey</th><th>Significant</th></tr></thead>
                <tbody>
                  {res.anova.flatMap((a) => {
                    const sigA = res.anova.length > 1 ? a.pBH < 0.05 : a.pValue < 0.05;
                    return [
                      <tr key={a.target} className="anova-row">
                        <td><b>{a.target}</b></td><td>all {a.k} conditions</td><td>{a.df1}, {a.df2}</td><td>{fmt(a.F)}</td>
                        <td>{fmtP(a.pValue)}</td><td>{res.anova.length > 1 ? fmtP(a.pBH) : "–"}</td><td></td><td></td><td></td>
                        <td>{Number.isNaN(a.pValue) ? "–" : sigA ? "Yes" : "No"}</td>
                      </tr>,
                      ...a.tukey.map((t) => (
                        <tr key={a.target + t.a + t.b} className="sub">
                          <td></td><td>{t.a} vs {t.b}</td><td></td><td></td><td></td><td></td>
                          <td>{fmt(2 ** t.diffLog2)}</td><td>{fmt(2 ** t.lo)}–{fmt(2 ** t.hi)}</td><td>{fmtP(t.p)}</td>
                          <td>{t.p < 0.05 ? "Yes" : "No"}</td>
                        </tr>
                      )),
                    ];
                  })}
                </tbody>
              </table>
              <p className="hint">One-way ANOVA on log2 normalised expression per target. p BH corrects the ANOVA p-values for testing
                several targets (Benjamini-Hochberg); Tukey's HSD p-values are corrected for all pairs of conditions.</p>
            </div>
          )}
        </>
      )}

      {quant.samples.some((x) => x.n > 0) && <QuantityCard q={quant} refs={refsUsed} study={study} />}

      {res && targets.length >= 2 && (
        <RefGeneSelector key={study ? "study" : cur.name} records={records} targets={targets} refs={refsUsed} setRefs={setRefs}
          efficiencies={efficiencies} exclude={exclude} />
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
                    <td>{r.sample}</td><td>{r.target}{refsUsed.includes(r.target) ? " (ref)" : ""}</td><td>{fmt(r.meanCq)}</td>
                    <td>{fmt(r.sd)}</td><td title={r.wells.join(" ")}>{r.n}{r.nNoCq ? ` (+${r.nNoCq} no Cq)` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">Rows with SD above 0.5 cycles are highlighted.{study ? " In a study, Cq values are after inter-run calibration." : ""}</p>
          </div>
        </div>
      )}
    </div>
  );
}

function QuantityCard({ q, refs, study }: { q: QuantityResult; refs: string[]; study: boolean }) {
  const qty = (v: number) => (Number.isFinite(v) ? fmtQty(v) : "–");
  const norm = refs.length > 0 && q.samples.some((s) => Number.isFinite(s.normalised));
  const note = (s: QuantityResult["samples"][number]) => [
    s.nNoCq ? `${s.nNoCq} no Cq` : "", s.nNoCurve ? `${s.nNoCurve} no curve on its plate` : "", s.extrapolated ? `${s.extrapolated} extrapolated` : "",
  ].filter(Boolean).join(", ");
  return (
    <div className="card">
      <h2>Quantities from standard curves ({q.targets.join(", ")})</h2>
      <table>
        <thead><tr><th>Target</th><th>Condition</th><th>n</th><th title="Geometric mean of the samples' quantities">Quantity</th>
          <th title="SD of the samples' log10 quantities">SD (log10)</th>{norm && <th>Normalised to {refs.join(", ")}</th>}</tr></thead>
        <tbody>{q.conditions.map((c) => (
          <tr key={c.target + c.condition}><td>{c.target}</td><td>{c.condition}</td><td>{c.n}</td><td><b>{qty(c.geoMean)}</b></td>
            <td>{Number.isFinite(c.sdLog10) ? c.sdLog10.toFixed(3) : "–"}</td>{norm && <td>{qty(c.normalised)}</td>}</tr>
        ))}</tbody>
      </table>
      <details>
        <summary className="small">By sample ({q.samples.length})</summary>
        <table className="small-table">
          <thead><tr><th>Sample</th><th>Condition</th><th>Target</th><th>SQ mean</th><th>SQ SD</th><th>Wells</th>{norm && <th>Normalised</th>}<th></th></tr></thead>
          <tbody>{q.samples.map((s) => (
            <tr key={s.sample + s.target} className={s.extrapolated ? "hi" : ""}>
              <td>{s.sample}</td><td>{s.condition}</td><td>{s.target}</td><td>{qty(s.mean)}</td><td>{qty(s.sd)}</td>
              <td title={s.wells.join(" ")}>{s.n}</td>{norm && <td>{qty(s.normalised)}</td>}<td className="muted">{note(s)}</td>
            </tr>
          ))}</tbody>
        </table>
      </details>
      <p className="hint">Quantities are in the units of the standards. Each well is read off its own plate's curve
        {study ? " (no inter-run calibration: the curves already place each plate)" : ""}; SQ mean and SD are over a sample's wells, as in
        CFX Maestro. Conditions average samples geometrically.{norm ? " Normalised = quantity / geometric mean of the sample's reference-gene quantities." : ""}
        {" "}Rows with wells outside the standards' Cq range (extrapolated) are highlighted.</p>
    </div>
  );
}

function SchemeSelect({ scheme, setScheme }: { scheme: Scheme; setScheme: (s: Scheme) => void }) {
  return (
    <label>Colours <select value={scheme} onChange={(e) => setScheme(e.target.value as Scheme)}>
      <option value="red-green">Red / green</option><option value="red-blue">Red / blue</option></select></label>
  );
}

function toCsv(run: string, res: ExpressionResult, refs: string[], control: string, mode: string,
  eff: (t: string) => string, test: string, calibrators: string[], quant: QuantityResult): string {
  const esc = (s: string | number) => { const v = String(s); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const n = (v: number, d = 4) => (Number.isFinite(v) ? v.toFixed(d) : "");
  const g = (v: number) => (Number.isFinite(v) ? v.toPrecision(6) : "");
  const lines = [
    `# qpcr-lab,${version}`, `# data,${esc(run)}`, `# references,${esc(refs.join("; "))}`, `# control,${esc(control)}`,
    `# efficiency,${mode}`, `# t_test,${test}`, ...(calibrators.length ? [`# inter_run_calibrators,${esc(calibrators.join("; "))}`] : []), "",
    "level,target,condition,sample,n,fold_change,log2_fc,sd_or_se_log2,ci_low_log2,ci_high_log2,p_ttest,normality_p,efficiency,note",
    ...res.conditions.map((c) => ["condition", c.target, c.condition, "", c.n, n(c.fold), n(c.meanLog2), n(c.sdLog2), n(c.ciLo), n(c.ciHi),
      n(c.pValue, 6), n(c.normalityP, 6), eff(c.target), ""].map(esc).join(",")),
    ...res.samples.map((s) => ["sample", s.target, s.condition, s.sample, "", n(s.fold), n(s.log2Nrq), n(s.seLog2), "", "", "", "", eff(s.target), s.note].map(esc).join(",")),
    ...res.replicates.map((r) => ["replicates", r.target, r.condition, r.sample, r.n, "", "", n(r.sd), "", "", "", "", "", `mean Cq ${n(r.meanCq, 3)}; wells ${r.wells.join(" ")}`].map(esc).join(",")),
    "",
    "anova_target,comparison,df1,df2,F,p_anova,p_bh,ratio,ratio_ci_low,ratio_ci_high,p_tukey",
    ...res.anova.flatMap((a) => [
      [a.target, "all", a.df1, a.df2, n(a.F), n(a.pValue, 6), n(a.pBH, 6), "", "", "", ""].map(esc).join(","),
      ...a.tukey.map((t) => [a.target, `${t.a} vs ${t.b}`, "", "", "", "", "", n(2 ** t.diffLog2), n(2 ** t.lo), n(2 ** t.hi), n(t.p, 6)].map(esc).join(",")),
    ]),
    ...(quant.samples.some((s) => s.n > 0) ? [
      "",
      "quantity_level,target,condition,sample,n,quantity,sd,log10_sd,normalised,note",
      ...quant.conditions.map((c) => ["condition", c.target, c.condition, "", c.n, g(c.geoMean), "", n(c.sdLog10), g(c.normalised), "geometric mean of samples"].map(esc).join(",")),
      ...quant.samples.map((s) => ["sample", s.target, s.condition, s.sample, s.n, g(s.mean), g(s.sd), "", g(s.normalised),
        [s.nNoCq ? `${s.nNoCq} no Cq` : "", s.nNoCurve ? `${s.nNoCurve} no curve` : "", s.extrapolated ? `${s.extrapolated} extrapolated` : ""].filter(Boolean).join("; ")].map(esc).join(",")),
    ] : []),
  ];
  return lines.join("\n") + "\n";
}

function natural(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}
