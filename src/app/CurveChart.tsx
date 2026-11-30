// Fast canvas chart for hundreds of curves. No external charting library:
// fewer dependencies, and nothing that could ever phone home.
//
// Two stacked canvases: the base one draws axes and curves (redrawn only when
// data, highlight or zoom change); the overlay draws the crosshair, zoom box
// and threshold line on every pointer move and receives all pointer events.
//
// Interactions: hover = nearest curve (tooltip + onHover), click = pick curve
// (Shift/Cmd adds), drag = box zoom, double-click = reset zoom, drag the
// threshold line (when onHlineChange is given) = set a manual threshold.

import { useEffect, useRef, useState } from "react";

export interface CurveChartProps {
  x: number[];
  series: ArrayLike<number>[];
  colors: string[];           // per series; "" = hidden
  highlight: Set<number>;     // series drawn bold on top
  logY?: boolean;
  hline?: number;             // e.g. threshold
  onHlineChange?: (v: number) => void; // makes the line draggable
  hlineLabel?: string;
  xLabel: string;
  yLabel: string;
  height?: number;
  onHover?: (i: number | null) => void;
  onPick?: (i: number, additive: boolean) => void;
  label?: (i: number) => string;
  zoomKey?: string;           // zoom resets when this changes
}

interface Zoom { x0: number; x1: number; y0: number; y1: number } // y in transformed units
interface Geom {
  w: number; h: number; x0: number; x1: number; y0: number; y1: number; logY: boolean;
}

const PAD = { l: 56, r: 12, t: 10, b: 36 };
const HIT_PX = 8;
const GRAB_PX = 5;

const tfOf = (logY: boolean) => (v: number) => (logY ? Math.log10(Math.max(v, 1)) : v);
const pxOf = (g: Geom) => (v: number) => PAD.l + ((v - g.x0) / (g.x1 - g.x0)) * (g.w - PAD.l - PAD.r);
const pyT = (g: Geom) => (t: number) => g.h - PAD.b - ((t - g.y0) / (g.y1 - g.y0)) * (g.h - PAD.t - PAD.b);
const invX = (g: Geom, p: number) => g.x0 + ((p - PAD.l) / (g.w - PAD.l - PAD.r)) * (g.x1 - g.x0);
const invT = (g: Geom, p: number) => g.y0 + ((g.h - PAD.b - p) / (g.h - PAD.t - PAD.b)) * (g.y1 - g.y0);
const tToV = (g: Geom, t: number) => (g.logY ? 10 ** t : t);
const inPlot = (g: Geom, mx: number, my: number) =>
  mx >= PAD.l && mx <= g.w - PAD.r && my >= PAD.t && my <= g.h - PAD.b;

