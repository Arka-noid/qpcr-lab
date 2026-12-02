import { startingQuantities, WELLS, type Analysis, type Layout, type QcReport, type Run } from "../core";
import { baselineText, DEFAULT_SETTINGS, type CorrectionSettings } from "./settings";
import { version } from "../../package.json";

/** One row per well, with the app version and settings recorded for reproducibility. */
export function summaryRows(
  run: Run, an: Analysis, layout: Layout = {}, settings: CorrectionSettings = DEFAULT_SETTINGS,
  exclude: Set<string> = new Set(), qc: QcReport | null = null,
): string[][] {
  const n = (v: number, d: number) => (Number.isNaN(v) ? "" : v.toFixed(d));
  const meta = [
    ["# qpcr-lab", version],
    ["# run", run.name],
    ["# protocol", run.protocol],
    ["# corrections", (run.wellFactors ? "well factors (flyover, channel " + run.channel + "); " : "") + baselineText(settings.baseline)],
    ["# threshold_RFU", an.threshold.toFixed(3)],
    ...Object.entries(settings.targetThresholds ?? {}).map(([target, level]) => ["# target_threshold_RFU", target, String(level)]),
    ["# excluded_wells", [...exclude].join(" ")],
    ...(qc?.standardCurves ?? []).filter((c) => Number.isFinite(c.slope)).map((c) =>
      ["# standard_curve", `${c.target}: slope ${c.slope.toFixed(4)}, intercept ${c.intercept.toFixed(3)}, R2 ${c.r2.toFixed(4)}, efficiency ${c.efficiencyPct.toFixed(1)} %`]),
    ["# threshold_mode", settings.threshold !== null ? "manual" : "auto (10 x median baseline noise)"],
  ];
  const header = ["well", "row", "column", "sample", "target", "type", "condition", "well_factor", "Cq", "efficiency", "eff_r2", "Tm_C", "amplicon", "amplicon_efficiency", "endpoint_RFU", "starting_quantity", "excluded", "qc_flags"];
  const sq = qc ? startingQuantities(an.cq, layout, qc.standardCurves) : null;
  const rows = WELLS.map((w, i) => {
    const g = an.amplicon[i];
    return [
      w, w[0], w.slice(1),
      layout[w]?.sample ?? "", layout[w]?.target ?? "", layout[w]?.type ?? "", layout[w]?.condition ?? "",
      run.wellFactors ? run.wellFactors[i].toFixed(6) : "",
      n(an.cq[i], 3), n(an.efficiency[i], 4), n(an.effR2[i], 5), n(an.tm[i], 1),
      g ?? "", g ? an.ampliconEfficiency.get(g)!.toFixed(4) : "",
      an.bs[i][an.bs[i].length - 1].toFixed(0),
      layout[w]?.quantity !== undefined ? String(layout[w].quantity) : sq && !Number.isNaN(sq[i]) ? sq[i].toPrecision(6) : "",
      exclude.has(w) ? "yes" : "",
      [...new Set((qc?.byWell.get(w) ?? []).map((f) => f.rule))].join(";"),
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
