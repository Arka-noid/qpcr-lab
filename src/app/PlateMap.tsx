import { useRef, useState } from "react";
import { N_COLS, ROWS, WELLS, rowCol } from "../core";

export interface Cell {
  label: string;
  background?: string;
  className?: string;
  title?: string;
}

export interface PlateMapProps {
  cell: (i: number) => Cell;
  selected: Set<number>;
  onSelect: (wells: Set<number>) => void;
  onHover: (well: number | null) => void;
  hovered?: number | null;    // e.g. the curve under the pointer in a chart
}

/** 16 x 24 plate. Drag to select a rectangle; Shift/Cmd adds; click a row or column header to select it. */
export function PlateMap({ cell, selected, onSelect, onHover, hovered = null }: PlateMapProps) {
  const drag = useRef<{ anchor: number; end: number; base: Set<number>; remove: boolean; next: Set<number> } | null>(null);
  const [preview, setPreview] = useState<Set<number> | null>(null);
  const combined = (base: Set<number>, wells: Set<number>, remove: boolean) => {
    const next = new Set(base);
    for (const i of wells) {
      if (remove) next.delete(i);
      else next.add(i);
    }
    return next;
  };
  const header = (e: React.MouseEvent, wells: Set<number>) => {
    const toggle = e.ctrlKey || e.metaKey;
    onSelect(toggle || e.shiftKey ? combined(selected, wells, toggle && [...wells].every(i => selected.has(i))) : wells);
  };

  const rect = (a: number, b: number) => {
    const [r0, c0] = rowCol(WELLS[a]), [r1, c1] = rowCol(WELLS[b]);
    const s = new Set<number>();
    for (let r = Math.min(r0, r1); r <= Math.max(r0, r1); r++)
      for (let c = Math.min(c0, c1); c <= Math.max(c0, c1); c++) s.add(r * N_COLS + c);
    return s;
  };

  return (
    <div className="plate" style={{ touchAction: "none" }} onContextMenu={e => { if (e.ctrlKey) e.preventDefault(); }}
      onPointerLeave={() => onHover(null)}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return;
        const id = (e.target as HTMLElement).closest<HTMLElement>("[data-well]")?.dataset.well;
        if (id === undefined) return;
        const anchor = Number(id), toggle = e.ctrlKey || e.metaKey;
        const base = toggle || e.shiftKey ? selected : new Set<number>();
        const remove = toggle && selected.has(anchor);
        const next = combined(base, new Set([anchor]), remove);
        drag.current = { anchor, end: anchor, base, remove, next };
        e.currentTarget.setPointerCapture(e.pointerId);
        setPreview(next);
        e.preventDefault();
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d || !e.isPrimary) return;
        const cell = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-well]");
        if (!cell || !e.currentTarget.contains(cell)) return;
        const end = Number(cell.dataset.well);
        if (d.end === end) return;
        d.end = end;
        d.next = combined(d.base, rect(d.anchor, end), d.remove);
        setPreview(d.next);
      }}
      onPointerUp={e => {
        if (!drag.current || !e.isPrimary) return;
        onSelect(drag.current.next);
        drag.current = null;
        setPreview(null);
      }}
      onLostPointerCapture={() => { drag.current = null; setPreview(null); }}>
      <div className="hdr" onClick={() => onSelect(new Set(WELLS.map((_, i) => i)))} title="Select all">⊞</div>
      {Array.from({ length: N_COLS }, (_, c) => (
        <div key={c} className="hdr" onClick={(e) =>
          header(e, new Set(ROWS.map((_, r) => r * N_COLS + c)))}>{c + 1}</div>
      ))}
      {ROWS.map((r, ri) => [
        <div key={r} className="hdr" onClick={(e) =>
          header(e, new Set(Array.from({ length: N_COLS }, (_, c) => ri * N_COLS + c)))}>{r}</div>,
        ...Array.from({ length: N_COLS }, (_, c) => {
          const i = ri * N_COLS + c, d = cell(i);
          return (
            <div key={i}
              className={"well" + ((preview ?? selected).has(i) ? " sel" : "") + (hovered === i ? " hov" : "") + (d.background ? "" : " empty") + (d.className ? " " + d.className : "")}
              style={d.background ? { background: d.background } : undefined}
              title={d.title ?? WELLS[i]}
              data-well={i} onPointerEnter={() => { if (!drag.current) onHover(i); }}
            >{d.label}</div>
          );
        }),
      ])}
    </div>
  );
}
