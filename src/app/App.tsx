import { useCallback, useMemo, useState } from "react";
import { analyse, readZpcr, WELLS, type Analysis, type Layout, type Run } from "../core";
import { CurveChart } from "./CurveChart";
import { PlateMap } from "./PlateMap";
import { PlateEditor } from "./PlateEditor";
import { Expression } from "./Expression";
import { cqColor } from "./colors";
import { downloadCsv, summaryRows } from "./exportCsv";
import { forgetAllLayouts, loadLayout, saveLayout } from "./storage";

interface Loaded {
  run: Run;
  an: Analysis;
  layout: Layout;
}

type Tab = "results" | "layout" | "expression";

export function App() {
  const [runs, setRuns] = useState<Loaded[]>([]);
  const [active, setActive] = useState(0);
  const [tab, setTab] = useState<Tab>("results");
  const [errors, setErrors] = useState<string[]>([]);
  const [dragOver, setDragOver] = useState(false);

  const addFiles = useCallback(async (files: FileList | File[]) => {
    const errs: string[] = [];
    const loaded: Loaded[] = [];
    for (const f of Array.from(files)) {
      try {
        // The file is read here, in your browser. Nothing is sent anywhere.
        const run = readZpcr(new Uint8Array(await f.arrayBuffer()), f.name);
        loaded.push({ run, an: analyse(run), layout: loadLayout(run.name) });
      } catch (e) {
        errs.push(e instanceof Error ? e.message : `${f.name}: could not be read`);
      }
    }
    setErrors(errs);
    if (loaded.length) {
      setRuns((prev) => {
        const names = new Set(loaded.map((l) => l.run.name));
        const next = [...prev.filter((p) => !names.has(p.run.name)), ...loaded];
        setActive(next.findIndex((p) => p.run.name === loaded[0].run.name));
        return next;
      });
    }
  }, []);

  const setLayout = (i: number) => (layout: Layout) => {
    setRuns((prev) => prev.map((r, k) => (k === i ? { ...r, layout } : r)));
    saveLayout(runs[i].run.name, layout);
  };

  const cur = runs[active];

  return (
    <div
      className={"app" + (dragOver ? " dragover" : "")}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
    >
      <header>
        <h1>qPCR Lab</h1>
        <label className="button primary">
          Open run files
          <input type="file" accept=".zpcr" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
        </label>
        <span className="privacy" title="The page is built without network access, so it cannot send your data anywhere.">
          🔒 Files are read in your browser. Nothing is uploaded.
        </span>
      </header>

      {errors.length > 0 && (
        <div className="errors" role="alert">{errors.map((e) => <div key={e}>{e}</div>)}</div>
      )}

      {!cur ? (
        <div className="empty-state">
          <p><strong>Drop .zpcr run files anywhere on this page</strong>, or use “Open run files”.</p>
          <p className="muted">
            Reads raw run files from Bio-Rad CFX384 instruments (single dye channel), applies the instrument's well
            factors, calls Cq, efficiency and melt peaks, and computes relative gene expression once wells are named.
          </p>
          <p className="muted small">
            Maestro .pcrd files are encrypted and cannot be opened. Not affiliated with or endorsed by Bio-Rad.
            For research use only. Plate layouts you enter are remembered in this browser only{" "}
            (<button className="linklike" onClick={() => alert(`Forgot ${forgetAllLayouts()} saved layout(s).`)}>forget them</button>).
          </p>
        </div>
      ) : (
        <main>
          <nav className="runs">
            {runs.map((r, i) => (
              <button key={r.run.name} className={i === active ? "active" : ""} onClick={() => setActive(i)}>
                {r.run.name}{Object.keys(r.layout).length ? " ✓" : ""}
              </button>
            ))}
          </nav>
          <nav className="tabs" role="tablist">
            {([["results", "Results"], ["layout", "Plate layout"], ["expression", "Gene expression"]] as [Tab, string][]).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>{label}</button>
            ))}
          </nav>
          {tab === "results" && <RunView key={cur.run.name} {...cur} />}
          {tab === "layout" && (
            <PlateEditor key={cur.run.name} runName={cur.run.name} an={cur.an} layout={cur.layout} setLayout={setLayout(active)}
              otherRuns={runs.filter((_, i) => i !== active && Object.keys(runs[i].layout).length).map((r) => ({ name: r.run.name, layout: r.layout }))} />
          )}
          {tab === "expression" && <Expression key={cur.run.name} runName={cur.run.name} an={cur.an} layout={cur.layout} />}
        </main>
      )}
    </div>
  );
}

