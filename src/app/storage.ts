// Plate layouts are remembered in this browser only (localStorage), keyed by
// run name, so reopening a run brings its names back. Nothing leaves the
// computer. Storage can be unavailable (private windows, blocked site data):
// every access is wrapped and the app works without it.

import type { Layout } from "../core";

const KEY = (run: string) => `qpcr-lab:layout:${run}`;

export function loadLayout(run: string): Layout {
  try {
    const s = localStorage.getItem(KEY(run));
    return s ? (JSON.parse(s) as Layout) : {};
  } catch {
    return {};
  }
}

export function saveLayout(run: string, layout: Layout): void {
  try {
    if (Object.keys(layout).length) localStorage.setItem(KEY(run), JSON.stringify(layout));
    else localStorage.removeItem(KEY(run));
  } catch {
    /* storage unavailable: layout lives for this session only */
  }
}

export function forgetAllLayouts(): number {
  try {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith("qpcr-lab:layout:"));
    keys.forEach((k) => localStorage.removeItem(k));
    return keys.length;
  } catch {
    return 0;
  }
}

export function downloadText(name: string, text: string, type = "text/csv"): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
