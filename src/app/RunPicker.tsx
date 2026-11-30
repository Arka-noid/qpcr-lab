import { useEffect, useRef, useState } from "react";

export interface RunItem {
  name: string;
  hasLayout: boolean;
}

interface Props {
  runs: RunItem[];
  active: number;
  onSelect: (i: number) => void;
  onClose: (i: number) => void;
  onCloseAll: () => void;
}

/** Dropdown of open runs: pick one, close one, or close all. */
export function RunPicker({ runs, active, onSelect, onClose, onCloseAll }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);

  const cur = runs[active];
  return (
    <div className="runpicker" ref={root}>
      <button className="runpicker-btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}
        title={cur.name}>
        <span className="name">{cur.name}</span>
        <span className="count">{active + 1}/{runs.length}</span>
        <span aria-hidden>▾</span>
      </button>
      <button className="icon" onClick={() => onClose(active)} title={`Close ${cur.name}`} aria-label={`Close ${cur.name}`}>×</button>
      {open && (
        <div className="menu" role="listbox" aria-label="Open runs">
          {runs.map((r, i) => (
            <div key={r.name} className={"menu-item" + (i === active ? " active" : "")} role="option" aria-selected={i === active}>
              <button className="pick" onClick={() => { onSelect(i); setOpen(false); }} title={r.name}>
                <span className="name">{r.name}</span>
                {r.hasLayout && <span className="ok" title="Has a plate layout">✓</span>}
              </button>
              <button className="icon" onClick={() => onClose(i)} title={`Close ${r.name}`} aria-label={`Close ${r.name}`}>×</button>
            </div>
          ))}
          <div className="menu-sep" />
          <button className="menu-action" onClick={() => { onCloseAll(); setOpen(false); }}>
            Close all ({runs.length})
          </button>
        </div>
      )}
    </div>
  );
}
