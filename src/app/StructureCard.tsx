import { useState } from "react";
import { ROWS, detectStructure, matchAssays, proposeLayout, type Analysis, type Assay, type Layout, type PlateStructure } from "../core";

interface Props {
  an: Analysis;
  layout: Layout;
  assays: Assay[];
  onApply: (l: Layout) => void;          // goes through the editor's change(), so Undo works
  onSelectWells: (wells: string[]) => void;
  onOpenLibrary: () => void;
}

/** Finds target blocks from melt peaks and proposes a layout skeleton to rename. */
export function StructureCard({ an, layout, assays, onApply, onSelectWells, onOpenLibrary }: Props) {
  const [st, setSt] = useState<PlateStructure | "none" | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const [samples, setSamples] = useState("");
  const [keep, setKeep] = useState(true);
  const [msg, setMsg] = useState("");

  const cols = (st: PlateStructure) => st.orientation === "cols";
  const lineLabel = (s: PlateStructure, lines: number[]) => {
    const f = (L: number) => (cols(s) ? String(L + 1) : ROWS[L]);
    const word = cols(s) ? (lines.length > 1 ? "Cols" : "Col") : lines.length > 1 ? "Rows" : "Row";
    return `${word} ${f(lines[0])}${lines.length > 1 ? "–" + f(lines[lines.length - 1]) : ""}`;
  };
  const sampleLabel = (s: PlateStructure, L: number) => (cols(s) ? ROWS[L] : String(L + 1));

  const detect = () => {
    setMsg("");
    const s = detectStructure(an);
    if (!s) { setSt("none"); return; }
    setSt(s);
    setNames(nameBlocks(s, assays));
    setSamples(s.sampleLines.map((L) => `Sample ${sampleLabel(s, L)}`).join("\n"));
  };

  const apply = (s: PlateStructure) => {
    const sampleNames = samples.split("\n").map((x) => x.trim());
    const proposal = proposeLayout(s, names.map((n) => n.trim()), sampleNames);
    const n = Object.keys(proposal).length;
    const kept = keep ? Object.keys(proposal).filter((w) => layout[w]).length : 0;
    onApply(keep ? { ...proposal, ...layout } : { ...layout, ...proposal });
    setMsg(`Named ${n - kept} well(s)` + (kept ? `; ${kept} already named were kept` : "") + ". Undo reverts it.");
    setSt(null);
  };

  const nSampleLines = st && st !== "none" ? st.sampleLines.length : 0;
  const nSampleNames = samples.split("\n").filter((x) => x.trim()).length;
  const dupNames = names.filter((n, i) => n.trim() && names.findIndex((m) => m.trim() === n.trim()) !== i);

  return (
    <div className="card structure">
      <h2>Suggest layout from the data</h2>
      {st === null && (
        <>
          <p className="hint">Wells with the same product melt at the same temperature. This finds blocks of columns (or rows)
            that share a melt peak, one target per block, and one sample per row (or column), then lets you name them.</p>
          <div className="btns"><button type="button" onClick={detect}>Detect plate structure</button></div>
          {msg && <p className="hint ok">{msg}</p>}
        </>
      )}
      {st === "none" && (
        <>
          <p className="hint">Too few amplified wells with a melt peak to find a structure.</p>
          <div className="btns"><button type="button" onClick={() => setSt(null)}>OK</button></div>
        </>
      )}
      {st && st !== "none" && (
        <form onSubmit={(e) => { e.preventDefault(); apply(st); }}>
          <p className="hint summary">
            <b>{st.blocks.length}</b> target{st.blocks.length === 1 ? "" : "s"} in blocks of {st.replicates}{" "}
            {cols(st) ? "columns" : "rows"} · <b>{st.sampleLines.length}</b> sample{st.sampleLines.length === 1 ? "" : "s"} (
            {cols(st) ? "rows" : "columns"} {sampleLabel(st, st.sampleLines[0])}–{sampleLabel(st, st.sampleLines[st.sampleLines.length - 1])})
            {st.unassigned.length > 0 && <> · <button type="button" className="linklike" onClick={() => onSelectWells(st.unassigned)}
              title="Wells inside the blocks that did not amplify; they are left empty">{st.unassigned.length} unamplified well{st.unassigned.length === 1 ? "" : "s"}</button> left empty</>}
          </p>
          <div className="blocks">
            {st.blocks.map((b, k) => {
              const matches = matchAssays(b.tm, assays);
              return (
                <div key={k} className="block">
                  <button type="button" className="linklike lines" onClick={() => onSelectWells(b.wells)} title="Select these wells on the plate">
                    {lineLabel(st, b.lines)}
                  </button>
                  <span className="muted tm">{b.tm.toFixed(1)} °C</span>
                  <input value={names[k] ?? ""} list="dl-target" aria-label={`Target for ${lineLabel(st, b.lines)}`}
                    className={dupNames.includes(names[k]) ? "dup" : ""}
                    onChange={(e) => setNames(names.map((n, i) => (i === k ? e.target.value : n)))} />
                  {matches.length > 1 && (
                    <span className="alts">or {matches.filter((m) => m.assay.name !== names[k]).map((m) => (
                      <button key={m.assay.name} type="button" className="suggest" title={`Library Tm ${m.assay.tm} °C`}
                        onClick={() => setNames(names.map((n, i) => (i === k ? m.assay.name : n)))}>{m.assay.name}</button>
                    ))}</span>
                  )}
                </div>
              );
            })}
          </div>
          {dupNames.length > 0 && <p className="hint warn-text">Several blocks share a name ({[...new Set(dupNames)].join(", ")}); their wells will be pooled as one target.</p>}
          {!assays.some((a) => a.tm !== null) && (
            <p className="hint">Names are placeholders. With expected Tm values in the{" "}
              <button type="button" className="linklike" onClick={onOpenLibrary}>assay library</button>, blocks are named for you.</p>
          )}
          <label className="samples">Sample names, one per line, {cols(st) ? "top to bottom" : "left to right"}{" "}
            <span className={nSampleNames === nSampleLines ? "muted" : "warn-text"}>({nSampleNames} of {nSampleLines})</span>
            <textarea rows={Math.min(8, nSampleLines)} value={samples} onChange={(e) => setSamples(e.target.value)} spellCheck={false} />
          </label>
          <label className="opt"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep names already on the plate</label>
          <div className="btns">
            <button type="submit" className="primary">Apply to plate</button>
            <button type="button" onClick={() => setSt(null)}>Cancel</button>
          </div>
          <p className="hint">Only wells that amplified are named; type and condition can be set afterwards.</p>
        </form>
      )}
    </div>
  );
}

/**
 * One library name per block, closest Tm first and each name used once, so
 * neighbouring blocks that melt alike get different names (in plate order);
 * blocks left without a match get "Target k". The alternatives stay offered.
 */
function nameBlocks(s: PlateStructure, assays: Assay[]): string[] {
  const pairs = s.blocks.flatMap((b, k) => matchAssays(b.tm, assays).map((m, rank) => ({ k, name: m.assay.name, d: Math.abs(m.delta), rank })))
    .sort((a, b) => a.d - b.d || a.k - b.k || a.rank - b.rank);
  const out: (string | null)[] = s.blocks.map(() => null);
  const used = new Set<string>();
  for (const p of pairs) {
    if (out[p.k] !== null || used.has(p.name)) continue;
    out[p.k] = p.name;
    used.add(p.name);
  }
  // placeholders must not collide with library names given to other blocks
  return out.map((n, k) => n ?? (used.has(`Target ${k + 1}`) ? `Block ${k + 1}` : `Target ${k + 1}`));
}
