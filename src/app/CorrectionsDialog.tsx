import { useEffect, useRef, useState } from "react";
import type { Run } from "../core";
import { clampBaseline, DEFAULT_SETTINGS, type BaselineSettings, type CorrectionSettings } from "./settings";

interface Props {
  open: boolean;
  onClose: () => void;
  run: Run;                  // the original file (knows whether well factors exist)
  settings: CorrectionSettings;
  threshold: number;         // threshold in use now
  onChange: (s: CorrectionSettings) => void;
  onApplyAll: () => void;
  nRuns: number;
}

/** Correction settings for one run. Changes apply immediately. */
export function CorrectionsDialog({ open, onClose, run, settings, threshold, onChange, onApplyAll, nRuns }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(String(Math.round(threshold)));

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => setDraft(String(Math.round(threshold))), [threshold]);

  const manual = settings.threshold !== null;
  const b = settings.baseline;
  const setB = (patch: Partial<BaselineSettings>) =>
    onChange({ ...settings, baseline: clampBaseline({ ...b, ...patch }, run.cycles.length) });
  const commitDraft = () => {
    const v = Number(draft);
    if (Number.isFinite(v) && v > 0) onChange({ ...settings, threshold: v });
    else setDraft(String(Math.round(threshold)));
  };

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form method="dialog" onSubmit={(e) => { e.preventDefault(); commitDraft(); }}>
        <div className="dialog-head">
          <h2>Corrections</h2>
          <span className="muted small" title={run.name}>{run.name}</span>
        </div>

        <fieldset>
          <legend>Well-to-well correction</legend>
          <label className="opt">
            <input type="checkbox" checked={settings.wellFactors && !!run.wellFactors} disabled={!run.wellFactors}
              onChange={(e) => onChange({ ...settings, wellFactors: e.target.checked })} />
            Apply instrument well factors
          </label>
          <p className="hint">
            {run.wellFactors
              ? "Factory calibration stored in the run file. Changes absolute RFU; Cq moves by ~0.001 cycle."
              : "This file has no usable well factors; raw signal is used."}
          </p>
        </fieldset>

        <fieldset>
          <legend>Threshold</legend>
          <label className="opt">
            <input type="radio" name="thr" checked={!manual} onChange={() => onChange({ ...settings, threshold: null })} />
            Automatic: 10 × median baseline noise{!manual && <> (<b>{threshold.toFixed(0)}</b> RFU)</>}
          </label>
          <label className="opt">
            <input type="radio" name="thr" checked={manual}
              onChange={() => onChange({ ...settings, threshold: Math.round(threshold) })} />
            Manual
            <input type="number" min={1} step="any" value={draft} disabled={!manual} className="num"
              onChange={(e) => setDraft(e.target.value)} onBlur={commitDraft} aria-label="Manual threshold (RFU)" />
            RFU
          </label>
          <p className="hint">You can also drag the red line on the amplification plot.</p>
        </fieldset>

        <fieldset>
          <legend>Baseline</legend>
          <label className="opt">
            <input type="radio" name="bl" checked={b.baseline === "adaptive"} onChange={() => setB({ baseline: "adaptive" })} />
            Adaptive (recommended)
          </label>
          <div className={"sub" + (b.baseline === "adaptive" ? "" : " off")}>
            Fit <NumField value={b.span} onCommit={(v) => setB({ span: v })} disabled={b.baseline !== "adaptive"} label="Window length (cycles)" /> cycles
            ending <NumField value={b.gap} onCommit={(v) => setB({ gap: v })} disabled={b.baseline !== "adaptive"} label="Gap before Cq (cycles)" /> cycles
            before each well's Cq, no earlier than cycle <NumField value={b.first} onCommit={(v) => setB({ first: v })} disabled={b.baseline !== "adaptive"} label="Earliest baseline cycle" />.
          </div>
          <label className="opt">
            <input type="radio" name="bl" checked={b.baseline === "fixed"} onChange={() => setB({ baseline: "fixed" })} />
            Fixed window, same for every well
          </label>
          <div className={"sub" + (b.baseline === "fixed" ? "" : " off")}>
            Cycles <NumField value={b.first} onCommit={(v) => setB({ first: v })} disabled={b.baseline !== "fixed"} label="Baseline start cycle" />
            {" "}to <NumField value={b.last} onCommit={(v) => setB({ last: v })} disabled={b.baseline !== "fixed"} label="Baseline end cycle" />
            {b.baseline === "fixed" && (
              <p className="hint warn-text">
                The background drifts upward and levels off, so one early window can leave late curves below zero
                and push Cq later (about a cycle on drifting test data).
              </p>
            )}
          </div>
          <p className="hint">
            A straight line is fitted to the window and subtracted. Cq is only searched after cycle {b.last}
            {b.baseline === "adaptive" && <> (end of the first-pass window, <NumField value={b.last} onCommit={(v) => setB({ last: v })} label="First-pass window end" />)</>}.
          </p>
        </fieldset>

        <fieldset>
          <legend>Amplification call</legend>
          <label className="opt">
            Amplified only if the final RFU is at least
            <NumField value={b.minRise} onCommit={(v) => setB({ minRise: v })} step="any" label="Minimum rise (× threshold)" /> × threshold
          </label>
          <p className="hint">Rejects flat wells that drift just over the threshold late in the run.</p>
        </fieldset>

        <div className="dialog-foot">
          <button type="button" onClick={() => onChange(DEFAULT_SETTINGS)}>Reset to defaults</button>
          {nRuns > 1 && <button type="button" onClick={onApplyAll}>Apply to all {nRuns} open runs</button>}
          <button type="button" className="primary" onClick={onClose}>Close</button>
        </div>
      </form>
    </dialog>
  );
}

/** Small number input that commits on Enter or blur (so typing "1" on the way to "12" does not re-analyse). */
function NumField({ value, onCommit, disabled, label, step = 1 }: {
  value: number; onCommit: (v: number) => void; disabled?: boolean; label: string; step?: number | "any";
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const v = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(v) && v !== value) onCommit(v);
    setDraft(String(value)); // the parent may clamp; its new value arrives via the effect above
  };
  return (
    <input type="number" className="num small-num" value={draft} step={step} disabled={disabled} aria-label={label} title={label}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
  );
}
