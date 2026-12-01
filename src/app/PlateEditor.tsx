import { useEffect, useMemo, useRef, useState } from "react";
import {
  WELLS, WELL_TYPES, applyDilutionSeries, applyToWells, clearWells, compact, layoutFromCsv, layoutToCsv, pasteGrid, conditionOf,
  matchAssays, referenceGeneSuggestions,
  type Analysis, type Assay, type Layout, type WellType,
} from "../core";
import { PlateMap } from "./PlateMap";
import { targetColors } from "./colors";
import { downloadText, savedVocabulary } from "./storage";
import { AssayLibraryDialog } from "./AssayLibraryDialog";
import { StructureCard } from "./StructureCard";

interface Props {
  runName: string;
  an: Analysis;
  layout: Layout;
  setLayout: (l: Layout) => void;
  otherRuns: { name: string; layout: Layout }[];
  assays: Assay[];
  setAssays: (a: Assay[]) => void;
}

export function PlateEditor({ runName, an, layout, setLayout, otherRuns, assays, setAssays }: Props) {
  const [libOpen, setLibOpen] = useState(false);
  const vocab = useMemo(savedVocabulary, []);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [hover, setHover] = useState<number | null>(null);
  const [f, setF] = useState({ sample: "", target: "", condition: "", type: "" as WellType });
  const [num, setNum] = useState({ replicates: 3, start: 1, order: "row" as "row" | "col" });
  const [groupSamples, setGroupSamples] = useState(false);
  const [pasteField, setPasteField] = useState<"sample" | "target" | "condition">("sample");
  const [msg, setMsg] = useState("");
  const [dil, setDil] = useState({ start: "1e5", factor: "10", replicates: "3" });
  const dilOk = Number(dil.start) > 0 && Number(dil.factor) > 1 && Number(dil.replicates) >= 1;
  const history = useRef<Layout[]>([]);

  const change = (next: Layout) => {
    history.current.push(layout);
    if (history.current.length > 100) history.current.shift();
    setLayout(compact(next));
  };
  const undo = () => { const prev = history.current.pop(); if (prev) setLayout(prev); };
  const selWells = () => [...sel].map((i) => WELLS[i]);

  const apply = () => {
    if (!sel.size || (!f.sample && !f.target && !f.condition && !f.type)) return;
    const r = applyToWells(layout, selWells(), f, { ...num, groupSamples: groupSamples && !!f.target });
    change(r.layout);
    if (!groupSamples && r.next !== num.start) setNum({ ...num, start: r.next });
  };
  const clear = () => { if (sel.size) change(clearWells(layout, selWells())); };

  // show the shared value of the selection in the form (blank when mixed)
  const select = (s: Set<number>) => {
    setSel(s);
    setGroupSamples(false);
    const ws = [...s].map((i) => layout[WELLS[i]]);
    const shared = (k: "sample" | "target" | "condition" | "type") => {
      const v = new Set(ws.map((d) => d?.[k] ?? ""));
      return v.size === 1 ? [...v][0] : "";
    };
    setF({ sample: shared("sample"), target: shared("target"), condition: shared("condition"), type: shared("type") as WellType });
  };

  // keyboard: Cmd/Ctrl+Z undo, Delete clears, Esc deselects; paste an Excel grid
  useEffect(() => {
    const inField = (t: EventTarget | null) => t instanceof HTMLElement && t.matches("input, select, textarea");
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "z" && !inField(e.target)) { e.preventDefault(); undo(); }
      else if ((e.key === "Delete" || e.key === "Backspace") && !inField(e.target)) { e.preventDefault(); clear(); }
      else if (e.key === "Escape") setSel(new Set());
    };
    const onPaste = (e: ClipboardEvent) => {
      if (inField(e.target)) return;
      const text = e.clipboardData?.getData("text/plain");
      if (!text?.trim()) return;
      e.preventDefault();
      const first = sel.size ? WELLS[Math.min(...sel)] : "A1";
      change(pasteGrid(layout, text, topLeft(sel) ?? first, pasteField));
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("paste", onPaste); };
  });

  const colors = useMemo(() => targetColors(layout), [layout]);
  const uniq = (k: "sample" | "target" | "condition") =>
    [...new Set(Object.values(layout).map((d) => (k === "condition" ? conditionOf(d) : d[k])).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  // suggestions: this plate's names first, then names saved with other runs, the assay library and common reference genes
  const suggestions = (k: "sample" | "target" | "condition") => {
    const extra = k === "target" ? [...vocab.target, ...assays.map((a) => a.name), ...referenceGeneSuggestions()] : vocab[k];
    return [...new Set([...uniq(k), ...extra.filter(Boolean)])];
  };
  const targetSuggestions = suggestions("target");

  // melt peak of the selected amplified wells, and library assays that melt there
  const selTm = useMemo(() => {
    const tms = [...sel].map((i) => an.tm[i]).filter((v) => !Number.isNaN(v)).sort((a, b) => a - b);
    if (!tms.length) return null;
    const k = tms.length >> 1, med = tms.length % 2 ? tms[k] : (tms[k - 1] + tms[k]) / 2;
    const mixed = tms[tms.length - 1] - tms[0] > 1;
    return { med, lo: tms[0], hi: tms[tms.length - 1], n: tms.length, mixed, matches: mixed ? [] : matchAssays(med, assays) };
  }, [sel, an, assays]);

  const checks = useMemo(() => {
    const ntcAmp = WELLS.filter((w, i) => ["NTC", "NRT", "Empty"].includes(layout[w]?.type ?? "") && !Number.isNaN(an.cq[i]));
    const unkFlat = WELLS.filter((w, i) => layout[w]?.target && ["", "Unknown"].includes(layout[w]?.type ?? "") && Number.isNaN(an.cq[i]));
    const unnamed = WELLS.filter((w, i) => !Number.isNaN(an.cq[i]) && !layout[w]?.target);
    return [
      { wells: ntcAmp, text: "control or empty well(s) amplified", bad: true },
      { wells: unkFlat, text: "sample well(s) with no amplification", bad: false },
      { wells: unnamed, text: "amplified well(s) without a target", bad: false },
    ].filter((c) => c.wells.length);
  }, [layout, an]);

  const selectWells = (ws: string[]) => select(new Set(ws.map((w) => WELLS.indexOf(w))));
  const flagged = new Set(checks.find((c) => c.bad)?.wells ?? []);
  const h = hover !== null ? WELLS[hover] : null;
  const hd = h ? layout[h] : undefined;

  return (
    <div className="editor">
      <div className="card">
        <PlateMap
          selected={sel}
          onSelect={(s, add) => select(add ? new Set([...sel, ...s]) : s)}
          onHover={setHover}
          cell={(i) => {
            const d = layout[WELLS[i]];
            const cls = [d?.type ? "t-" + d.type.replace(/\s/g, "") : "", flagged.has(WELLS[i]) ? "flag" : "", Number.isNaN(an.cq[i]) ? "unamp" : ""].join(" ");
            return {
              label: d?.sample || (d?.type === "Standard" && d.quantity ? fmtQty(d.quantity) : d?.type === "NTC" || d?.type === "NRT" ? d.type : ""),
              background: d?.target ? colors.get(d.target) : d ? "var(--named)" : undefined,
              className: cls,
            };
          }}
        />
        <div className="hoverline muted">
          {h
            ? [h, hd?.sample && `sample ${hd.sample}`, hd?.target && `target ${hd.target}`, hd?.condition && `condition ${hd.condition}`,
               hd?.type, hd?.quantity !== undefined && `quantity ${fmtQty(hd.quantity)}`, Number.isNaN(an.cq[hover!]) ? "no amplification" : `Cq ${an.cq[hover!].toFixed(2)}`].filter(Boolean).join(" · ")
            : "Drag across wells to select. Shift/Cmd adds. Click a row letter or column number to select it."}
        </div>
      </div>

      <aside className="side">
        <div className="card">
          <h2>Assign to {sel.size} selected well{sel.size === 1 ? "" : "s"}</h2>
          <form onSubmit={(e) => { e.preventDefault(); apply(); }}>
            <label>Sample <span className="muted">(# = auto-number)</span>
              <input value={f.sample} list="dl-sample" onChange={(e) => setF({ ...f, sample: e.target.value })} /></label>
            <label>Target / gene
              <input value={f.target} list="dl-target" onChange={(e) => setF({ ...f, target: e.target.value })} /></label>
            {selTm && (
              <div className="tm-hint">
                {selTm.mixed
                  ? <span className="warn-text">Mixed melt peaks {selTm.lo.toFixed(1)}–{selTm.hi.toFixed(1)} °C in the selection</span>
                  : <span>Selection melts at <b>{selTm.med.toFixed(1)} °C</b> ({selTm.n} amplified well{selTm.n === 1 ? "" : "s"})</span>}
                {selTm.matches.length > 0 && (
                  <span className="matches">
                    {selTm.matches.length === 1 ? "matches" : "could be"}{" "}
                    {selTm.matches.map((m) => (
                      <button key={m.assay.name} type="button" className="suggest" onClick={() => setF({ ...f, target: m.assay.name })}
                        title={`Library Tm ${m.assay.tm} °C; click to use this name`}>
                        {m.assay.name} <span className="muted">{m.delta >= 0 ? "+" : "−"}{Math.abs(m.delta).toFixed(1)}</span>
                      </button>
                    ))}
                  </span>
                )}
                {!selTm.mixed && !selTm.matches.length && (assays.length
                  ? <span className="muted"> · no library assay within 1 °C</span>
                  : <span className="muted"> · add assays to the <button type="button" className="linklike" onClick={() => setLibOpen(true)}>library</button> to get name suggestions</span>)}
              </div>
            )}
            <label>Condition <span className="muted">(groups biological replicates)</span>
              <input value={f.condition} list="dl-condition" onChange={(e) => setF({ ...f, condition: e.target.value })} /></label>
            <div className="row2">
              <label>Type
                <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as WellType })}>
                  <option value="">(keep)</option>
                  {WELL_TYPES.map((t) => <option key={t}>{t}</option>)}
                </select></label>
              <label>Replicates per sample
                <input type="number" min={1} value={num.replicates} onChange={(e) => { setNum({ ...num, replicates: Number(e.target.value) }); setGroupSamples(!!f.target); }} /></label>
            </div>
            <div className="row2">
              <label>Start number
                <input type="number" value={num.start} onChange={(e) => setNum({ ...num, start: Number(e.target.value) })} /></label>
              <label>Fill order
                <select value={num.order} onChange={(e) => { setNum({ ...num, order: e.target.value as "row" | "col" }); setGroupSamples(!!f.target); }}>
                  <option value="row">Across rows</option><option value="col">Down columns</option>
                </select></label>
            </div>
            {f.target && <label><input type="checkbox" checked={groupSamples}
              onChange={(e) => setGroupSamples(e.target.checked)} /> Assign one numbered sample per replicate group</label>}
            {groupSamples && f.target && <p className="hint">Apply replaces sample names in the selected wells. Leave Sample blank to use Sample {num.start}, Sample {num.start + 1}, …</p>}
            <div className="btns">
              <button type="submit" className="primary">Apply</button>
              <button type="button" onClick={clear}>Clear wells</button>
              <button type="button" onClick={undo}>Undo</button>
            </div>
            <p className="hint">Empty fields are left unchanged. Enter applies. Paste a grid copied from Excel to fill from the
              top-left selected well into{" "}
              <select value={pasteField} onChange={(e) => setPasteField(e.target.value as typeof pasteField)}>
                <option value="sample">Sample</option><option value="target">Target</option><option value="condition">Condition</option>
              </select>.</p>
          </form>
          <details className="dilution">
            <summary>Standards: dilution series</summary>
            <div className="row2">
              <label>First (highest) quantity
                <input value={dil.start} onChange={(e) => setDil({ ...dil, start: e.target.value })} placeholder="e.g. 1e5" /></label>
              <label>Dilution factor
                <input value={dil.factor} onChange={(e) => setDil({ ...dil, factor: e.target.value })} placeholder="10" /></label>
            </div>
            <div className="row2">
              <label>Replicates per level
                <input type="number" min={1} value={dil.replicates} onChange={(e) => setDil({ ...dil, replicates: e.target.value })} /></label>
              <label>Fill order
                <select value={num.order} onChange={(e) => { setNum({ ...num, order: e.target.value as "row" | "col" }); setGroupSamples(!!f.target); }}>
                  <option value="row">Across rows</option><option value="col">Down columns</option>
                </select></label>
            </div>
            <div className="btns">
              <button type="button" disabled={!sel.size || !dilOk} onClick={() => {
                change(applyDilutionSeries(layout, selWells(), { start: Number(dil.start), factor: Number(dil.factor), replicates: Number(dil.replicates), order: num.order }));
                setMsg(`Marked ${sel.size} wells as a ${dil.factor}-fold dilution series from ${dil.start}.`);
              }}>Mark {sel.size} selected as standards</button>
            </div>
            <p className="hint">Sets type Standard and a quantity per level (first, first ÷ factor, …), in fill order. Give the standards
              their target as usual; the Results tab then shows the standard curve, efficiency and quantities.</p>
          </details>
          <datalist id="dl-sample">{suggestions("sample").map((v) => <option key={v} value={v} />)}</datalist>
          <datalist id="dl-target">{targetSuggestions.map((v) => <option key={v} value={v} />)}</datalist>
          <datalist id="dl-condition">{suggestions("condition").map((v) => <option key={v} value={v} />)}</datalist>
        </div>

        <StructureCard an={an} layout={layout} assays={assays} onApply={change} onSelectWells={selectWells}
          onOpenLibrary={() => setLibOpen(true)} />

        <div className="card">
          <h2>Layout file</h2>
          <div className="btns">
            <label className="button">Import CSV…
              <input type="file" accept=".csv,.txt,.tsv" hidden onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                try {
                  const r = layoutFromCsv(await file.text());
                  change(r.layout);
                  setMsg(`Imported ${r.wells} wells from ${file.name}` + (r.skipped ? ` (${r.skipped} rows skipped)` : ""));
                } catch (err) { setMsg(err instanceof Error ? err.message : "Could not read that file."); }
              }} /></label>
            <button onClick={() => downloadText(`${runName}_layout.csv`, layoutToCsv(layout))}>Export CSV</button>
          </div>
          {otherRuns.length > 0 && (
            <div className="btns">
              <select id="copy-from" defaultValue="">
                <option value="" disabled>Copy layout from…</option>
                {otherRuns.map((o) => <option key={o.name} value={o.name}>{o.name} ({Object.keys(o.layout).length} wells)</option>)}
              </select>
              <button onClick={() => {
                const name = (document.getElementById("copy-from") as HTMLSelectElement).value;
                const src = otherRuns.find((o) => o.name === name);
                if (!src) return;
                if (Object.keys(layout).length && !confirm(`Replace this plate's layout with the one from ${name}?`)) return;
                change(src.layout);
                setMsg(`Copied layout from ${name}`);
              }}>Copy</button>
            </div>
          )}
          <p className="hint">Accepts this app's CSV, the earlier Python editor's files, and Maestro exports with Well / Sample /
            Target / Content columns. Layouts are remembered in this browser only.</p>
          {msg && <p className="hint ok">{msg}</p>}
        </div>

        <div className="card">
          <div className="card-head">
            <h2>Targets</h2>
            <button type="button" onClick={() => setLibOpen(true)} title="Expected Tm, efficiency and reference genes per primer pair">
              Assay library… {assays.length > 0 && <span className="muted">({assays.length})</span>}
            </button>
          </div>
          <Legend items={uniq("target")} count={(v) => WELLS.filter((w) => layout[w]?.target === v)} color={(v) => colors.get(v)} onPick={selectWells} />
          <h2 className="mt">Conditions</h2>
          <Legend items={uniq("condition")} count={(v) => WELLS.filter((w) => layout[w] && conditionOf(layout[w]) === v)} onPick={selectWells} />
        </div>

        <div className="card">
          <h2>Checks</h2>
          {checks.length === 0 ? <p className="hint">Nothing to flag.</p> : checks.map((c) => (
            <button key={c.text} className={"check" + (c.bad ? " bad" : "")} onClick={() => selectWells(c.wells)} title={c.wells.join(", ")}>
              {c.wells.length} {c.text}
            </button>
          ))}
        </div>
      </aside>
      <AssayLibraryDialog open={libOpen} onClose={() => setLibOpen(false)} assays={assays} setAssays={setAssays} an={an} layout={layout} />
    </div>
  );
}

function Legend({ items, count, color, onPick }: {
  items: string[]; count: (v: string) => string[]; color?: (v: string) => string | undefined; onPick: (wells: string[]) => void;
}) {
  if (!items.length) return <p className="hint">None yet.</p>;
  return (
    <div className="legend">
      {items.map((v) => {
        const ws = count(v);
        return (
          <button key={v} onClick={() => onPick(ws)} title="Select these wells">
            {color && <span className="sw" style={{ background: color(v) }} />}
            <span>{v}</span><span className="n">{ws.length}</span>
          </button>
        );
      })}
    </div>
  );
}

function topLeft(sel: Set<number>): string | null {
  if (!sel.size) return null;
  const rc = [...sel].map((i) => [Math.floor(i / 24), i % 24]);
  return WELLS[Math.min(...rc.map((x) => x[0])) * 24 + Math.min(...rc.map((x) => x[1]))];
}

/** Quantity in a short form: 100000 -> 1e5, 0.5 -> 0.5. */
export function fmtQty(q: number): string {
  if (q >= 1e4 || q < 1e-2) return q.toExponential(1).replace(".0e", "e").replace("e+", "e");
  return String(Number(q.toPrecision(3)));
}