export function CurveChart(props: CurveChartProps) {
  // callbacks (onHover, onPick, onHlineChange) are read through `latest` in the pointer handlers
  const { x, series, colors, highlight, logY = false, hline, xLabel, yLabel, height = 300, label, zoomKey } = props;
  const base = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const geom = useRef<Geom | null>(null);
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const [tip, setTip] = useState<{ i: number; left: number; top: number } | null>(null);
  // pointer state, kept in refs so pointer moves do not re-render
  const ptr = useRef<{ mx: number; my: number } | null>(null);
  const drag = useRef<{ mode: "box" | "thr"; sx: number; sy: number; moved: boolean } | null>(null);
  const thrPreview = useRef<number | null>(null);
  const hovered = useRef<number | null>(null);
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => setZoom(null), [zoomKey, logY]);

  // ---- base layer ----
  useEffect(() => {
    const canvas = base.current;
    if (!canvas) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth, h = height;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const css = getComputedStyle(canvas);
      const ink = css.getPropertyValue("--muted").trim() || "#888";
      const line = css.getPropertyValue("--line").trim() || "#ddd";
      const tf = tfOf(logY);

      let g: Geom;
      if (zoom) g = { w, h, ...zoom, logY };
      else {
        let ymin = Infinity, ymax = -Infinity;
        series.forEach((s, i) => {
          if (!colors[i]) return;
          for (let k = 0; k < s.length; k++) { const v = tf(s[k]); if (v < ymin) ymin = v; if (v > ymax) ymax = v; }
        });
        if (hline !== undefined && Number.isFinite(ymin)) { ymin = Math.min(ymin, tf(hline)); ymax = Math.max(ymax, tf(hline)); }
        if (!Number.isFinite(ymin)) { ymin = 0; ymax = 1; }
        if (logY) ymin = Math.max(ymin, 0.7);
        const span = ymax - ymin || 1;
        g = { w, h, x0: x[0], x1: x[x.length - 1], y0: ymin - span * 0.03, y1: ymax + span * 0.03, logY };
      }
      geom.current = g;
      const px = pxOf(g), pt = pyT(g), py = (v: number) => pt(tf(v));

      // axes and ticks
      ctx.strokeStyle = line; ctx.fillStyle = ink; ctx.lineWidth = 1;
      ctx.font = "11px system-ui, sans-serif";
      ctx.beginPath(); ctx.moveTo(PAD.l, PAD.t); ctx.lineTo(PAD.l, h - PAD.b); ctx.lineTo(w - PAD.r, h - PAD.b); ctx.stroke();
      ctx.textAlign = "center";
      for (const t of niceTicks(g.x0, g.x1, 8)) ctx.fillText(String(t), px(t), h - PAD.b + 14);
      ctx.fillText(xLabel, (PAD.l + w - PAD.r) / 2, h - 4);
      ctx.textAlign = "right";
      const yt = logY ? logTicks(g.y0, g.y1) : niceTicks(g.y0, g.y1, 6);
      for (const t of yt) {
        const yy = py(t);
        ctx.fillText(fmtTick(t), PAD.l - 6, yy + 4);
        ctx.strokeStyle = line; ctx.globalAlpha = 0.5;
        ctx.beginPath(); ctx.moveTo(PAD.l, yy); ctx.lineTo(w - PAD.r, yy); ctx.stroke(); ctx.globalAlpha = 1;
      }
      ctx.save(); ctx.translate(12, (PAD.t + h - PAD.b) / 2); ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "center"; ctx.fillText(yLabel, 0, 0); ctx.restore();

      // curves: dimmed when something is highlighted
      ctx.save();
      ctx.beginPath(); ctx.rect(PAD.l, PAD.t, w - PAD.l - PAD.r, h - PAD.t - PAD.b); ctx.clip();
      const drawOne = (i: number, width: number, alpha: number) => {
        const s = series[i];
        ctx.strokeStyle = colors[i]; ctx.lineWidth = width; ctx.globalAlpha = alpha;
        ctx.beginPath();
        for (let k = 0; k < s.length; k++) (k ? ctx.lineTo : ctx.moveTo).call(ctx, px(x[k]), py(s[k]));
        ctx.stroke();
      };
      const dim = highlight.size > 0;
      series.forEach((_, i) => { if (colors[i] && !highlight.has(i)) drawOne(i, 0.8, dim ? 0.15 : 0.75); });
      highlight.forEach((i) => { if (colors[i]) drawOne(i, 2, 1); });
      ctx.restore();
      drawOverlay();
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [x, series, colors, highlight, logY, hline, xLabel, yLabel, height, zoom]);

  // ---- overlay layer ----
  function drawOverlay() {
    const canvas = over.current, g = geom.current;
    if (!canvas || !g) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== g.w * dpr || canvas.height !== g.h * dpr) { canvas.width = g.w * dpr; canvas.height = g.h * dpr; }
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, g.w, g.h);
    const css = getComputedStyle(canvas);
    const ink = css.getPropertyValue("--ink").trim() || "#222";
    const muted = css.getPropertyValue("--muted").trim() || "#888";
    const accent = css.getPropertyValue("--accent").trim() || "#2563eb";
    const pt = pyT(g), tf = tfOf(g.logY);
    ctx.font = "11px system-ui, sans-serif";

    // threshold line (or its preview while dragged)
    const { hline: hl, onHlineChange: draggable } = latest.current;
    const thr = thrPreview.current ?? hl;
    if (thr !== undefined) {
      const yy = pt(tf(thr));
      if (yy >= PAD.t && yy <= g.h - PAD.b) {
        ctx.strokeStyle = "#d92d20"; ctx.lineWidth = thrPreview.current !== null ? 2 : 1.2; ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(PAD.l, yy); ctx.lineTo(g.w - PAD.r, yy); ctx.stroke(); ctx.setLineDash([]);
        if (draggable || thrPreview.current !== null) {
          ctx.fillStyle = "#d92d20"; ctx.textAlign = "right";
          ctx.fillText(`${latest.current.hlineLabel ?? "threshold"} ${fmtVal(thr)}${draggable ? "  ⇕" : ""}`, g.w - PAD.r - 4, yy - 4);
        }
      }
    }

    const p = ptr.current, d = drag.current;
    if (d?.mode === "box" && d.moved && p) {
      ctx.fillStyle = accent; ctx.globalAlpha = 0.12;
      ctx.fillRect(d.sx, d.sy, p.mx - d.sx, p.my - d.sy);
      ctx.globalAlpha = 1; ctx.strokeStyle = accent; ctx.lineWidth = 1;
      ctx.strokeRect(d.sx, d.sy, p.mx - d.sx, p.my - d.sy);
    }
    if (p && inPlot(g, p.mx, p.my)) {
      ctx.strokeStyle = muted; ctx.globalAlpha = 0.5; ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(p.mx, PAD.t); ctx.lineTo(p.mx, g.h - PAD.b);
      ctx.moveTo(PAD.l, p.my); ctx.lineTo(g.w - PAD.r, p.my);
      ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
      ctx.fillStyle = ink; ctx.textAlign = "left";
      ctx.fillText(`${fmtVal(invX(g, p.mx))}, ${fmtVal(tToV(g, invT(g, p.my)))}`, PAD.l + 6, PAD.t + 12);
    }
  }

  // ---- hit testing ----
  const nearest = (mx: number, my: number): number | null => {
    const g = geom.current;
    if (!g || !inPlot(g, mx, my)) return null;
    const { series: S, colors: C, x: X } = latest.current;
    const px = pxOf(g), pt = pyT(g), tf = tfOf(g.logY);
    const xs = X.map(px);
    let best: number | null = null, bestD = HIT_PX * HIT_PX;
    for (let i = 0; i < S.length; i++) {
      if (!C[i]) continue;
      const s = S[i];
      let ax = xs[0], ay = pt(tf(s[0]));
      for (let k = 1; k < s.length; k++) {
        const bx = xs[k], by = pt(tf(s[k]));
        if (!((ax < mx - HIT_PX && bx < mx - HIT_PX) || (ax > mx + HIT_PX && bx > mx + HIT_PX))) {
          const d = segDist2(mx, my, ax, ay, bx, by);
          if (d < bestD) { bestD = d; best = i; }
        }
        ax = bx; ay = by;
      }
    }
    return best;
  };
  const nearHline = (my: number) => {
    const g = geom.current, { hline: hl, onHlineChange: cb } = latest.current;
    return !!(g && cb && hl !== undefined && Math.abs(pyT(g)(tfOf(g.logY)(hl)) - my) <= GRAB_PX);
  };
  const setHovered = (i: number | null) => {
    if (hovered.current === i) return;
    hovered.current = i;
    latest.current.onHover?.(i);
  };
  const local = (e: React.PointerEvent | React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { mx: e.clientX - r.left, my: e.clientY - r.top };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const { mx, my } = local(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode: nearHline(my) ? "thr" : "box", sx: mx, sy: my, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { mx, my } = local(e);
    ptr.current = { mx, my };
    const g = geom.current, d = drag.current;
    if (d) {
      if (Math.abs(mx - d.sx) > 3 || Math.abs(my - d.sy) > 3) d.moved = true;
      if (d.mode === "thr" && g) {
        const yy = Math.min(Math.max(my, PAD.t), g.h - PAD.b);
        thrPreview.current = Math.max(tToV(g, invT(g, yy)), 1e-6);
      }
      if (d.moved) { setTip(null); setHovered(null); }
    } else {
      e.currentTarget.style.cursor = nearHline(my) ? "ns-resize" : "crosshair";
      const i = nearest(mx, my);
      setHovered(i);
      setTip(i === null ? null : { i, left: mx, top: my });
    }
    drawOverlay();
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current, g = geom.current;
    drag.current = null;
    if (!d || !g) return;
    const { mx, my } = local(e);
    if (d.mode === "thr") {
      const v = thrPreview.current;
      thrPreview.current = null;
      if (d.moved && v !== null) latest.current.onHlineChange?.(v);
    } else if (d.moved && Math.abs(mx - d.sx) > 6 && Math.abs(my - d.sy) > 6) {
      const xa = invX(g, Math.min(mx, d.sx)), xb = invX(g, Math.max(mx, d.sx));
      const ta = invT(g, Math.max(my, d.sy)), tb = invT(g, Math.min(my, d.sy));
      setZoom({ x0: Math.max(xa, g.x0), x1: Math.min(xb, g.x1), y0: ta, y1: tb });
    } else if (!d.moved) {
      const i = nearest(mx, my);
      if (i !== null) latest.current.onPick?.(i, e.shiftKey || e.metaKey || e.ctrlKey);
    }
    drawOverlay();
  };
  const onLeave = () => {
    if (drag.current) return; // captured; pointerup will follow
    ptr.current = null;
    setTip(null);
    setHovered(null);
    drawOverlay();
  };

  // redraw overlay when the threshold changes from outside
  useEffect(() => { drawOverlay(); }); // cheap; keeps the overlay in sync with props

  const tipText = tip && label ? label(tip.i) : null;
  return (
    <div className="chart-wrap" style={{ height }}>
      <canvas ref={base} className="chart" style={{ height }} role="img" aria-label={`${yLabel} against ${xLabel}`} />
      <canvas ref={over} className="chart overlay" style={{ height }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        onPointerCancel={() => { drag.current = null; thrPreview.current = null; drawOverlay(); }}
        onPointerLeave={onLeave} onDoubleClick={() => setZoom(null)} />
      {zoom && <button className="reset-zoom" onClick={() => setZoom(null)} title="Or double-click the chart">Reset zoom</button>}
      {tipText && tip && (
        <div className={"chart-tip" + (tip.left > (geom.current?.w ?? 0) * 0.6 ? " left" : "")}
          style={{ left: tip.left, top: tip.top }}>{tipText}</div>
      )}
    </div>
  );
}

function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  const cx = ax + t * dx - px, cy = ay + t * dy - py;
  return cx * cx + cy * cy;
}

function niceTicks(lo: number, hi: number, n: number): number[] {
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(Number(t.toPrecision(6)));
  return out;
}

/** Decades, plus 2x and 5x when the zoomed range spans less than ~2 decades. */
function logTicks(t0: number, t1: number): number[] {
  const out: number[] = [];
  const mults = t1 - t0 < 2 ? [1, 2, 5] : [1];
  for (let e = Math.floor(t0); e <= Math.ceil(t1); e++)
    for (const m of mults) { const v = m * 10 ** e; const t = Math.log10(v); if (t >= t0 && t <= t1) out.push(v); }
  return out;
}

function fmtTick(v: number): string {
  return Math.abs(v) >= 1e5 ? v.toExponential(0) : String(v);
}

function fmtVal(v: number): string {
  const a = Math.abs(v);
  return a >= 1000 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
}
