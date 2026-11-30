import { WELLS, type Analysis, type Layout, type Run } from "../core";
import { version } from "../../package.json";

/** One row per well, with the app version and settings recorded for reproducibility. */
export function summaryRows(run: Run, an: Analysis, layout: Layout = {}): string[][] {
  const n = (v: number, d: number) => (Number.isNaN(v) ? "" : v.toFixed(d));
  const meta = [
    ["# qpcr-lab", version],
    ["# run", run.name],
    ["# protocol", run.protocol],
    ["# corrections", run.wellFactors ? "well factors (flyover, channel " + run.channel + "); adaptive baseline" : "adaptive baseline"],
    ["# threshold_RFU", an.threshold.toFixed(3)],
  ];
  const header = ["well", "row", "column", "sample", "target", "type", "condition", "well_factor", "Cq", "efficiency", "eff_r2", "Tm_C", "amplicon", "amplicon_efficiency", "endpoint_RFU"];
  const rows = WELLS.map((w, i) => {
    const g = an.amplicon[i];
    return [
      w, w[0], w.slice(1),
      layout[w]?.sample ?? "", layout[w]?.target ?? "", layout[w]?.type ?? "", layout[w]?.condition ?? "",
      run.wellFactors ? run.wellFactors[i].toFixed(6) : "",
      n(an.cq[i], 3), n(an.efficiency[i], 4), n(an.effR2[i], 5), n(an.tm[i], 1),
      g ?? "", g ? an.ampliconEfficiency.get(g)!.toFixed(4) : "",
      an.bs[i][an.bs[i].length - 1].toFixed(0),
    ];
  });
  return [...meta, header, ...rows];
}

/** Creates the file in the browser and saves it; no network involved. */
export function downloadCsv(name: string, rows: string[][]): void {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const blob = new Blob([rows.map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
