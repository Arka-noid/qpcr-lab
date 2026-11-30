// Builds a fake .zpcr archive in memory with curves of known shape.
// Tests use this instead of real lab data, which never enters the repository.

import { strToU8, zipSync } from "fflate";
import { N_WELLS } from "../src/core/plate";

export interface SynthWell {
  /** Starting quantity relative to threshold-ish units; null = no template (flat). */
  n0: number | null;
  efficiency?: number; // per-cycle growth in exponential phase (2 = doubling)
  tm?: number;
}

export interface SynthOptions {
  wells: (SynthWell | undefined)[]; // per well index; undefined = empty well
  nCycles?: number;
  meltStart?: number;
  meltStep?: number;
  nMelt?: number;
  wellFactors?: number[] | null;
  plateMax?: number;
  noise?: number;
  rows?: number;
  cols?: number;
}

export const PROTOCOL =
  "METHOD CALC;HOTLID 105,30;VOLUME 10;TEMP 95.0,30;TEMP 95.0,2;TEMP 60.0,15;PLATEREAD #h81;GOTO 2,39;" +
  "TEMP 95.0,10;TEMP 65.0,31;TEMP 65.0,5;INC 0.5;RATE 0.5;PLATEREAD #h81;GOTO 8,60;END;";

/** Deterministic pseudo-random numbers (no Math.random, so tests are repeatable). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export function synthCurves(opts: SynthOptions): { amp: number[][]; melt: number[][] } {
  const nCycles = opts.nCycles ?? 40, nMelt = opts.nMelt ?? 61;
  const t0 = opts.meltStart ?? 65, dt = opts.meltStep ?? 0.5;
  const fmax = opts.plateMax ?? 3000, sd = opts.noise ?? 2;
  const r = rng(42);
  const gauss = () => (r() + r() + r() + r() - 2) * sd * 1.7;
  const amp: number[][] = [], melt: number[][] = [];
  for (let w = 0; w < N_WELLS; w++) {
    const spec = opts.wells[w];
    const bg = 3000 + 300 * Math.sin(w);
    const a: number[] = [];
    for (let c = 1; c <= nCycles; c++) {
      const drift = 40 * (1 - Math.exp(-c / 12)); // background creeps up and levels off
      let prod = 0;
      if (spec?.n0 != null) {
        const n = spec.n0 * (spec.efficiency ?? 2) ** c;
        prod = (fmax * n) / (fmax + n);
      }
      a.push(bg + drift + prod + gauss());
    }
    const m: number[] = [];
    for (let k = 0; k < nMelt; k++) {
      const T = t0 + dt * k;
      const dsDNA = spec?.n0 != null ? fmax / (1 + Math.exp((T - (spec.tm ?? 80)) / 0.6)) : 0;
      m.push(bg * (1 - 0.004 * (T - t0)) + dsDNA + gauss());
    }
    amp.push(a);
    melt.push(m);
  }
  return { amp, melt };
}

export function buildZpcr(opts: SynthOptions): Uint8Array {
  const { amp, melt } = synthCurves(opts);
  const nCycles = amp[0].length, nMelt = melt[0].length;
  const files: Record<string, Uint8Array> = {};
  files["ProtocolRunDefinition.txt"] = strToU8("\t   =   e       SYNTH\n" + PROTOCOL);
  files["RunInfo.xml"] = strToU8(
    `<RunInfo><KeyValuePairs><Key>NumberPlateColumns</Key><Value>${opts.cols ?? 24}</Value></KeyValuePairs>` +
      `<KeyValuePairs><Key>NumberPlateRows</Key><Value>${opts.rows ?? 16}</Value></KeyValuePairs></RunInfo>`,
  );
  for (let r = 0; r < nCycles + nMelt; r++) {
    const buf = new ArrayBuffer(420 + N_WELLS * 8 + 64);
    const dv = new DataView(buf);
    for (let w = 0; w < N_WELLS; w++) {
      const v = r < nCycles ? amp[w][r] : melt[w][r - nCycles];
      dv.setFloat32(420 + w * 8, v, true);
      dv.setFloat32(420 + w * 8 + 4, 5, true);
    }
    files[`Read${String(r + 1).padStart(5, "0")}.Plateread`] = new Uint8Array(buf);
  }
  if (opts.wellFactors !== null) {
    const f = opts.wellFactors ?? Array.from({ length: 408 }, () => 1);
    const ch = f.join(";");
    const ones = Array.from({ length: 408 }, () => 1).join(";");
    const block = (name: string) =>
      `<${name}><WellFactors V="1"><Channels>6</Channels><Ch0><PAr V="1">${ch}</PAr></Ch0>` +
      `<Ch1><PAr V="1">${ones}</PAr></Ch1></WellFactors></${name}>`;
    files["WellFactors.wcal"] = strToU8(`<WellFactorsCollection V="1">${block("SnrWF")}${block("FlyoverWF")}</WellFactorsCollection>`);
  }
  return zipSync(files);
}
