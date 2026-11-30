// Fast canvas chart for hundreds of curves. No external charting library:
// fewer dependencies, and nothing that could ever phone home.

import { useEffect, useRef } from "react";

export interface CurveChartProps {
  x: number[];
  series: ArrayLike<number>[];
  colors: string[];           // per series; "" = skip
  highlight: Set<number>;     // series drawn bold on top
  logY?: boolean;
  hline?: number;             // e.g. threshold
  xLabel: string;
  yLabel: string;
  height?: number;
}

const PAD = { l: 56, r: 12, t: 10, b: 36 };

export function CurveChart({ x, series, colors, highlight, logY, hline, xLabel, yLabel, height = 300 }: CurveChartProps) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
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

      const tf = (v: number) => (logY ? Math.log10(Math.max(v, 1)) : v);
      let ymin = Infinity, ymax = -Infinity;
      series.forEach((s, i) => {
        if (!colors[i]) return;
        for (let k = 0; k < s.length; k++) { const v = tf(s[k]); if (v < ymin) ymin = v; if (v > ymax) ymax = v; }
      });
      if (!Number.isFinite(ymin)) { ymin = 0; ymax = 1; }
      if (logY) ymin = Math.max(ymin, 0.7);
      const span = ymax - ymin || 1;
      ymin -= span * 0.03; ymax += span * 0.03;
      const x0 = x[0], x1 = x[x.length - 1];
      const px = (v: number) => PAD.l + ((v - x0) / (x1 - x0)) * (w - PAD.l - PAD.r);
      const py = (v: number) => h - PAD.b - ((tf(v) - ymin) / (ymax - ymin)) * (h - PAD.t - PAD.b);

      // axes and ticks
      ctx.strokeStyle = line; ctx.fillStyle = ink; ctx.lineWidth = 1;
      ctx.font = "11px system-ui, sans-serif";
      ctx.beginPath(); ctx.moveTo(PAD.l, PAD.t); ctx.lineTo(PAD.l, h - PAD.b); ctx.lineTo(w - PAD.r, h - PAD.b); ctx.stroke();
      ctx.textAlign = "center";
      for (const t of niceTicks(x0, x1, 8)) ctx.fillText(String(t), px(t), h - PAD.b + 14);
      ctx.fillText(xLabel, (PAD.l + w - PAD.r) / 2, h - 4);
      ctx.textAlign = "right";
      const yt = logY
        ? [1, 10, 100, 1000, 10000, 100000].filter((v) => Math.log10(v) >= ymin && Math.log10(v) <= ymax)
        : niceTicks(ymin, ymax, 6);
      for (const t of yt) {
        const yy = logY ? h - PAD.b - ((Math.log10(t) - ymin) / (ymax - ymin)) * (h - PAD.t - PAD.b) : py(t);
        ctx.fillText(String(t), PAD.l - 6, yy + 4);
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
      if (hline !== undefined) {
        ctx.globalAlpha = 1; ctx.strokeStyle = "#d92d20"; ctx.setLineDash([5, 4]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(PAD.l, py(hline)); ctx.lineTo(w - PAD.r, py(hline)); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.restore();
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [x, series, colors, highlight, logY, hline, xLabel, yLabel, height]);

  return <canvas ref={ref} className="chart" style={{ height }} role="img" aria-label={`${yLabel} against ${xLabel}`} />;
}

function niceTicks(lo: number, hi: number, n: number): number[] {
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(Number(t.toPrecision(6)));
  return out;
}
