// Checks the TypeScript analysis gives the same numbers as the Python
// reference (reference/qpcr_reader.py) on real runs.
//
// Real lab data never enters this repository, so this test only runs on a
// machine that has it:
//   1. export reference results (written to local-data/, which git ignores):
//        uv run --with numpy --with pandas python reference/export_reference.py RUN.zpcr
//   2. QPCR_DATA_DIR=/path/to/folder/with/zpcr/files npm test
//      (or put that path in local-data/data-dir.txt once; then plain `npm test` uses it)
// Without a data folder it is skipped.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyse, readZpcr } from "../src/core";

const REF_DIR = join(import.meta.dirname, "..", "local-data");
const DIR_FILE = join(REF_DIR, "data-dir.txt");
const DATA_DIR = process.env.QPCR_DATA_DIR || (existsSync(DIR_FILE) ? readFileSync(DIR_FILE, "utf8").trim() : undefined);
const refs = existsSync(REF_DIR) ? readdirSync(REF_DIR).filter((f) => f.endsWith(".reference.json")) : [];

interface Ref {
  file: string;
  threshold: number;
  well_factors: (number | null)[] | null;
  cq: (number | null)[];
  efficiency: (number | null)[];
  tm: (number | null)[];
  amplicon: (string | null)[];
  noise: (number | null)[];
  bs_cycle20: (number | null)[];
  variants?: {
    options: { threshold?: number; baseline?: "adaptive" | "fixed"; first?: number; last?: number; span?: number; gap?: number; min_rise?: number };
    threshold: number;
    noise: (number | null)[];
    cq: (number | null)[];
    efficiency: (number | null)[];
  }[];
}

function same(actual: ArrayLike<number>, expected: (number | null)[], tol: number) {
  let worst = 0;
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i], v = actual[i];
    if (e === null) expect(Number.isNaN(v), `index ${i}: expected no value, got ${v}`).toBe(true);
    else {
      expect(Number.isNaN(v), `index ${i}: expected ${e}, got NaN`).toBe(false);
      worst = Math.max(worst, Math.abs(v - e));
    }
  }
  expect(worst).toBeLessThan(tol);
}

describe.skipIf(!DATA_DIR || refs.length === 0)("parity with Python reference", () => {
  for (const refName of refs) {
    it(refName.replace(".reference.json", ""), () => {
      const ref: Ref = JSON.parse(readFileSync(join(REF_DIR, refName), "utf8"));
      const run = readZpcr(new Uint8Array(readFileSync(join(DATA_DIR!, ref.file))), ref.file);
      const a = analyse(run);
      if (ref.well_factors) same(run.wellFactors!, ref.well_factors, 1e-9);
      expect(a.threshold).toBeCloseTo(ref.threshold, 6);
      same(a.noise, ref.noise, 1e-6);
      same(a.bs.map((c) => c[19]), ref.bs_cycle20, 1e-6);
      same(a.cq, ref.cq, 1e-6);
      same(a.efficiency, ref.efficiency, 1e-6);
      same(a.tm, ref.tm, 1e-9);
      expect(a.amplicon).toEqual(ref.amplicon);
      expect(ref.variants?.length, "reference JSON predates analysis options; re-export it").toBeGreaterThan(0);
      for (const v of ref.variants!) {
        const { threshold = null, min_rise, ...rest } = v.options;
        const b = analyse(run, threshold, { ...rest, ...(min_rise !== undefined ? { minRise: min_rise } : {}) });
        const tag = JSON.stringify(v.options);
        expect(b.threshold, tag).toBeCloseTo(v.threshold, 6);
        same(b.noise, v.noise, 1e-6);
        same(b.cq, v.cq, 1e-6);
        same(b.efficiency, v.efficiency, 1e-6);
      }
    });
  }
});
