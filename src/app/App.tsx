import { useCallback, useMemo, useRef, useState } from "react";
import { DEFAULT_EXPRESSION, DEFAULT_QC, type ExpressionChoices, isLikelyReference, makeProject, mergeAssays, parseProject, projectToJson, sha256Hex, type ProjectRun, qcReport, startingQuantities, type Assay, readZpcr, WELLS, type Layout, type QcReport, type QcSettings, type Run } from "../core";
import { CurveChart } from "./CurveChart";
import { PlateMap } from "./PlateMap";
import { PlateEditor } from "./PlateEditor";
import { Expression } from "./Expression";
import { RneView, type MaestroFile } from "./RneChart";
import { RunPicker } from "./RunPicker";
import { CorrectionsDialog } from "./CorrectionsDialog";
import { analyseRun, baselineText, DEFAULT_SETTINGS, type Analysed, type CorrectionSettings } from "./settings";
import { QcView } from "./QcView";
import { downloadRdml } from "./rdmlExport";
import { StandardCurveCard } from "./StdCurve";
import { fmtQty } from "./PlateEditor";
import { cqColor } from "./colors";
import { downloadCsv, summaryRows } from "./exportCsv";
import { version } from "../../package.json";
import { downloadText, forgetAllLayouts, loadAssays, loadExcluded, loadLayout, saveAssays, saveExcluded, saveLayout } from "./storage";

interface Loaded extends Analysed {
  run: Run;          // as read from the file
  sha256: string;    // fingerprint of the file, for project files
  layout: Layout;
  exclude: Set<string>;  // wells left out of QC statistics and gene expression
}

type Tab = "results" | "layout" | "qc" | "expression";

