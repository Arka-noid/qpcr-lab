"""Write the Python reference results for one .zpcr file as JSON.

Used by tests/parity.test.ts to check the TypeScript port gives the same
numbers. Output goes to a folder you choose (by default local-data/, which
git ignores): results computed from real lab runs never enter the repository.

    uv run --with numpy --with pandas python reference/export_reference.py RUN.zpcr [OUT_DIR]
"""

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import qpcr_reader as q  # noqa: E402


def clean(values):
    return [None if (v is None or (isinstance(v, float) and math.isnan(v))) else float(v) for v in values]


def main(path: str, out_dir: str = "local-data") -> None:
    run = q.read_zpcr(path)
    an = q.analyse(run)
    res = {
        "file": Path(path).name,
        "threshold": an.threshold,
        "well_factors": clean(run.well_factors) if run.well_factors is not None else None,
        "cq": clean(an.cq.reindex(q.WELLS)),
        "efficiency": clean(an.efficiency.reindex(q.WELLS)),
        "tm": clean(an.tm.reindex(q.WELLS)),
        "amplicon": [None if not isinstance(v, str) else v for v in an.amplicon.reindex(q.WELLS)],
        "noise": clean(an.noise.reindex(q.WELLS)),
        "bs_cycle20": clean(an.bs.loc[20].reindex(q.WELLS)),
    }
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    dest = out / (Path(path).stem + ".reference.json")
    dest.write_text(json.dumps(res))
    print(dest)


if __name__ == "__main__":
    main(*sys.argv[1:])
