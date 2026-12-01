import { toRdmlFile, type RdmlOptions, type RdmlPlate } from "../core";

/** Builds the .rdml (zip) in the browser and saves it; nothing is uploaded. */
export function downloadRdml(name: string, plates: RdmlPlate[], opts: RdmlOptions): void {
  const bytes = toRdmlFile(plates, opts);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/zip" }));
  a.download = `${name}.rdml`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