export function App() {
  const [runs, setRuns] = useState<Loaded[]>([]);
  const [active, setActive] = useState(0);
  const [tab, setTab] = useState<Tab>("results");
  const [errors, setErrors] = useState<string[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [notices, setNotices] = useState<string[]>([]);
  // runs of an opened project: applied now to open runs and later to matching files
  const projectRuns = useRef(new Map<string, ProjectRun>());
  const [qc, setQc] = useState<QcSettings>(DEFAULT_QC);
  const [assays, setAssaysState] = useState<Assay[]>(loadAssays);
  // Gene expression tab choices: kept here so they survive tab and run switches and go into project files
  const [expr, setExpr] = useState<ExpressionChoices>(DEFAULT_EXPRESSION);
  const setExprPatch = useCallback((patch: Partial<ExpressionChoices>) => setExpr((c) => ({ ...c, ...patch })), []);
  // CFX Maestro gene expression export shown in the Gene expression tab (in memory only)
  const [maestro, setMaestro] = useState<MaestroFile | null>(null);
  const [projectGen, setProjectGen] = useState(0); // remounts the tab after a project is opened
  const setAssays = (a: Assay[]) => { setAssaysState(a); saveAssays(a); };
  const expectedTm = useMemo(
    () => Object.fromEntries(assays.filter((a) => a.tm !== null).map((a) => [a.name, a.tm as number])), [assays]);

  const addFiles = useCallback(async (files: FileList | File[]) => {
    const errs: string[] = [];
    const notes: string[] = [];
    const loaded: Loaded[] = [];
    const list = Array.from(files);
    const projects = list.filter((f) => /\.json$/i.test(f.name));
    for (const f of list.filter((f) => !projects.includes(f))) {
      try {
        // The file is read here, in your browser. Nothing is sent anywhere.
        const bytes = new Uint8Array(await f.arrayBuffer());
        const run = readZpcr(bytes, f.name);
        const sha256 = await sha256Hex(bytes);
        const pr = projectRuns.current.get(run.name);
        if (pr?.sha256 && sha256 && pr.sha256 !== sha256)
          notes.push(`${f.name} is not the same file the project was saved with (contents differ); its project settings were applied anyway.`);
        const layout = loadLayout(run.name);
        loaded.push({ run, sha256, ...analyseRun(run, pr?.settings ?? DEFAULT_SETTINGS, layout), layout, exclude: loadExcluded(run.name) });
      } catch (e) {
        errs.push(e instanceof Error ? e.message : `${f.name}: could not be read`);
      }
    }
    for (const f of projects) await openProject(f);
    setErrors(errs);
    if (notes.length || loaded.length) setNotices((n) => [...(projects.length ? n : []), ...notes]);
    if (loaded.length) {
      setRuns((prev) => {
        const names = new Set(loaded.map((l) => l.run.name));
        const next = [...prev.filter((p) => !names.has(p.run.name)), ...loaded];
        setActive(next.findIndex((p) => p.run.name === loaded[0].run.name));
        return next;
      });
    }
  }, []);

  const openProject = async (file: File) => {
    let parsed;
    try { parsed = parseProject(await file.text()); } catch (e) {
      setErrors([`${file.name}: ${e instanceof Error ? e.message : "could not be read"}`]);
      return;
    }
    const { project, warnings } = parsed;
    const differs = project.runs.filter((r) => {
      const saved = loadLayout(r.name);
      return Object.keys(saved).length > 0 && JSON.stringify(saved) !== JSON.stringify(r.layout);
    });
    if (differs.length && !confirm(`${file.name} has plate layouts for ${differs.map((r) => r.name).join(", ")}, which already have a different layout in this browser. Replace them with the project's?`)) return;
    for (const r of project.runs) {
      saveLayout(r.name, r.layout);
      saveExcluded(r.name, new Set(r.excluded));
      projectRuns.current.set(r.name, r);
    }
    setQc(project.qc);
    setExpr(project.expression);
    setProjectGen((g) => g + 1);
    if (project.assays.length) setAssays(mergeAssays(loadAssays(), project.assays));
    const notes = [...warnings];
    setRuns((prev) => prev.map((l) => {
      const r = projectRuns.current.get(l.run.name);
      if (!r) return l;
      if (r.sha256 && l.sha256 && r.sha256 !== l.sha256) notes.push(`${l.run.name}: the open file differs from the one the project was saved with.`);
      return { ...l, ...analyseRun(l.run, r.settings, r.layout), layout: r.layout, exclude: new Set(r.excluded) };
    }));
    const openNames = new Set(runsRef.current.map((l) => l.run.name));
    const missing = project.runs.map((r) => r.name).filter((n) => !openNames.has(n));
    notes.push(`Opened project ${file.name} (${project.runs.length} run${project.runs.length === 1 ? "" : "s"}, saved ${project.saved.slice(0, 10) || "?"}).`
      + (missing.length ? ` Open these run files to see them with the project's settings: ${missing.join(", ")}.` : ""));
    setNotices(notes);
  };

  const saveProject = () => {
    const open = runs.map((l) => ({ name: l.run.name, sha256: l.sha256, layout: l.layout, excluded: [...l.exclude], settings: l.settings }));
    const others = [...projectRuns.current.values()].filter((r) => !runs.some((l) => l.run.name === r.name));
    const p = makeProject(version, [...open, ...others], qc, assays, expr);
    const name = runs.length === 1 ? runs[0].run.name : `qpcr-project_${p.saved.slice(0, 10)}`;
    downloadText(`${name}.qpcr.json`, projectToJson(p), "application/json");
    setNotices([`Saved ${name}.qpcr.json: ${p.runs.length} run(s) with layouts, exclusions and settings, QC rules, the assay library and the Gene expression choices. The run files themselves are not included.`]);
  };

  const setLayout = (i: number) => (layout: Layout) => {
    setRuns((prev) => prev.map((r, k) => (k === i ? { ...r, ...(r.settings.targetThresholds && analyseRun(r.run, r.settings, layout)), layout } : r)));
    saveLayout(runs[i].run.name, layout);
  };

  const setExclude = (i: number) => (exclude: Set<string>) => {
    setRuns((prev) => prev.map((r, k) => (k === i ? { ...r, exclude } : r)));
    saveExcluded(runs[i].run.name, exclude);
  };

  const setSettings = (i: number, s: CorrectionSettings) =>
    setRuns((prev) => prev.map((r, k) => (k === i ? { ...r, ...analyseRun(r.run, s, r.layout) } : r)));
  const applySettingsToAll = (s: CorrectionSettings) =>
    setRuns((prev) => prev.map((r) => ({ ...r, ...analyseRun(r.run, s, r.layout) })));

  const closeRun = (i: number) => {
    setErrors([]);
    setRuns((prev) => prev.filter((_, k) => k !== i));
    // keep the same run selected if it is still open; otherwise the one that took its place
    setActive((a) => Math.max(0, Math.min(a > i ? a - 1 : a, runs.length - 2)));
  };
  const closeAll = () => { setErrors([]); setRuns([]); setActive(0); };

  const runsRef = useRef(runs);
  runsRef.current = runs;
  const cur = runs[active];
  const exprRuns = useMemo(() => runs.map((r) => ({ name: r.run.name, an: r.an, layout: r.layout, exclude: r.exclude, run: r.eff,
    manualThreshold: r.settings.threshold !== null, method: baselineText(r.settings.baseline) })), [runs]);
  const report = useMemo(() => (cur ? qcReport(cur.an, cur.layout, qc, cur.exclude, expectedTm) : null), [cur, qc, expectedTm]);

  return (
    <div
      className={"app" + (dragOver ? " dragover" : "")}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
    >
      <header>
        <h1>qPCR Lab</h1>
        {cur && (
          <RunPicker runs={runs.map((r) => ({ name: r.run.name, hasLayout: Object.keys(r.layout).length > 0 }))}
            active={active} onSelect={setActive} onClose={closeRun} onCloseAll={closeAll} />
        )}
        <label className={"button" + (cur ? "" : " primary")}>
          {cur ? "+ Add run files" : "Open run files"}
          <input type="file" accept=".zpcr" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
        </label>
        <label className="button" title="Open a .qpcr.json project: plate layouts, exclusions, settings, QC rules, assay library, Gene expression choices">
          Open project…
          <input type="file" accept=".json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) openProject(f); e.target.value = ""; }} />
        </label>
        <button onClick={saveProject} disabled={!runs.length && !projectRuns.current.size}
          title="Save layouts, exclusions, correction settings, QC rules, the assay library and the Gene expression choices as a file (the run files are not included)">
          Save project
        </button>
        <span className="privacy" title="The page is built without network access, so it cannot send your data anywhere.">
          🔒 Files are read in your browser. Nothing is uploaded.
        </span>
      </header>

      {notices.length > 0 && (
        <div className="notice" role="status">
          {notices.map((n) => <div key={n}>{n}</div>)}
          <button className="linklike" onClick={() => setNotices([])}>dismiss</button>
        </div>
      )}
      {errors.length > 0 && (
        <div className="errors" role="alert">{errors.map((e) => <div key={e}>{e}</div>)}</div>
      )}

      {!cur ? (
        <div className="empty-state">
          <p><strong>Drop .zpcr run files anywhere on this page</strong>, or use “Open run files”. A saved project
            (.qpcr.json) can be dropped or opened too.</p>
          <p className="muted">
            Reads raw run files from Bio-Rad CFX384 instruments (single dye channel), applies the instrument's well
            factors, calls Cq, efficiency and melt peaks, and computes relative gene expression once wells are named.
          </p>
          <section className="card">
            <h2>Gene expression</h2>
            <RneView name="gene_expression" raw={null} rawNote="Open a Maestro expression CSV or text export here, or open a run and use the Gene expression tab."
              maestro={maestro} setMaestro={setMaestro} />
          </section>
          <p className="muted small">
            Maestro .pcrd files are encrypted and cannot be opened. Not affiliated with or endorsed by Bio-Rad.
            For research use only. Plate layouts, excluded wells and the assay library are remembered in this browser only{" "}
            (<button className="linklike" onClick={() => {
              const f = forgetAllLayouts();
              setAssaysState([]);
              alert(`Forgot saved layouts and excluded wells for ${f.runs} run(s)` + (f.library ? " and the assay library." : "."));
            }}>forget them</button>).
          </p>
        </div>
      ) : (
        <main>
          <nav className="tabs" role="tablist">
            {([["results", "Results"], ["layout", "Plate layout"], ["qc", "QC"], ["expression", "Gene expression"]] as [Tab, string][]).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
                {label}
                {k === "qc" && tab !== "qc" && report && (report.counts.fail + report.counts.warn > 0) && (
                  <span className={"badge" + (report.counts.fail ? " fail" : "")}
                    title={`${report.counts.fail} fail, ${report.counts.warn} warning(s)`}>{report.counts.fail + report.counts.warn}</span>
                )}
              </button>
            ))}
          </nav>
          {tab === "results" && (
            <RunView key={cur.run.name} {...cur} report={report!} nRuns={runs.length} assays={assays}
              onSettings={(s) => setSettings(active, s)} onApplyAll={() => applySettingsToAll(cur.settings)} />
          )}
          {tab === "layout" && (
            <PlateEditor key={cur.run.name} runName={cur.run.name} an={cur.an} layout={cur.layout} setLayout={setLayout(active)}
              assays={assays} setAssays={setAssays}
              otherRuns={runs.filter((_, i) => i !== active && Object.keys(runs[i].layout).length).map((r) => ({ name: r.run.name, layout: r.layout }))} />
          )}
          {tab === "qc" && (
            <QcView key={cur.run.name} an={cur.an} layout={cur.layout} report={report!} exclude={cur.exclude}
              cycles={cur.eff.cycles} onThreshold={(target, level) => {
                const levels = { ...cur.settings.targetThresholds, [target]: level ?? 0 };
                if (level === null) delete levels[target];
                setSettings(active, { ...cur.settings, targetThresholds: Object.keys(levels).length ? levels : undefined });
              }} setExclude={setExclude(active)} qc={qc} setQc={setQc} />
          )}
          {tab === "expression" && <Expression key={`${cur.run.name}|${projectGen}`} active={active} assays={assays}
            runs={exprRuns} choices={expr} setChoices={setExprPatch} maestro={maestro} setMaestro={setMaestro} />}
        </main>
      )}
    </div>
  );
}

