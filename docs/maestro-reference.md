# How CFX Maestro analyses data — notes for reimplementation

Paraphrased from the *CFX Maestro Software User Guide* (Bio-Rad bulletin 10000126764,
Maestro 2.x). Page numbers are the guide's printed numbers. Where the guide shows a
formula only as an image, it is noted as such; nothing here is copied verbatim.
This project is not affiliated with Bio-Rad.

## Quantification (pp. 174–176)
- **Cq modes**: *Single Threshold* (crossing of one threshold, draggable or typed) and
  *Regression* (a multivariable non-linear model fitted per well; no details given).
- **Baseline**: set per well automatically. Options: *No baseline subtraction* (disables
  gene expression / end point / allelic discrimination), *Baseline subtracted* (best
  straight line through the baseline cycles, subtracted), *Baseline subtracted curve fit*
  (as before, then a centred mean filter that leaves Cq unchanged).
- **Fluorescent drift correction** (optional): wells drifting in the first cycles get a
  baseline estimated from neighbouring wells with a flat baseline.
- **Cycles to analyse**: start/end cycle can be restricted (max 50); trimming early cycles
  affects baselining.
- Analysis mode: group traces by fluorophore or by target.

## Results export columns (pp. 202–204)
Results: Well, Fluor, Target, Content (sample type + replicate #), Sample, Biological Set
Name, Cq, Cq Mean, Cq Std. Dev (per replicate group), Starting Quantity (SQ), Log SQ,
SQ Mean, SQ Std. Dev, Set Point. Standard curve results: Fluor/Target, Efficiency %,
Slope, Y-intercept, R². RFU sheet: one column per well, one row per cycle.
Export formats: txt, csv, xls/xlsx, xml, html, RDML (p. 74, p. 192).

## QC (pp. 72–73, 222–223)
Rules, all on by default, each with a value and a *Use* box: NTC Cq, NRT Cq, Efficiency,
Std Curve R², Replicate group Cq Std Dev. (Default values appear only in a screenshot.)
Failing wells are listed per rule and can be excluded from the QC tab.

## Gene expression (Appendix A, pp. 269–283)
- E = %efficiency × 0.01 + 1 (2 = 100 %); default efficiency 100 %, or auto from a
  standard curve in the run.
- **RQ without control**: E^(Cq(min) − Cq(sample)), Cq(min) = lowest mean Cq of any sample
  for that target. **With control**: E^(Cq(control) − Cq(sample)); for a control group,
  the group's mean Cq.
- **Normalised expression** (ΔΔCq) = RQ(GOI) / geometric mean of RQ(refs) (formula image).
- **Biological groups**: expression averaged as a geometric mean of the samples.
- **Scaling** (no control): to highest (max = 1), lowest (min = 1) or average (geometric
  mean = 1) per target; with a control, control = 1 ("relative normalised expression").
- **Error bars**: SD or SEM of log2 expression, back-transformed as 2^(mean ± SD/SEM);
  multiplier 1, 2 or 3 (p. 72). Confidence intervals: mean ± t·SD/√n on the log scale,
  α from the P-value threshold, then back-transformed (p. 282).
- **Fold change**: experimental/control when up; when down, shown as the negative of
  control/experimental (formula image; sign convention inferred from the two cases).
- **Corrected values**: error propagation across references when a standard curve exists
  (formula images, p. 281).
- **P-value (bar chart, volcano)**: unpaired t-test **assuming equal variances**
  (Student), on log2 expression; ≥ 2 samples per group (p. 269). The Results table tests
  per-well NE values (p. 270).

## ANOVA tab (pp. 257–260)
One-way ANOVA per target across biological groups, computed with R (`car`, `lsmeans`);
the R script can be exported. Columns: Target, df, P-Value ANOVA (uncorrected), P-Value
BH (Benjamini–Hochberg across targets, shown with several targets), pairwise Contrast,
Ratio, CI lower/upper, P-Value Tukey (Tukey HSD, family-wise corrected), Significant
(BH or Tukey < 0.05; single target: ANOVA p < 0.05). **Shapiro–Wilk** per target and
group (3 ≤ n ≤ 5000): W-based p, "Normal" if p > threshold.

## Charts (pp. 233–256)
Bar (RQ or NE; scaling; SD/SEM), box-and-whisker (Q1/median/Q3, whiskers = furthest
non-outliers, outliers beyond 1.5 × IQR; a single sample is a dot; p. 282), clustergram
(cluster by targets, samples, both or none; red = up, green/blue = down, black = none,
X = no value; optional split replicates), scatter (NE control sample vs experimental
sample, draggable fold-change lines), volcano (control vs experimental group; fold-change
and p thresholds; up red, down green/blue), heat map (fold change by plate position).
Colour scheme red/green or red/blue. Charts can be annotated and exported at any resolution.

## Gene study / multi-plate (pp. 261–264)
Runs are combined into a study. **Inter-run calibration** is attempted automatically per
target: a calibrator is a sample with the same target, sample name and biological set on
every plate compared. Applied per target (default) or one calibrator for the whole study.
Allowed calibrator types: Unknown, Standard, Positive control (not NTC/NRT/negative).
Targets without a calibrator are pooled uncorrected (not recommended).
**Reference Gene Selection tool**: classes reference genes as Ideal / Acceptable /
Unstable by stability (cut-offs not given in the guide).
