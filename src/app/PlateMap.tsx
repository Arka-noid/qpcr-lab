import { useRef } from "react";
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
  onSelect: (wells: Set<number>, additive: boolean) => void;
  onHover: (well: number | null) => void;
  hovered?: number | null;    // e.g. the curve under the pointer in a chart
}

/** 16 x 24 plate. Drag to select a rectangle; Shift/Cmd adds; click a row or column header to select it. */
export function PlateMap({ cell, selected, onSelect, onHover, hovered = null }: PlateMapProps) {
  const drag = useRef<{ anchor: number; additive: boolean } | null>(null);

  const rect = (a: number, b: number) => {
    const [r0, c0] = rowCol(WELLS[a]), [r1, c1] = rowCol(WELLS[b]);
    const s = new Set<number>();
    for (let r = Math.min(r0, r1); r <= Math.max(r0, r1); r++)
      for (let c = Math.min(c0, c1); c <= Math.max(c0, c1); c++) s.add(r * N_COLS + c);
    return s;
  };

  return (
    <div className="plate" onMouseLeave={() => onHover(null)} onMouseUp={() => (drag.current = null)}>
      <div className="hdr" onClick={() => onSelect(new Set(WELLS.map((_, i) => i)), false)} title="Select all">⊞</div>
      {Array.from({ length: N_COLS }, (_, c) => (
        <div key={c} className="hdr" onClick={(e) =>
          onSelect(new Set(ROWS.map((_, r) => r * N_COLS + c)), e.shiftKey || e.metaKey || e.ctrlKey)}>{c + 1}</div>
      ))}
      {ROWS.map((r, ri) => [
        <div key={r} className="hdr" onClick={(e) =>
          onSelect(new Set(Array.from({ length: N_COLS }, (_, c) => ri * N_COLS + c)), e.shiftKey || e.metaKey || e.ctrlKey)}>{r}</div>,
        ...Array.from({ length: N_COLS }, (_, c) => {
          const i = ri * N_COLS + c, d = cell(i);
          return (
            <div key={i}
              className={"well" + (selected.has(i) ? " sel" : "") + (hovered === i ? " hov" : "") + (d.background ? "" : " empty") + (d.className ? " " + d.className : "")}
              style={d.background ? { background: d.background } : undefined}
              title={d.title ?? WELLS[i]}
              onMouseDown={(e) => {
                drag.current = { anchor: i, additive: e.shiftKey || e.metaKey || e.ctrlKey };
                onSelect(new Set([i]), drag.current.additive);
                e.preventDefault();
              }}
              onMouseEnter={() => {
                onHover(i);
                if (drag.current) onSelect(rect(drag.current.anchor, i), drag.current.additive);
              }}
            >{d.label}</div>
          );
        }),
      ])}
    </div>
  );
}
