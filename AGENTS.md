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

## Who works on this

- **biaginaruscica-bit**: main user and domain expert (qPCR, Maestro), not a developer; uses Codex.
- **Arka-noid**: maintainer; uses Claude Code.

Both push straight to `main` (no branches, no PRs); each push redeploys.

## Session routine (any agent)

You do all git, tooling and publishing; talk to her in plain words, no jargon.

1. **Start**: `bash scripts/session-start.sh` first. Fix its `ACTION:` lines; ask before
   discarding leftover edits.
2. **Understand**: restate the request; ask her on scientific choices. Record her decisions
   in "Analysis decisions" (shared memory; not agent-private memory).
3. **Show**: `npm run dev`, she tries it at http://localhost:5173 on her runs.
4. **Publish**, only after her yes:
   `npm run typecheck && npm test && npm run build && npm run check-data` (all green);
   check diff and message for lab data (rule 1); commit in plain words;
   `git pull --rebase` (resolve conflicts yourself); `git push`; `gh run watch`; tell her
   what changed.
5. Say why when something is slow (e.g. rule 3) and what a network approval is for.

**New machine**: install Node 22+, `uv`; `gh auth login`; `npm install`; git identity =
her login + `<id>+<login>@users.noreply.github.com` (`gh api user`); her `.zpcr` folder
path → `local-data/data-dir.txt` (enables parity in `npm test`).

## Commands

```bash
npm run dev          # http://localhost:5173
npm test             # synthetic + unit tests (parity skipped without data)
QPCR_DATA_DIR=/path/to/zpcr/folder npm test   # adds parity vs Python on real runs
                     # (or write that path once to local-data/data-dir.txt)
bash scripts/session-start.sh   # first thing in every session (see above)
npm run typecheck && npm run build && npm run check-data
uv run --with numpy --with pandas python reference/export_reference.py RUN.zpcr   # writes local-data/*.reference.json
```

## Layout

- `src/core/` — no UI; everything tested.
  - `zpcr.ts` file reader; `analysis.ts` pipeline; `layout.ts` plate layouts + CSV
    import/export (own format, old Python editor format, Maestro-style exports);
    `expression.ts` relative quantification on well records (one plate or pooled), t-tests,
    ANOVA + Tukey + Shapiro-Wilk per target; `stats.ts` distributions and tests (Student,
    BH, ptukey/Tukey HSD, Shapiro-Wilk AS R94, t CIs; checked against SciPy); `study.ts`
    multi-plate pooling + inter-run calibration; `refgenes.ts` geNorm M / CV / pairwise V;
    `cluster.ts` hierarchical clustering + box-plot stats; `standards.ts` standard curves
    (Cq vs log10 quantity per target; slope, intercept, R², E; quantities of other wells; `sampleQuantities`
    per sample/condition, normalised to reference genes);
    `project.ts` project files (save/open, cleaned on read, SHA-256 of run files); `rdml.ts`
    RDML 1.3 export (zip with rdml_data.xml); `qc.ts` replicate statistics and
    QC rules (TypeScript only, like expression); `suggest.ts` naming helpers (plate-structure
    detection from melt peaks, assay library matching/learning/CSV, reference-gene list;
    TypeScript only); `maestro.ts` reads CFX Maestro gene expression exports (Expression,
    Expression SEM; decimal commas); `numeric.ts` NumPy/pandas-exact helpers
    (gradient, rolling mean, polyfit, half-even rounding).
- `src/app/` — React UI: `App.tsx` (runs, tabs, Results view), `RunPicker.tsx` (run
  dropdown, close runs), `settings.ts` (per-run correction settings; all analysis goes
  through `analyseRun`), `CorrectionsDialog.tsx`, `QcView.tsx` (QC tab, rules dialog, well
  exclusion), `PlateEditor.tsx` (name suggestions, Tm hint), `StructureCard.tsx` ("suggest
  layout from the data"), `AssayLibraryDialog.tsx`, `Expression.tsx` (single run or gene study,
  charts, ANOVA), `ExprCharts.tsx` (bar, box, volcano, scatter,
  clustergram, plate heat map), `RneChart.tsx` (relative normalized expression: one panel per
  gene, from Cq or a Maestro export), `RefGeneSelector.tsx`,
  `chartExport.ts` (SVG / PNG at any scale, in the browser), `rdmlExport.ts`, `StdCurve.tsx` (standard
  curve card in Results), `CurveChart.tsx` (canvas, no chart
  library; hover, click-select, box zoom, draggable threshold), `PlateMap.tsx`, `storage.ts`
  (layouts, excluded wells and the assay library in localStorage only, all access try/catch;
  "forget them" clears all three).
- `reference/` — Python reference implementation and JSON exporter.
- `docs/maestro-reference.md` — what CFX Maestro's user guide says about its calculations,
  options and exports (paraphrased, with page numbers). Read it before matching a Maestro
  feature; it also lists what the guide leaves unspecified.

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
- **Naming helpers** (`suggest.ts`): structure detection picks the orientation (column vs
  row blocks) whose lines have the most uniform Tm, groups adjacent lines within 1 °C, and
  splits runs that are a multiple of the typical block width (neighbouring targets that melt
  alike). Only amplified wells are named. The **assay library** (name, expected Tm,
  efficiency, reference flag; per browser, CSV import/export) suggests names for selections
  and blocks (within 1 °C; block names assigned one-to-one, closest first), adds the QC rule
  `tm-expected` (target median Tm vs library, `tmTolerance`), and gives Gene expression its
  default reference genes and an efficiency mode "From assay library" (missing → 2.0).