type Show = "all" | "amp" | "sel";
type AmpData = "bs" | "fl";
type MeltData = "deriv" | "fl";

interface RunViewProps extends Loaded {
  report: QcReport;
  assays: Assay[];
  nRuns: number;
  onSettings: (s: CorrectionSettings) => void;
  onApplyAll: () => void;
}

function RunView({ run, eff, an, layout, exclude, report, settings, nRuns, onSettings, onApplyAll, assays }: RunViewProps) {
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [hover, setHover] = useState<number | null>(null);
  const [logY, setLogY] = useState(false);
  const [show, setShow] = useState<Show>("all");
  const [ampData, setAmpData] = useState<AmpData>("bs");
  const [meltData, setMeltData] = useState<MeltData>("deriv");
  const [dialog, setDialog] = useState(false);

  const amplified = useMemo(() => Array.from(an.cq).filter((v) => !Number.isNaN(v)), [an]);
  const [lo, hi] = amplified.length ? [Math.min(...amplified), Math.max(...amplified)] : [0, 1];
  const colors = useMemo(() => Array.from(an.cq, (v, i) => {
    if (show === "amp" && Number.isNaN(v)) return "";
    if (show === "sel" && sel.size && !sel.has(i)) return "";
    return Number.isNaN(v) ? "#9aa0a6" : cqColor(v, lo, hi);
  }), [an, lo, hi, show, sel]);
  const highlight = useMemo(() => {
    const h = show === "sel" ? new Set<number>() : new Set(sel);
    if (hover !== null) h.add(hover);
    return h;
  }, [sel, hover, show]);
  const ampSeries = ampData === "bs" ? an.bs : eff.amp;
  const logSeries = useMemo(() => ampSeries.map((s) => s.map((v) => Math.max(v, 1))), [ampSeries]);
  const shown = [...sel].sort((a, b) => a - b);
  const sq = useMemo(() => (report.standardCurves.some((c) => Number.isFinite(c.slope))
    ? startingQuantities(an.cq, layout, report.standardCurves) : null), [an, layout, report]);
  const fmt = (v: number, d = 2) => (Number.isNaN(v) ? "–" : v.toFixed(d));
  const named = (i: number) => { const d = layout[WELLS[i]]; return d ? [d.sample, d.target].filter(Boolean).join(" · ") : ""; };
  const wellLabel = (i: number) => [WELLS[i], named(i), Number.isNaN(an.cq[i]) ? "no Cq" : `Cq ${fmt(an.cq[i])}`,
    Number.isNaN(an.tm[i]) ? "" : `Tm ${fmt(an.tm[i], 1)} °C`].filter(Boolean).join(" · ");
  const pick = (i: number, add: boolean) => {
    if (!add) return setSel(sel.size === 1 && sel.has(i) ? new Set() : new Set([i]));
    const s = new Set(sel);
    if (s.has(i)) s.delete(i); else s.add(i);
    setSel(s);
  };
  const manual = settings.threshold !== null;

  return (
    <section className="run">
      <div className="stats">
        <span><b>{amplified.length}</b> of 384 wells amplified</span>
        <span>run threshold <b>{an.threshold.toFixed(0)}</b> RFU{Object.keys(settings.targetThresholds ?? {}).length > 0 && " (target overrides in QC)"}{manual && <span className="chip warn-chip">manual</span>}</span>
        <button className="linklike muted" onClick={() => setDialog(true)} title="Change corrections">
          corrections: {eff.wellFactors ? "instrument well factors + " : run.wellFactors ? "well factors off · " : ""}{baselineText(settings.baseline)}
        </button>
        {[...an.ampliconEfficiency].map(([g, e]) => (
          <span key={g} className="chip" title="Mean efficiency of wells with this melt peak (2.0 = 100 %). Reads ~0.05–0.1 low; see README.">
            {g}: E = {e.toFixed(2)}
          </span>
        ))}
        <span className="stats-actions">
          <button onClick={() => setDialog(true)}>⚙ Corrections…</button>
          <button onClick={() => downloadCsv(`${run.name}_summary.csv`, summaryRows(eff, an, layout, settings, exclude, report))}>Export CSV</button>
          <button title="RDML 1.3: open qPCR format (curves, Cq, samples, targets) read by other analysis tools" onClick={() => {
            const targets = [...new Set(Object.values(layout).map((d) => d.target).filter(Boolean))];
            const lib = new Map(assays.map((a) => [a.name.toLowerCase(), a]));
            const references = targets.filter((t) => lib.get(t.toLowerCase())?.reference ?? isLikelyReference(t));
            downloadRdml(run.name, [{ name: run.name, run: eff, an, layout, exclude, manualThreshold: settings.threshold !== null,
              method: baselineText(settings.baseline) }], { app: version, references });
          }}>Export RDML</button>
        </span>
      </div>
      {eff.warnings.map((w) => <div key={w} className="warning">{w}</div>)}

      <div className="toolbar">
        <label>Show{" "}
          <select value={show} onChange={(e) => setShow(e.target.value as Show)}>
            <option value="all">All wells</option>
            <option value="amp">Amplified wells</option>
            <option value="sel">Selected wells only</option>
          </select>
        </label>
        <span className="muted small">
          Hover a curve to identify it · click to select (Shift/⌘ adds) · drag to zoom, double-click to reset
        </span>
      </div>

      <div className="grid">
        <div className="card">
          <div className="card-head">
            <h2>Amplification</h2>
            <span className="card-controls">
              <select value={ampData} onChange={(e) => setAmpData(e.target.value as AmpData)} aria-label="Amplification data">
                <option value="bs">Baseline-subtracted</option>
                <option value="fl">Before baseline subtraction</option>
              </select>
              <label><input type="checkbox" checked={logY} onChange={(e) => setLogY(e.target.checked)} /> log</label>
            </span>
          </div>
          <CurveChart x={eff.cycles} series={logY ? logSeries : ampSeries} colors={colors} highlight={highlight}
            logY={logY} zoomKey={ampData}
            hline={ampData === "bs" ? an.threshold : undefined}
            onHlineChange={ampData === "bs" ? (v) => onSettings({ ...settings, threshold: Number(v.toPrecision(3)) }) : undefined}
            xLabel="Cycle" yLabel={ampData === "bs" ? "RFU (baseline-subtracted)" : "RFU"}
            onHover={setHover} onPick={pick} label={wellLabel} />
        </div>
        <div className="card">
          <div className="card-head">
            <h2>Melt curve</h2>
            <span className="card-controls">
              <select value={meltData} onChange={(e) => setMeltData(e.target.value as MeltData)} aria-label="Melt data">
                <option value="deriv">Derivative (−dF/dT)</option>
                <option value="fl">Fluorescence (F)</option>
              </select>
            </span>
          </div>
          <CurveChart x={eff.temps} series={meltData === "deriv" ? an.dmelt : eff.melt} colors={colors} highlight={highlight}
            zoomKey={meltData} xLabel="Temperature (°C)" yLabel={meltData === "deriv" ? "−dF/dT" : "RFU"}
            onHover={setHover} onPick={pick} label={wellLabel} />
        </div>
        <div className="card wide">
          <div className="card-head">
            <h2>Plate (Cq)</h2>
            <span className="muted">
              {hover !== null
                ? [WELLS[hover], named(hover), `Cq ${fmt(an.cq[hover])}`, `E ${fmt(an.efficiency[hover], 3)}`, `Tm ${fmt(an.tm[hover], 1)} °C`].filter(Boolean).join(" · ")
                : "Drag to select wells; their curves are highlighted."}
            </span>
            <button onClick={() => setSel(new Set())} disabled={!sel.size}>Clear selection</button>
          </div>
          <PlateMap selected={sel} onHover={setHover} hovered={hover}
            onSelect={setSel}
            cell={(i) => {
              const x = exclude.has(WELLS[i]) ? " excl-mark" : "";
              return Number.isNaN(an.cq[i]) ? { label: "", className: x.trim() || undefined }
                : { label: an.cq[i].toFixed(1), background: cqColor(an.cq[i], lo, hi), className: "dark" + x };
            }} />
        </div>
        {report.standardCurves.length > 0 && (
          <StandardCurveCard curves={report.standardCurves} runName={run.name}
            onHoverWell={(w) => setHover(w === null ? null : WELLS.indexOf(w))} />
        )}
        {shown.length > 0 && (
          <div className="card wide">
            <div className="card-head"><h2>Selected wells ({shown.length})</h2></div>
            <table>
              <thead><tr><th>Well</th><th>Sample · target</th><th>Cq</th><th>Efficiency</th><th>Tm (°C)</th><th>Amplicon</th>{sq && <th>Quantity</th>}<th>Well factor</th></tr></thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i} className={hover === i ? "hov" : ""} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                    <td>{WELLS[i]}</td><td>{named(i) || "–"}</td><td>{fmt(an.cq[i])}</td><td>{fmt(an.efficiency[i], 3)}</td>
                    <td>{fmt(an.tm[i], 1)}</td><td>{an.amplicon[i] ?? "–"}</td>
                    {sq && <td title={layout[WELLS[i]]?.quantity !== undefined ? "assigned (standard)" : "from the standard curve"}>
                      {layout[WELLS[i]]?.quantity !== undefined ? fmtQty(layout[WELLS[i]].quantity!) : Number.isNaN(sq[i]) ? "–" : fmtQty(sq[i])}</td>}
                    <td>{eff.wellFactors ? eff.wellFactors[i].toFixed(3) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <CorrectionsDialog open={dialog} onClose={() => setDialog(false)} run={run} settings={settings}
        threshold={an.threshold} onChange={onSettings} onApplyAll={onApplyAll} nRuns={nRuns} />
    </section>
  );
}
