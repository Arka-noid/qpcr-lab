// Plate layouts and excluded wells (keyed by run name) and the assay library
// are remembered in this browser only (localStorage), so reopening a run brings
// its names back. Nothing leaves the
// computer. Storage can be unavailable (private windows, blocked site data):
// every access is wrapped and the app works without it.

import { conditionOf, type Assay, type Layout } from "../core";

const KEY = (run: string) => `qpcr-lab:layout:${run}`;
const EXCL = (run: string) => `qpcr-lab:excluded:${run}`;

export function loadExcluded(run: string): Set<string> {
  try {
    const s = localStorage.getItem(EXCL(run));
    return new Set(s ? (JSON.parse(s) as string[]) : []);
  } catch {
    return new Set();
  }
}

export function saveExcluded(run: string, wells: Set<string>): void {
  try {
    if (wells.size) localStorage.setItem(EXCL(run), JSON.stringify([...wells]));
    else localStorage.removeItem(EXCL(run));
  } catch {
    /* storage unavailable: exclusions live for this session only */
  }
}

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

/**
 * Forgets saved layouts, well exclusions and the assay library.
 * Returns how many runs had something saved and whether a library was removed.
 */
export function forgetAllLayouts(): { runs: number; library: boolean } {
  try {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith("qpcr-lab:layout:") || k.startsWith("qpcr-lab:excluded:"));
    const runs = new Set(keys.map((k) => k.slice(k.indexOf(":", 9) + 1)));
    keys.forEach((k) => localStorage.removeItem(k));
    const library = localStorage.getItem("qpcr-lab:assays") !== null;
    localStorage.removeItem("qpcr-lab:assays");
    return { runs: runs.size, library };
  } catch {
    return { runs: 0, library: false };
  }
}

// ---- assay library (one per browser; export/import as CSV to share)

const LIB = "qpcr-lab:assays";

export function loadAssays(): Assay[] {
  try {
    const s = localStorage.getItem(LIB);
    return s ? (JSON.parse(s) as Assay[]) : [];
  } catch {
    return [];
  }
}

export function saveAssays(assays: Assay[]): void {
  try {
    if (assays.length) localStorage.setItem(LIB, JSON.stringify(assays));
    else localStorage.removeItem(LIB);
  } catch {
    /* storage unavailable: library lives for this session only */
  }
}

// ---- names used before: every layout saved in this browser

export interface Vocabulary { sample: string[]; target: string[]; condition: string[] }

/** Sample, target and condition names from all layouts saved in this browser. */
export function savedVocabulary(): Vocabulary {
  const out = { sample: new Set<string>(), target: new Set<string>(), condition: new Set<string>() };
  try {
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith("qpcr-lab:layout:")) continue;
      const l = JSON.parse(localStorage.getItem(k) ?? "{}") as Layout;
      for (const d of Object.values(l)) {
        if (d.sample) out.sample.add(d.sample);
        if (d.target) out.target.add(d.target);
        if (d.condition || d.sample) out.condition.add(conditionOf(d));
      }
    }
  } catch {
    /* storage unavailable or a damaged entry: suggest what we have */
  }
  const sort = (x: Set<string>) => [...x].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { sample: sort(out.sample), target: sort(out.target), condition: sort(out.condition) };
}

export function downloadText(name: string, text: string, type = "text/csv"): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
