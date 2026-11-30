import { useEffect, useRef, useState } from "react";
import { assaysFromCsv, assaysToCsv, learnAssays, mergeAssays, type Analysis, type Assay, type Layout } from "../core";
import { downloadText } from "./storage";

interface Props {
  open: boolean;
  onClose: () => void;
  assays: Assay[];
  setAssays: (a: Assay[]) => void;
  an: Analysis;       // current run, for "add targets from this plate"
  layout: Layout;
}

/**
 * The assay library: one entry per primer pair with its expected melt peak,
 * efficiency and whether it is a reference gene. Used to suggest target names
 * from melt peaks, to check Tm in QC and as defaults in Gene expression.
 */
export function AssayLibraryDialog({ open, onClose, assays, setAssays, an, layout }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) { setMsg(""); d.showModal(); }
    if (!open && d.open) d.close();
  }, [open]);

  const learned = learnAssays(an, layout);
  const update = (i: number, patch: Partial<Assay>) => setAssays(assays.map((a, k) => (k === i ? { ...a, ...patch } : a)));
  const names = assays.map((a) => a.name.trim().toLowerCase());
  const dup = (i: number) => names[i] !== "" && names.indexOf(names[i]) !== i;

  return (
    <dialog ref={ref} className="dialog wide-dialog" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form method="dialog" onSubmit={(e) => e.preventDefault()}>
        <div className="dialog-head">
          <h2>Assay library</h2>
          <span className="muted small">
            One entry per primer pair. Expected Tm suggests target names from melt peaks and is checked in QC; efficiency and
            “reference” are the defaults in Gene expression. Stored in this browser only; export it to share or keep a copy.
          </span>
        </div>

        <div className="lib-scroll">
          {assays.length === 0 ? <p className="hint">No assays yet. Name a plate and add its targets, import a CSV, or add one by hand.</p> : (
            <table className="lib">
              <thead><tr><th>Target / gene</th><th>Tm (°C)</th><th>Efficiency</th><th>Reference</th><th></th></tr></thead>
              <tbody>
                {assays.map((a, i) => (
                  <tr key={i}>
                    <td><TextCell value={a.name} onCommit={(v) => update(i, { name: v })} label="Name" bad={!a.name.trim() || dup(i)}
                      title={dup(i) ? "Another entry has this name" : undefined} /></td>
                    <td><NumCell value={a.tm} onCommit={(v) => update(i, { tm: v })} label={`${a.name} Tm`} min={40} max={99} /></td>
                    <td><NumCell value={a.efficiency} onCommit={(v) => update(i, { efficiency: v })} label={`${a.name} efficiency`} min={1} max={2.5}
                      placeholder="2.00" /></td>
                    <td className="center"><input type="checkbox" checked={a.reference} aria-label={`${a.name} is a reference gene`}
                      onChange={(e) => update(i, { reference: e.target.checked })} /></td>
                    <td><button type="button" className="icon" aria-label={`Remove ${a.name}`} title="Remove"
                      onClick={() => setAssays(assays.filter((_, k) => k !== i))}>×</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="btns">
          <button type="button" onClick={() => setAssays([...assays, { name: "", tm: null, efficiency: null, reference: false }])}>+ Add assay</button>
          <button type="button" disabled={!learned.length}
            title={learned.length ? learned.map((a) => `${a.name}: Tm ${a.tm ?? "–"} °C, E ${a.efficiency ?? "–"} (${a.n} wells)`).join("\n")
              : "Name the wells' targets first (Plate layout)"}
            onClick={() => {
              setAssays(mergeAssays(assays, learned));
              setMsg(`Added or updated ${learned.length} target(s) from this plate: ${learned.map((a) => a.name).join(", ")}.`);
            }}>
            Add targets from this plate ({learned.length})
          </button>
          <label className="button">Import CSV…
            <input type="file" accept=".csv,.txt,.tsv" hidden onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              try {
                const add = assaysFromCsv(await file.text());
                setAssays(mergeAssays(assays, add));
                setMsg(`Imported ${add.length} assay(s) from ${file.name}.`);
              } catch (err) { setMsg(err instanceof Error ? err.message : "Could not read that file."); }
            }} /></label>
          <button type="button" disabled={!assays.length} onClick={() => downloadText("assay_library.csv", assaysToCsv(assays))}>Export CSV</button>
        </div>
        <p className="hint">
          “Add targets from this plate” takes the median Tm and mean efficiency of each named target's amplified wells
          (curve efficiency reads ~0.05–0.1 low; a standard-curve value is better). CSV columns: name, tm_C, efficiency, reference.
        </p>
        {msg && <p className="hint ok">{msg}</p>}

        <div className="dialog-foot">
          <button type="button" disabled={!assays.length}
            onClick={() => { if (confirm(`Remove all ${assays.length} assays from the library?`)) setAssays([]); }}>Clear library</button>
          <button type="button" className="primary" onClick={onClose}>Close</button>
        </div>
      </form>
    </dialog>
  );
}

/** Text input that commits on blur or Enter. */
function TextCell({ value, onCommit, label, bad, title }: { value: string; onCommit: (v: string) => void; label: string; bad?: boolean; title?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft.trim() !== value) onCommit(draft.trim()); };
  return (
    <input className={"cell" + (bad ? " bad" : "")} value={draft} aria-label={label} title={title} placeholder="e.g. GAPDH"
      onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
  );
}

/** Number input that commits on blur or Enter; empty = no value. */
function NumCell({ value, onCommit, label, min, max, placeholder }: {
  value: number | null; onCommit: (v: number | null) => void; label: string; min: number; max: number; placeholder?: string;
}) {
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  useEffect(() => setDraft(value === null ? "" : String(value)), [value]);
  const commit = () => {
    const t = draft.trim().replace(",", ".");
    const v = t === "" ? null : Number(t);
    if (v === null || (Number.isFinite(v) && v >= min && v <= max)) { if (v !== value) onCommit(v); }
    else setDraft(value === null ? "" : String(value));
  };
  return (
    <input className="cell num-cell" inputMode="decimal" value={draft} aria-label={label} placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
  );
}
