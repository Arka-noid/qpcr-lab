# qPCR Lab — guide for anyone (human or AI agent) working on this project

Browser-only analysis of raw Bio-Rad CFX384 qPCR run files (`.zpcr`).
Live: https://arka-noid.github.io/qpcr-lab/ · Repo: https://github.com/Arka-noid/qpcr-lab (public, Apache-2.0).
Every push to `main` runs tests and redeploys GitHub Pages (`.github/workflows/pages.yml`).

## Non-negotiable rules

1. **Lab data never enters the repository.** `.gitignore` excludes `.zpcr`, `.pcrd`,
   calibration files, spreadsheets and `local-data/`; `npm run check-data` (also in CI)
   fails if any is tracked. Tests use synthetic curves (`tests/synthetic.ts`). Before any
   push, also grep staged files for instrument serials, personal names and local paths.
2. **The app never sends data anywhere.** The production build injects a CSP with
   `connect-src 'none'` (`vite.config.ts`, tested in `tests/csp.test.ts`). Do not add
   network calls, CDNs, analytics, web fonts or third-party scripts. New dependencies
   are bundled, never loaded from elsewhere.
3. **Analysis changes go in both implementations.** `src/core/analysis.ts` is a
   line-for-line port of `reference/qpcr_reader.py`. Change both, regenerate the
   reference JSONs, and run the parity test (see README "Parity"). Parity is skipped
   in CI because real data is local only.
4. Do not touch `.pcrd` encryption (Bio-Rad's protection). Do not use Bio-Rad / CFX /
   Maestro as the app's name or branding; "reads files from CFX384" plus the
   "not affiliated" disclaimer is fine.

## Commands

```bash
npm run dev          # http://localhost:5173
npm test             # synthetic + unit tests (parity skipped without data)
QPCR_DATA_DIR=/path/to/zpcr/folder npm test   # adds parity vs Python on real runs
npm run typecheck && npm run build && npm run check-data
uv run --with numpy --with pandas python reference/export_reference.py RUN.zpcr   # writes local-data/*.reference.json
```

## Layout

- `src/core/` — no UI; everything tested.
  - `zpcr.ts` file reader; `analysis.ts` pipeline; `layout.ts` plate layouts + CSV
    import/export (own format, old Python editor format, Maestro-style exports);
    `expression.ts` relative quantification + Welch t-test; `qc.ts` replicate statistics and
    QC rules (TypeScript only, like expression); `numeric.ts` NumPy/pandas-exact helpers
    (gradient, rolling mean, polyfit, half-even rounding).
- `src/app/` — React UI: `App.tsx` (runs, tabs, Results view), `RunPicker.tsx` (run
  dropdown, close runs), `settings.ts` (per-run correction settings; all analysis goes
  through `analyseRun`), `CorrectionsDialog.tsx`, `QcView.tsx` (QC tab, rules dialog, well
  exclusion), `PlateEditor.tsx`, `Expression.tsx`, `CurveChart.tsx` (canvas, no chart
  library; hover, click-select, box zoom, draggable threshold), `PlateMap.tsx`, `storage.ts`
  (layouts and excluded wells in localStorage only, all access try/catch).
- `reference/` — Python reference implementation and JSON exporter.

## File format facts (worked out from real files; keep in sync with zpcr.ts header)

- `.zpcr` = plain zip. `ReadNNNNN.Plateread`: from byte 420, 384 × (float32 LE mean,
  float32 LE SD), row-major A1..P24. Reads 1..n = cycles, then melt steps.
- `ProtocolRunDefinition.txt`: `GOTO a,b` → cycles = b+1; melt `TEMP x,..;INC y`.
  `PLATEREAD #h81` = channel mask (bit 0 = FAM/SYBR).
- `WellFactors.wcal`: XML, `FlyoverWF` section, `Ch<k>` = 408 values (384 wells + 24
  reference). Corrected = raw × factor (direction confirmed: bright wells have low factors).
- `RunInfo.xml`: `NumberPlateRows/Columns` (reader rejects non-16×24); `PlateFile`
  empty in our runs — sample names exist only in the encrypted `.pcrd`.

## Analysis decisions (and why)

- **Adaptive baseline**: line fitted on 8 cycles ending 3 before first-pass Cq. Raw
  background rises and levels off; a fixed 3–10 fit left curves ~50 RFU below zero
  before take-off (larger than the threshold) and biased Cq late.
- **Threshold** = 10 × median residual SD of baseline fits; Cq by **log-scale**
  interpolation (linear erred up to 0.1 cycle on synthetic data).
- **Amplified** only if final RFU ≥ 10 × threshold (rejects drifting flat wells).
- **Efficiency**: log-linear fit over points > 2 × threshold up to the second-derivative
  max (≤5 points, ≥3 required, else NaN). Fitting near the threshold gave impossible
  values (2.1–2.6). **Known bias: reads ~0.05–0.1 low** on ideal logistic curves; the
  synthetic tests document this with loose bounds — tighten them when the estimator
  improves. Do not add fallbacks that fit near the threshold (tried: gave > 2.3).
- **Baseline options** (`analyse(run, threshold, options)`, mirrored in Python and covered
  by parity variants): adaptive (default) or one fixed window; window/gap/min-rise
  adjustable. A fixed early window misplaces later baselines on drifting background
  (~1 cycle Cq shift on synthetic data, threshold 2–3× higher on a real run); the UI warns.
- **QC** (`qc.ts`): defaults NTC/NRT fail if Cq < 38, late Cq > 35, replicate SD > 0.3,
  outlier = one well > 0.5 cycle from the median of the others (groups of ≥ 3 only; pairs
  are never guessed), Tm off target > 1 °C, target mean efficiency outside 1.75–2.15
  (wide because of the estimator's low bias). Excluded wells leave QC and expression.
- Well factors change Cq by ~0.001 cycles (replicates sit in neighbouring wells); they
  matter for absolute RFU.
- Expression: wells typed Unknown/blank only; control Cq = mean over control-condition
  samples; log2 NRQ = log2 RQ_target − mean(log2 RQ_refs); Welch t-test on log2 values,
  no multiple-testing correction.

## Open work, roughly in priority order

1. Confirm the live site reads a real `.zpcr` (only verified in the dev build; CSP
   blocks the test method used, file reading itself needs no network).
2. Validate against Maestro: needs Maestro exports (Cq results, amplification RFU)
   from the `.pcrd` files; compare per well (Cq difference, curve scale = well factors?).
   Also build/verify the Maestro layout import against a real export (current parser is
   based on Maestro's usual column names, tested with a synthetic example only).
3. Better efficiency estimator (model-based, e.g. logistic/5PL fit over the whole curve),
   validated on synthetic curves and a dilution series.
4. Standard curves (efficiency from dilution series), multi-plate / inter-run calibration.
5. Wider instrument support (96-well, multi-dye) — only with real example files.
6. UI: Cq labels truncate in narrow plate maps; no UI tests yet.

## Conventions

- Git identity for this repo is set locally to the GitHub login with the noreply email;
  keep it that way (no personal email in public history).
- Commit messages end with the co-author line used in history.
- `.claude/launch.json` has `dev` (5173) and `preview` (4173) configurations.
