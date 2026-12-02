"""Read raw Bio-Rad CFX384 run files (.zpcr) and analyse them.

File format
-----------
A .zpcr is a plain zip archive written by the instrument. It contains one
binary ``ReadNNNNN.Plateread`` file per plate read. With the protocol used for
these runs, that is:

    reads 1-40   -> amplification, one read per cycle at 60 C
    reads 41-101 -> melt curve, 65.0 C to 95.0 C in 0.5 C steps

Each Plateread stores, from byte 420, 384 pairs of little-endian float32
(mean fluorescence, standard deviation), one pair per well in row order
A1, A2, ... A24, B1, ... P24. Only the mean is used.

The archive also holds the instrument's factory calibration. ``WellFactors.wcal``
is XML with one factor per well and optical channel (408 positions: the 384
wells in row order, then 24 reference positions). Wells that read bright have a
low factor, so the correction is ``corrected = raw x factor``. The factors for
the "flyover" scan are used, because that is how these plates were read.

Corrections applied by ``analyse``
----------------------------------
1. Well factors: removes well-to-well differences in optical gain.
2. Adaptive baseline: a straight line fitted to the cycles just before each
   well takes off (the raw background drifts upward and levels off, so a fit
   on cycles 3-10 overshoots later on).
3. Threshold Cq on the corrected, baseline-subtracted curves.
4. Per-well amplification efficiency from the slope of log(fluorescence) in
   the exponential phase (the LinRegPCR idea), plus a mean per amplicon.

These steps follow the same physics as CFX Maestro but not its exact code, so
numbers will be close to, not identical with, what Maestro reports.

The .pcrd files are encrypted by Bio-Rad and cannot be read here; sample names
live there, so use plate_editor.py to name wells.
"""

from __future__ import annotations

import re
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

N_ROWS, N_COLS = 16, 24
N_WELLS = N_ROWS * N_COLS
DATA_OFFSET = 420  # bytes; constant across all files checked
ROWS = "ABCDEFGHIJKLMNOP"
WELLS = [f"{r}{c}" for r in ROWS for c in range(1, N_COLS + 1)]


@dataclass
class Run:
    name: str
    protocol: str
    channel: int                    # optical channel index (0 = FAM/SYBR)
    amp: pd.DataFrame               # index = cycle, columns = wells (corrected if factors applied)
    melt: pd.DataFrame              # index = temperature (C), columns = wells
    amp_raw: pd.DataFrame           # as read from the instrument
    melt_raw: pd.DataFrame
    well_factors: pd.Series | None  # factor per well that was applied (None = not applied)


@dataclass
class Analysis:
    bs: pd.DataFrame          # baseline-subtracted amplification
    noise: pd.Series          # residual SD in each well's baseline window
    threshold: float
    cq: pd.Series
    efficiency: pd.Series     # per well, 2.0 = perfect doubling
    eff_r2: pd.Series
    dmelt: pd.DataFrame       # -dF/dT
    tm: pd.Series             # main melt peak, amplified wells only
    amplicon: pd.Series       # melt-peak group label per amplified well


# ---------------------------------------------------------------- reading

def _read_plate(blob: bytes) -> np.ndarray:
    arr = np.frombuffer(blob, dtype="<f4", count=N_WELLS * 2, offset=DATA_OFFSET)
    return arr.reshape(N_WELLS, 2)[:, 0].astype(float)


def _parse_protocol(proto: str) -> tuple[int, float, float]:
    """Return (n_cycles, melt_start, melt_step) from a run definition."""
    goto = re.findall(r"GOTO\s+\d+,(\d+)", proto)
    n_cycles = int(goto[0]) + 1 if goto else 40
    m = re.search(r"TEMP ([\d.]+),\d+;INC ([\d.]+)", proto)
    start, step = (float(m.group(1)), float(m.group(2))) if m else (65.0, 0.5)
    return n_cycles, start, step


def _channel(proto: str) -> int:
    """First optical channel in the PLATEREAD mask (bit 0 = channel 0)."""
    m = re.search(r"PLATEREAD #h([0-9A-Fa-f]+)", proto)
    mask = int(m.group(1), 16) if m else 1
    return next((i for i in range(6) if mask >> i & 1), 0)


def _well_factors(z: zipfile.ZipFile, channel: int, scan: str = "FlyoverWF") -> pd.Series | None:
    if "WellFactors.wcal" not in z.namelist():
        return None
    xml = z.read("WellFactors.wcal").decode("utf-8", "replace")
    body = xml[xml.find(f"<{scan}>"):xml.find(f"</{scan}>")]
    m = re.search(rf"<Ch{channel}><PAr[^>]*>([^<]*)</PAr>", body)
    if not m:
        return None
    vals = np.array([float(v) for v in m.group(1).split(";")])
    if len(vals) < N_WELLS:
        return None
    return pd.Series(vals[:N_WELLS], index=WELLS, name="well_factor")


