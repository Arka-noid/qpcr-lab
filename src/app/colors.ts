// Viridis-like scale for Cq: dark = early (more template), yellow = late.
const STOPS = ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"];

export function cqColor(v: number, lo: number, hi: number): string {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1))) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(t));
  return mix(STOPS[i], STOPS[i + 1], t - i);
}

function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
  const [x, y] = [p(a), p(b)];
  return "#" + x.map((v, k) => Math.round(v + (y[k] - v) * t).toString(16).padStart(2, "0")).join("");
}

// Distinct, light colours for targets in the plate editor (dark text on top).
const TARGET_PALETTE = ["#8ecae6", "#ffb703", "#90be6d", "#f4a6c6", "#c3a6ff", "#f9844a", "#7fd1b9",
  "#ffd6a5", "#bdb2ff", "#a0c4ff", "#e5989b", "#b5e48c", "#ffc8dd", "#d4a373"];

export function targetColors(layout: Record<string, { target: string }>): Map<string, string> {
  const targets = [...new Set(Object.values(layout).map((d) => d.target).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return new Map(targets.map((t, i) => [t, TARGET_PALETTE[i % TARGET_PALETTE.length]]));
}

// Colours for conditions in charts (readable on light and dark backgrounds).
export const SERIES = ["#2563eb", "#e8590c", "#2f9e44", "#ae3ec9", "#c2255c", "#0c8599", "#f08c00", "#5c7cfa"];
