// Reader for raw Bio-Rad CFX384 run files (.zpcr).
//
// A .zpcr is a plain zip archive written by the instrument. It holds one
// binary ReadNNNNN.Plateread file per plate read: one per amplification cycle,
// then one per melt step. Each Plateread stores, from byte 420, 384 pairs of
// little-endian float32 (mean fluorescence, standard deviation), one pair per
// well in row order A1..P24. Only the mean is used.
//
// WellFactors.wcal (XML) holds the instrument's factory calibration: one
// factor per well and optical channel (408 positions = 384 wells in row
// order + 24 reference positions). corrected = raw x factor.
//
// This format was worked out from files of one CFX384 instrument (firmware
// DSP 1.124) running a single-channel SYBR protocol. Anything that does not
// match these expectations is rejected with an explicit error rather than
// read wrongly.
//
// This project is not affiliated with or endorsed by Bio-Rad.

import { unzipSync, strFromU8 } from "fflate";
import { N_COLS, N_ROWS, N_WELLS } from "./plate";

const DATA_OFFSET = 420;

export interface Run {
  name: string;
  protocol: string;
  channel: number;
  cycles: number[];
  temps: number[];
  /** Per well (index = row-major well), fluorescence per cycle, factors applied if available. */
  amp: Float64Array[];
  melt: Float64Array[];
  ampRaw: Float64Array[];
  meltRaw: Float64Array[];
  wellFactors: Float64Array | null;
  warnings: string[];
}

export class ZpcrFormatError extends Error {}

export interface ReadOptions {
  wellFactors?: boolean;
}

export function readZpcr(bytes: Uint8Array, fileName: string, opts: ReadOptions = {}): Run {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new ZpcrFormatError(
      `${fileName}: not a readable zip archive. Only raw .zpcr run files are supported ` +
        `(Maestro .pcrd files are encrypted and cannot be opened).`,
    );
  }
  const warnings: string[] = [];

  const protoBytes = files["ProtocolRunDefinition.txt"];
  if (!protoBytes) throw new ZpcrFormatError(`${fileName}: no ProtocolRunDefinition.txt; is this a CFX .zpcr file?`);
  let protocol = strFromU8(protoBytes, true);
  const m0 = protocol.indexOf("METHOD");
  protocol = (m0 >= 0 ? protocol.slice(m0) : protocol).trim();

  const runInfo = files["RunInfo.xml"] ? strFromU8(files["RunInfo.xml"]) : "";
  const rows = Number(xmlValue(runInfo, "NumberPlateRows") ?? N_ROWS);
  const cols = Number(xmlValue(runInfo, "NumberPlateColumns") ?? N_COLS);
  if (rows !== N_ROWS || cols !== N_COLS) {
    throw new ZpcrFormatError(`${fileName}: ${rows}x${cols} plate; only 384-well (16x24) runs are supported so far.`);
  }

  const readNames = Object.keys(files).filter((n) => n.endsWith(".Plateread")).sort();
  if (readNames.length === 0) throw new ZpcrFormatError(`${fileName}: no plate reads found.`);

  const { nCycles, meltStart, meltStep } = parseProtocol(protocol);
  if (readNames.length < nCycles) {
    throw new ZpcrFormatError(`${fileName}: ${readNames.length} plate reads but the protocol has ${nCycles} cycles (incomplete run?).`);
  }
  const channel = protocolChannel(protocol);
  const channels = protocolChannels(protocol);
  if (channels.length > 1) {
    warnings.push(`Protocol reads ${channels.length} dye channels; only channel ${channel} is analysed.`);
  }

  // reads[r][w]
  const reads = readNames.map((n) => readPlate(files[n], `${fileName}/${n}`));
  const nMelt = reads.length - nCycles;
  const cycles = Array.from({ length: nCycles }, (_, i) => i + 1);
  const temps = Array.from({ length: nMelt }, (_, i) => Math.round((meltStart + meltStep * i) * 100) / 100);

  const ampRaw: Float64Array[] = [];
  const meltRaw: Float64Array[] = [];
  for (let w = 0; w < N_WELLS; w++) {
    const a = new Float64Array(nCycles), m = new Float64Array(nMelt);
    for (let c = 0; c < nCycles; c++) a[c] = reads[c][w];
    for (let t = 0; t < nMelt; t++) m[t] = reads[nCycles + t][w];
    ampRaw.push(a);
    meltRaw.push(m);
  }

  let wf: Float64Array | null = null;
  if (opts.wellFactors !== false) {
    wf = files["WellFactors.wcal"] ? parseWellFactors(strFromU8(files["WellFactors.wcal"]), channel) : null;
    if (!wf) warnings.push("No usable well factors found; raw signal is used without well-to-well correction.");
  }
  const scale = (arr: Float64Array[]) =>
    wf ? arr.map((s, w) => s.map((v) => v * wf![w])) : arr;

  return {
    name: fileName.replace(/\.zpcr$/i, ""),
    protocol,
    channel,
    cycles,
    temps,
    amp: scale(ampRaw),
    melt: scale(meltRaw),
    ampRaw,
    meltRaw,
    wellFactors: wf,
    warnings,
  };
}

function readPlate(blob: Uint8Array, label: string): Float64Array {
  const need = DATA_OFFSET + N_WELLS * 8;
  if (blob.byteLength < need) throw new ZpcrFormatError(`${label}: plate read is too short (${blob.byteLength} bytes).`);
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const out = new Float64Array(N_WELLS);
  for (let w = 0; w < N_WELLS; w++) out[w] = dv.getFloat32(DATA_OFFSET + w * 8, true);
  return out;
}

export function parseProtocol(proto: string): { nCycles: number; meltStart: number; meltStep: number } {
  const goto = [...proto.matchAll(/GOTO\s+\d+,(\d+)/g)].map((m) => Number(m[1]));
  const nCycles = goto.length ? goto[0] + 1 : 40;
  const m = proto.match(/TEMP ([\d.]+),\d+;INC ([\d.]+)/);
  return { nCycles, meltStart: m ? Number(m[1]) : 65, meltStep: m ? Number(m[2]) : 0.5 };
}

function protocolChannels(proto: string): number[] {
  const m = proto.match(/PLATEREAD #h([0-9A-Fa-f]+)/);
  const mask = m ? parseInt(m[1], 16) : 1;
  return [0, 1, 2, 3, 4, 5].filter((i) => (mask >> i) & 1);
}

/** First optical channel in the PLATEREAD mask (bit 0 = channel 0, FAM/SYBR). */
export function protocolChannel(proto: string): number {
  return protocolChannels(proto)[0] ?? 0;
}

export function parseWellFactors(xml: string, channel: number, scan = "FlyoverWF"): Float64Array | null {
  const a = xml.indexOf(`<${scan}>`), b = xml.indexOf(`</${scan}>`);
  if (a < 0 || b < 0) return null;
  const body = xml.slice(a, b);
  const m = body.match(new RegExp(`<Ch${channel}><PAr[^>]*>([^<]*)</PAr>`));
  if (!m) return null;
  const vals = m[1].split(";").map(Number);
  if (vals.length < N_WELLS || vals.slice(0, N_WELLS).some((v) => !Number.isFinite(v))) return null;
  return Float64Array.from(vals.slice(0, N_WELLS));
}

function xmlValue(xml: string, key: string): string | undefined {
  const m = xml.match(new RegExp(`<Key>${key}</Key>\\s*<Value>([^<]*)</Value>`));
  return m?.[1];
}