function RunView({ run, an, layout }: Loaded) {
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [hover, setHover] = useState<number | null>(null);
  const [logY, setLogY] = useState(false);
  const amplified = useMemo(() => Array.from(an.cq).filter((v) => !Number.isNaN(v)), [an]);
  const [lo, hi] = amplified.length ? [Math.min(...amplified), Math.max(...amplified)] : [0, 1];
  const colors = useMemo(() => Array.from(an.cq, (v) => (Number.isNaN(v) ? "#9aa0a6" : cqColor(v, lo, hi))), [an, lo, hi]);
  const highlight = useMemo(() => {
    const h = new Set(sel);
    if (hover !== null) h.add(hover);
    return h;
  }, [sel, hover]);
  const logSeries = useMemo(() => an.bs.map((s) => s.map((v) => Math.max(v, 1))), [an]);
  const shown = [...sel].sort((a, b) => a - b);
  const fmt = (v: number, d = 2) => (Number.isNaN(v) ? "–" : v.toFixed(d));
  const named = (i: number) => { const d = layout[WELLS[i]]; return d ? [d.sample, d.target].filter(Boolean).join(" · ") : ""; };

  return (
    <section className="run">
      <div className="stats">
        <span><b>{amplified.length}</b> of 384 wells amplified</span>
        <span>threshold <b>{an.threshold.toFixed(0)}</b> RFU</span>
        <span>corrections: {run.wellFactors ? "instrument well factors + " : ""}adaptive baseline</span>
        {[...an.ampliconEfficiency].map(([g, e]) => (
          <span key={g} className="chip" title="Mean efficiency of wells with this melt peak (2.0 = 100 %). Reads ~0.05–0.1 low; see README.">
            {g}: E = {e.toFixed(2)}
          </span>
        ))}
        <button onClick={() => downloadCsv(`${run.name}_summary.csv`, summaryRows(run, an, layout))}>Export CSV</button>
      </div>
      {run.warnings.map((w) => <div key={w} className="warning">{w}</div>)}

      <div className="grid">
        <div className="card">
          <div className="card-head">
            <h2>Amplification</h2>
            <label><input type="checkbox" checked={logY} onChange={(e) => setLogY(e.target.checked)} /> log scale</label>
          </div>
          <CurveChart x={run.cycles} series={logY ? logSeries : an.bs} colors={colors} highlight={highlight}
            logY={logY} hline={an.threshold} xLabel="Cycle" yLabel="RFU (baseline-subtracted)" />
        </div>
        <div className="card">
          <div className="card-head"><h2>Melt curve</h2></div>
          <CurveChart x={run.temps} series={an.dmelt} colors={colors} highlight={highlight} xLabel="Temperature (°C)" yLabel="−dF/dT" />
        </div>
        <div className="card wide">
          <div className="card-head">
            <h2>Plate (Cq)</h2>
            <span className="muted">
              {hover !== null
                ? [WELLS[hover], named(hover), `Cq ${fmt(an.cq[hover])}`, `E ${fmt(an.efficiency[hover], 3)}`, `Tm ${fmt(an.tm[hover], 1)} °C`].filter(Boolean).join(" · ")
                : "Drag to select wells; their curves are highlighted."}
            </span>
          </div>
          <PlateMap selected={sel} onHover={setHover}
            onSelect={(s, add) => setSel(add ? new Set([...sel, ...s]) : s)}
            cell={(i) => Number.isNaN(an.cq[i]) ? { label: "" } : { label: an.cq[i].toFixed(1), background: cqColor(an.cq[i], lo, hi), className: "dark" }} />
        </div>
        {shown.length > 0 && (
          <div className="card wide">
            <div className="card-head"><h2>Selected wells ({shown.length})</h2></div>
            <table>
              <thead><tr><th>Well</th><th>Sample · target</th><th>Cq</th><th>Efficiency</th><th>Tm (°C)</th><th>Amplicon</th><th>Well factor</th></tr></thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i}>
                    <td>{WELLS[i]}</td><td>{named(i) || "–"}</td><td>{fmt(an.cq[i])}</td><td>{fmt(an.efficiency[i], 3)}</td>
                    <td>{fmt(an.tm[i], 1)}</td><td>{an.amplicon[i] ?? "–"}</td>
                    <td>{run.wellFactors ? run.wellFactors[i].toFixed(3) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
