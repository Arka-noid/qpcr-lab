import { useMemo, useState } from "react";
import { geneStability, type WellRecord } from "../core";

interface Props {
  records: WellRecord[];
  targets: string[];
  refs: string[];
  setRefs: (r: string[]) => void;
  efficiencies: Record<string, number>;
  exclude?: Set<string>;
}

const VERDICT = { ideal: "Ideal", acceptable: "Acceptable", unstable: "Unstable" };

/** Reference gene stability (geNorm M, CV), like CFX Maestro's Reference Gene Selection tool. */
export function RefGeneSelector({ records, targets, refs, setRefs, efficiencies, exclude }: Props) {
  const [cands, setCands] = useState<string[]>(() => (refs.length >= 2 ? refs : targets));
  const r = useMemo(() => geneStability(records, cands.filter((c) => targets.includes(c)), { efficiencies, excludeWells: exclude }),
    [records, cands, targets, efficiencies, exclude]);
  const good = r.genes.filter((g) => g.verdict !== "unstable").map((g) => g.target);
  const fmt = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : "–");

  return (
    <div className="card">
      <div className="card-head">
        <h2>Reference gene stability</h2>
        <button disabled={good.length < 1 || (good.length === refs.length && good.every((g) => refs.includes(g)))}
          onClick={() => setRefs(good)} title="Use every candidate rated Ideal or Acceptable as a reference gene">
          Use stable genes as references ({good.length})
        </button>
      </div>
      <div className="checks-row">
        <span className="muted small">Candidates:</span>
        {targets.map((t) => (
          <label key={t} className="pill">
            <input type="checkbox" checked={cands.includes(t)}
              onChange={(e) => setCands(e.target.checked ? [...cands, t] : cands.filter((c) => c !== t))} /> {t}
          </label>
        ))}
      </div>
      {r.warnings.length > 0 && <p className="hint">{r.warnings.join(" ")}</p>}
      {r.genes.length > 0 && (
        <>
          <table className="mt">
            <thead><tr><th>Rank</th><th>Target</th><th>geNorm M</th><th>CV</th><th>Rating</th><th></th></tr></thead>
            <tbody>
              {r.genes.map((g) => (
                <tr key={g.target}>
                  <td>{g.rank}</td><td>{g.target}</td><td>{fmt(g.m)}</td><td>{fmt(g.cv)}</td>
                  <td><span className={"verdict " + g.verdict}>{VERDICT[g.verdict]}</span></td>
                  <td className="muted small">{refs.includes(g.target) ? "reference" : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.pairwiseV.length > 0 && (
            <p className="hint">
              Pairwise variation: {r.pairwiseV.map((v) => `V${v.n}/${v.n + 1} = ${v.v.toFixed(3)}`).join(" · ")}.
              {" "}Below 0.15, adding the next gene is not needed.
            </p>
          )}
          <p className="hint">
            {r.samples.length} samples measured with every candidate. M: mean pairwise variation with the other candidates
            (Vandesompele 2002); CV of the normalised quantity (Hellemans 2007). Rated Ideal if M &lt; 0.5 and CV &lt; 0.25,
            Acceptable if M &lt; 1 and CV &lt; 0.5. These are the published limits; Maestro does not state its own.
          </p>
        </>
      )}
    </div>
  );
}