- Well factors change Cq by ~0.001 cycles (replicates sit in neighbouring wells); they
  matter for absolute RFU.
- Expression: wells typed Unknown/blank only; control Cq = mean over control-condition
  samples; log2 NRQ = log2 RQ_target − mean(log2 RQ_refs). t-test on log2 values: Welch by
  default, Student (pooled variance) as Maestro uses; not corrected. ANOVA per target with
  Benjamini-Hochberg across targets and Tukey HSD between conditions (Maestro's ANOVA tab).
- **Relative normalized expression** (default chart; her request): defaults Control = None and
  Scaling = Unscaled. Without a control, RQ = E^(lowest sample mean Cq of the gene − sample mean
  Cq) (Maestro's Cq(min)); NE = RQ_target / geometric mean of the references' RQ; linear,
  zero-based bars per sample, one stacked panel per gene, same sample order and colours.
  ±1 SEM = Maestro/qbase propagation of the replicates' Cq SEM (NE·√((ln E_t·SE_t)² +
  Σ(ln E_r·SE_r/n_refs)²)); no error bar where a group has one well. A Maestro export is plotted
  as read (Expression, Expression SEM), never recalculated, and kept in memory only. The
  tables and CSV export are unchanged.
- **Gene study**: calibrators = samples (same name + condition) with a Cq on every plate,
  detected automatically as in Maestro; per target and plate, Cq shifts so the calibrators'
  mean sits at their mean over plates. Targets without a shared calibrator are pooled
  uncorrected, with a warning.
- **Standard curves**: wells typed Standard with a `quantity` (optional field of a well; CSV
  column `quantity`, Maestro's "Starting Quantity (SQ)" on import; the editor's dilution-series
  tool sets type + quantities). Fit on individual wells, needs ≥ 3 wells on ≥ 2 levels.
  E = 10^(−1/slope). QC rules `std-r2` (R² < 0.98) and `std-efficiency` (E outside 1.9–2.1);
  Maestro's own defaults are only in a screenshot. Gene expression can use the curve's E and
  shows absolute quantities (`sampleQuantities`): each well read off its own plate's curve (no
  inter-run calibration; a plate without a curve for a target gives no quantity, with a
  warning), SQ mean/SD per sample over its wells (Maestro's columns), conditions as geometric
  means, normalised = quantity / geometric mean of the sample's reference quantities (only
  when every reference has a curve), wells outside the standards' Cq range flagged as
  extrapolated. Also in the expression CSV.
- **Scaling** (Maestro's options): unscaled (default), control = 1, or highest / lowest / geometric-mean sample
  = 1 per target when there is no control (control condition "(no control)"); the shift does
  not change t-tests, ANOVA or Tukey; without a control there are no p-values vs control.
- **Project files** (`*.qpcr.json`, format `qpcr-lab-project` v2): per run name + SHA-256
  of the .zpcr, layout, excluded wells, correction settings; QC rules; assay library; Gene
  expression choices (`ExpressionChoices`: study runs, calibrators, references, control,
  scaling, t-test, efficiency mode + custom values, chart options). No raw data. Opening
  writes layouts/exclusions to localStorage (asks before replacing a different saved layout),
  applies settings to open runs and to matching files opened later, warns when a file's hash
  differs. Expression choices live in `App` (they survive tab and run switches); `null` means
  "automatic", and a saved choice that does not fit the data shown (absent reference or
  control) falls back to the automatic one. v1 files open with default choices. Every field
  is validated on read (`parseProject`); bump the version on change.
- **RDML**: v1.3, validated with the RDML consortium's `rdmlpython` (schema bundled there):
  `uv run --with rdmlpython python -c "import rdmlpython as r; print(r.Rdml().validate(filename='x.rdml'))"`.
  Fluorescence exported after well factors, before baseline subtraction; only named wells
  (all wells if the plate has no layout); standards become samples "<name> <quantity>"
  with unit "other"; condition as a sample annotation.
- **Reference gene rating**: Maestro's Ideal/Acceptable/Unstable has no published cut-offs;
  we use M < 0.5 & CV < 0.25 (ideal), M < 1 & CV < 0.5 (acceptable) from Hellemans 2007.

## Open work, roughly in priority order

1. Confirm the live site reads a real `.zpcr` (only verified in the dev build; CSP
   blocks the test method used, file reading itself needs no network).
2. Validate against Maestro: needs Maestro exports (Cq results, amplification RFU)
   from the `.pcrd` files; compare per well (Cq difference, curve scale = well factors?).
   Also build/verify the Maestro layout import against a real export (current parser is
   based on Maestro's usual column names, tested with a synthetic example only). The
   guide's Results export columns are listed in docs/maestro-reference.md.
3. Better efficiency estimator (model-based, e.g. logistic/5PL fit over the whole curve),
   validated on synthetic curves and a dilution series.
4. Still missing from Maestro's feature list (see docs/maestro-reference.md): Regression Cq
   mode and drift correction (the guide does not describe their algorithms; any version would
   be our own and needs the Python reference + parity), printable reports, RDML import.
5. Wider instrument support (96-well, multi-dye) — only with real example files.
6. UI: Cq labels truncate in narrow plate maps; no UI tests yet.

## Conventions

- On each machine, this repo's git identity is the contributor's GitHub login with the
  noreply email; keep it that way (no personal email in public history).
- Commit messages end with the co-author line used in history.
- `.claude/launch.json` has `dev` (5173) and `preview` (4173) configurations.
