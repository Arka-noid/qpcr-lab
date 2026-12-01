# qPCR Lab

A browser-based viewer and analysis tool for raw qPCR run files from Bio-Rad
CFX384 instruments.

**[Open qPCR Lab](https://arka-noid.github.io/qpcr-lab/)** and choose **Open run files** or drop a `.zpcr` file onto the page.

**Your data stays on your computer.** Run files are read and analysed inside
your browser. The published page is built with a Content-Security-Policy that
blocks every network request (`connect-src 'none'`), so nothing you open in it
can be sent anywhere, even by mistake.

> Not affiliated with or endorsed by Bio-Rad. For research use only; not for
> diagnostic use.

## What it does

- Opens raw `.zpcr` run files (drag and drop, several at once).
- Applies the instrument's own factory **well factors** (stored in each run file).
- Fits an **adaptive baseline** just before each well takes off.
- Calls **Cq** (threshold = 10 × median baseline noise, log-scale interpolation).
- Estimates **amplification efficiency** per well and per amplicon.
- Computes **melt curves** (−dF/dT), the main peak (Tm), and groups wells by melt peak.
- Shows amplification and melt curves linked to a plate map; exports a CSV
  that records the app version and settings used.
- **Plate layout editor**: name wells by sample, target, type (NTC, NRT, ...)
  and condition; auto-numbering, paste from Excel, copy between runs, import
  this app's CSV or a Maestro export (Well / Sample / Target / Content columns).
  Layouts are remembered in your browser only.
- **Gene expression**: efficiency-corrected relative quantification with one or
  more reference genes (Pfaffl; geometric mean of references as in qbase).
  Efficiency can be assumed (100 %, i.e. 2^−ΔΔCq), measured from the curves,
  or entered per target. Results per sample and per condition (biological
  replicates), with a Welch t-test against the control on log2 values.

### Limits (read before relying on numbers)

- The `.zpcr` format was worked out from one CFX384 instrument (DSP firmware
  1.124) running a single-dye (SYBR/FAM) protocol. Other plate formats are
  rejected; multi-dye runs only analyse the first channel (with a warning).
- Maestro `.pcrd` files are encrypted by Bio-Rad and are not supported.
- Results follow the same physics as CFX Maestro but not its exact code. Cq
  values are close to, not identical with, Maestro's. Compare against Maestro
  exports before using the numbers in publications.
- p-values are per comparison, not corrected for multiple testing, and need at
  least two biological replicates per condition.
- **Efficiency reads ~0.05–0.1 low** on ideal curves (the fit window reaches
  where growth starts to slow; see `tests/synthetic.test.ts`). Use it to
  compare targets, and a dilution series for absolute efficiency.

## Development

```bash
npm install
npm run dev        # http://localhost:5173, reloads as you edit
npm test           # unit tests (synthetic data)
npm run build      # static site in dist/
npm run check-data # confirms no lab data is tracked by git
```

### Layout

| Path | What |
|---|---|
| `src/core/` | File reader and analysis. No UI code; everything here is tested. |
| `src/app/` | The interface (React). |
| `tests/` | Synthetic-data tests (always run) and Python-parity tests (local only). |
| `reference/` | The original Python implementation, kept as an independent check. |
| `local-data/` | Your private files for local testing. Ignored by git. |

### Lab data never enters this repository

`.gitignore` excludes instrument files (`.zpcr`, `.pcrd`, calibration files),
spreadsheets and `local-data/`. CI fails if any such file is tracked
(`scripts/check-no-data.mjs`). Tests use synthetic curves generated in code.

### Parity with the Python reference (optional, local)

The TypeScript analysis is a line-for-line port of `reference/qpcr_reader.py`.
To check both agree on real runs you have locally:

```bash
# 1. write reference results into local-data/ (ignored by git)
uv run --with numpy --with pandas python reference/export_reference.py /path/to/RUN.zpcr

# 2. run the tests with your data folder
QPCR_DATA_DIR=/path/to/folder/with/zpcr/files npm test
```

Any change to the analysis must be made in both implementations, or the
parity test fails.

## How the analysis works

See the comments at the top of `src/core/zpcr.ts` (file format) and
`src/core/analysis.ts` (pipeline). Methods follow the usual qPCR practice
(threshold Cq as in instrument software; LinRegPCR-style efficiency from the
log-linear phase; MIQE guidelines for reporting).