def read_zpcr(path: str | Path, well_factors: bool = True) -> Run:
    path = Path(path)
    with zipfile.ZipFile(path) as z:
        proto = z.read("ProtocolRunDefinition.txt").decode("latin1")
        proto = proto[proto.find("METHOD"):].strip()
        reads = sorted(n for n in z.namelist() if n.endswith(".Plateread"))
        data = np.array([_read_plate(z.read(r)) for r in reads])
        ch = _channel(proto)
        wf = _well_factors(z, ch) if well_factors else None

    n_cycles, t0, step = _parse_protocol(proto)
    amp_raw = pd.DataFrame(data[:n_cycles], columns=WELLS,
                           index=pd.Index(range(1, n_cycles + 1), name="cycle"))
    melt_data = data[n_cycles:]
    temps = np.round(t0 + step * np.arange(len(melt_data)), 2)
    melt_raw = pd.DataFrame(melt_data, columns=WELLS,
                            index=pd.Index(temps, name="temperature_C"))
    amp, melt = (amp_raw * wf, melt_raw * wf) if wf is not None else (amp_raw, melt_raw)
    return Run(path.stem, proto, ch, amp, melt, amp_raw, melt_raw, wf)


# ---------------------------------------------------------------- analysis

def baseline_subtract(amp: pd.DataFrame, cq: pd.Series | None = None,
                      first: int = 3, last: int = 10, span: int = 8,
                      gap: int = 3) -> tuple[pd.DataFrame, pd.Series]:
    """Subtract a straight-line baseline from every well.

    Without ``cq``: the line is fitted on cycles [first, last] for all wells.
    With ``cq`` (a first-pass estimate): for amplified wells the line is fitted
    on the ``span`` cycles ending ``gap`` cycles before Cq, i.e. just before
    take-off, where the baseline matters for Cq. Flat wells use all cycles
    from ``first``.

    Returns the subtracted curves and the residual SD of each fit (noise).
    """
    x = amp.index.to_numpy(float)
    y = amp.to_numpy()
    out = np.empty_like(y)
    noise = np.empty(y.shape[1])
    for j, w in enumerate(amp.columns):
        if cq is None:
            lo, hi = first, last
        elif pd.isna(cq[w]):
            lo, hi = first, x[-1]
        else:
            hi = int(np.floor(cq[w])) - gap
            lo = max(first, hi - span + 1)
            if hi - lo < 3:  # very early take-off: fall back to the first cycles
                lo, hi = first, first + 3
        sel = (x >= lo) & (x <= hi)
        coef = np.polyfit(x[sel], y[sel, j], 1)
        out[:, j] = y[:, j] - np.polyval(coef, x)
        noise[j] = out[sel, j].std(ddof=2)
    return (pd.DataFrame(out, index=amp.index, columns=amp.columns),
            pd.Series(noise, index=amp.columns, name="noise"))


def call_cq(bs: pd.DataFrame, threshold: float | None = None,
            first: int = 3, last: int = 10,
            min_rise: float = 10.0) -> tuple[pd.Series, float]:
    """Cycle where each baseline-subtracted curve first crosses the threshold.

    Default threshold: 10 x the median baseline SD across wells (the usual CFX
    rule). Log-scale interpolation between cycles. NaN = no amplification.

    A well only counts as amplified if its final RFU is at least
    ``min_rise`` x the threshold; this rejects flat, noisy wells that drift
    just over a low threshold late in the run.
    """
    if threshold is None:
        sd = bs.loc[first:last].std()
        threshold = float(10 * sd.median())
    y = bs.to_numpy()
    x = bs.index.to_numpy(float)
    cq = np.full(y.shape[1], np.nan)
    for j in range(y.shape[1]):
        if y[-1, j] < min_rise * threshold:
            continue
        above = np.nonzero(y[:, j] > threshold)[0]
        above = above[above > np.searchsorted(x, last)]
        # require it to stay above for the rest of the run (rejects noise spikes)
        for i in above:
            if np.all(y[i:, j] > threshold):
                cq[j] = _crossing(x[i - 1], y[i - 1, j], y[i, j], threshold)
                break
    return pd.Series(cq, index=bs.columns, name="Cq"), threshold


def _crossing(x0: float, y0: float, y1: float, thr: float) -> float:
    """Threshold crossing between two cycles, interpolated on a log scale.

    Exact for exponential growth (a straight line between the two points errs
    by up to ~0.1 cycle). Falls back to linear when y0 <= 0.
    """
    if y0 > 0:
        return x0 + (np.log(thr) - np.log(y0)) / (np.log(y1) - np.log(y0))
    return x0 + (thr - y0) / (y1 - y0)


def well_efficiency(bs: pd.DataFrame, cq: pd.Series, threshold: float,
                    max_points: int = 5) -> tuple[pd.Series, pd.Series]:
    """Amplification efficiency per well from the exponential phase.

    Window: cycles above 2 x threshold, up to the peak of the second
    derivative (where growth starts to slow); if that leaves fewer than three
    points, one cycle past the peak is added. At most ``max_points``.
    log10(RFU) is fitted against cycle; efficiency = 10 ** slope, so 2.0 means
    the product doubles every cycle (100 %).

    Points close to the threshold are left out on purpose: there the signal is
    so small that a few RFU of baseline error bend the slope and push the
    estimate above 2. In these fast runs only 3-5 cycles are usable, so a
    single well's value scatters by roughly +/-0.08; use the mean per amplicon.
    """
    x = bs.index.to_numpy(float)
    eff = pd.Series(np.nan, index=bs.columns, name="efficiency")
    r2 = pd.Series(np.nan, index=bs.columns, name="eff_r2")
    for w in cq.dropna().index:
        y = bs[w].to_numpy()
        d2 = np.gradient(np.gradient(pd.Series(y).rolling(3, center=True, min_periods=1).mean()))
        region = np.nonzero((x >= cq[w] - 1) & (x <= cq[w] + 10))[0]
        i_sdm = region[np.argmax(d2[region])]
        ok = (y > 2 * threshold) & (x >= cq[w] - 1)
        sel = [k for k in range(i_sdm + 1) if ok[k]]
        if len(sel) < 3:
            sel = [k for k in range(min(i_sdm + 2, len(x))) if ok[k]]
        # Very steep curves that slow down within ~2 cycles have too few clean
        # points; their value is left empty rather than fitted near the
        # threshold, which gives impossible values (> 2.3).
        sel = np.array(sel[-max_points:], dtype=int)
        if len(sel) < 3:
            continue
        lx, ly = x[sel], np.log10(y[sel])
        slope, icpt = np.polyfit(lx, ly, 1)
        resid = ly - (slope * lx + icpt)
        r2[w] = 1 - resid.var() / ly.var() if ly.var() > 0 else np.nan
        eff[w] = 10 ** slope
    return eff, r2


def melt_derivative(melt: pd.DataFrame, smooth: int = 3) -> pd.DataFrame:
    """-dF/dT, lightly smoothed with a centred moving average."""
    sm = melt.rolling(smooth, center=True, min_periods=1).mean()
    d = -np.gradient(sm.to_numpy(), sm.index.to_numpy(float), axis=0)
    return pd.DataFrame(d, index=melt.index, columns=melt.columns)


def melt_peaks(dmelt: pd.DataFrame) -> pd.Series:
    return dmelt.idxmax().rename("Tm_C")


def amplicon_groups(tm: pd.Series, gap: float = 1.0) -> pd.Series:
    """Group wells whose melt peaks lie within ``gap`` C of each other.

    Wells with the same product melt at the same temperature, so this is a
    stand-in for "same target" until wells are named.
    """
    t = tm.dropna().sort_values()
    labels, cur, prev = {}, [], None
    for w, v in t.items():
        if prev is not None and v - prev > gap:
            _flush(cur, t, labels)
            cur = []
        cur.append(w)
        prev = v
    _flush(cur, t, labels)
    return pd.Series(labels, name="amplicon").reindex(tm.index)


def _flush(wells, t, labels):
    if wells:
        lab = f"Tm {t[wells].median():.1f}"
        for w in wells:
            labels[w] = lab


def analyse(run: Run, threshold: float | None = None, baseline: str = "adaptive",
            first: int = 3, last: int = 10, span: int = 8, gap: int = 3,
            min_rise: float = 10.0, well_thresholds: dict[str, float] | None = None) -> Analysis:
    """Full pipeline: baseline -> Cq -> efficiency -> melt.

    ``baseline="adaptive"`` (default): a first pass on cycles [first, last]
    gives a rough Cq, then each amplified well gets a line fitted on the
    ``span`` cycles ending ``gap`` cycles before it. ``baseline="fixed"``:
    every well uses cycles [first, last].
    """
    if baseline == "fixed":
        bs, noise = baseline_subtract(run.amp, None, first, last)
    elif baseline == "adaptive":
        bs0, _ = baseline_subtract(run.amp, None, first, last)
        cq0, _ = call_cq(bs0, threshold, first, last, min_rise)
        bs, noise = baseline_subtract(run.amp, cq0, first, last, span, gap)
    else:
        raise ValueError(f"unknown baseline mode {baseline!r}")
    if threshold is None:
        threshold = float(10 * noise.median())
    cq, threshold = call_cq(bs, threshold, first, last, min_rise)
    eff, r2 = well_efficiency(bs, cq, threshold)
    for well, level in (well_thresholds or {}).items():
        curves = bs[[well]]
        calls, _ = call_cq(curves, level, first, last, min_rise)
        fits, fit_r2 = well_efficiency(curves, calls, level)
        cq[well], eff[well], r2[well] = calls[well], fits[well], fit_r2[well]
    dmelt = melt_derivative(run.melt)
    tm = melt_peaks(dmelt).where(cq.notna())
    return Analysis(bs, noise, threshold, cq, eff, r2, dmelt, tm, amplicon_groups(tm))


def plate_matrix(values: pd.Series) -> pd.DataFrame:
    """Reshape a per-well Series to a 16 x 24 plate."""
    return pd.DataFrame(values.reindex(WELLS).to_numpy().reshape(N_ROWS, N_COLS),
                        index=list(ROWS), columns=range(1, N_COLS + 1))
