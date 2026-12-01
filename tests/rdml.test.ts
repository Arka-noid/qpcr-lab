import { writeFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { analyse, applyDilutionSeries, applyToWells, readZpcr, toRdmlFile, toRdmlXml, wellIndex, N_WELLS, type Layout } from "../src/core";
import { buildZpcr, type SynthWell } from "./synthetic";

const wells: (SynthWell | undefined)[] = new Array(N_WELLS).fill(undefined);
for (const w of ["A1", "A2", "B1", "B2"]) wells[wellIndex(w)] = { n0: 1e-3, tm: 80 };
for (const w of ["C1", "C2", "C3"]) wells[wellIndex(w)] = { n0: 1e-2 / 10 ** (Number(w[1]) - 1), tm: 80 };
const run = readZpcr(buildZpcr({ wells, noise: 1 }), "plate <1> & co.zpcr");
const an = analyse(run);
let layout: Layout = applyToWells({}, ["A1", "A2"], { sample: "S1", target: "GAPDH", type: "Unknown", condition: "ctrl" }).layout;
layout = applyToWells(layout, ["B1", "B2"], { sample: "S2", target: "IL6", type: "Unknown", condition: "treated" }).layout;
layout = applyToWells(layout, ["D1"], { target: "IL6", type: "NTC" }).layout;
layout = applyToWells(applyDilutionSeries(layout, ["C1", "C2", "C3"], { start: 1e4, factor: 10, replicates: 1, order: "row" }), ["C1", "C2", "C3"], { target: "IL6" }).layout;
const plates = [{ name: run.name, run, an, layout, exclude: new Set(["A2"]), method: "adaptive baseline" }];
const opts = { app: "0.1.0", references: ["GAPDH"], efficiencies: { IL6: 1.93 }, date: new Date("2026-12-01T09:00:00Z") };

describe("RDML export", () => {
  const xml = toRdmlXml(plates, opts);

  it("declares RDML 1.3 with samples, targets and one run", () => {
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<rdml version="1.3" xmlns="http:\/\/www.rdml.org">/);
    expect(xml).toContain(`<sample id="S1">\n<annotation><property>condition</property><value>ctrl</value></annotation>\n<type>unkn</type>`);
    expect(xml).toContain(`<sample id="Std 10000">\n<type>std</type>\n<quantity><value>10000</value><unit>other</unit></quantity>`);
    expect(xml).toContain(`<sample id="NTC">\n<type>ntc</type>`);
    expect(xml).toContain(`<target id="GAPDH"><type>ref</type>`);
    expect(xml).toMatch(/<target id="IL6"><type>toi<\/type>\n<amplificationEfficiencyMethod>.*<amplificationEfficiency>1.93<\/amplificationEfficiency>/);
    expect(xml).toContain(`<run id="plate &lt;1&gt; &amp; co">`);
  });

  it("writes each named well with Cq, melt peak, exclusion and all data points", () => {
    expect((xml.match(/<react /g) ?? []).length).toBe(8);
    const a2 = xml.slice(xml.indexOf('<react id="2">'), xml.indexOf("</react>", xml.indexOf('<react id="2">')));
    expect(a2).toContain(`<cq>${Number(an.cq[1].toPrecision(7))}</cq>`);
    expect(a2).toContain("<excl>excluded in QC</excl>");
    expect((a2.match(/<adp>/g) ?? []).length).toBe(40);
    expect((a2.match(/<mdp>/g) ?? []).length).toBe(run.temps.length);
    const d1 = xml.slice(xml.indexOf(`<react id="${wellIndex("D1") + 1}">`));
    expect(d1.slice(0, 200)).not.toContain("<cq>"); // NTC without Cq
    expect(xml).not.toContain('<react id="384">');
  });

  it("packs rdml_data.xml into a zip", () => {
    const z = unzipSync(toRdmlFile(plates, opts));
    expect(Object.keys(z)).toEqual(["rdml_data.xml"]);
    expect(strFromU8(z["rdml_data.xml"])).toBe(xml);
  });

  it("exports every well under its name when the plate has no layout", () => {
    const bare = toRdmlXml([{ name: "bare", run, an, layout: {} }], opts);
    expect((bare.match(/<react /g) ?? []).length).toBe(384);
    expect(bare).toContain(`<sample id="P24">`);
  });

  it.skipIf(!process.env.RDML_OUT)("writes a sample file for external validation", () => {
    writeFileSync(process.env.RDML_OUT!, toRdmlFile(plates, opts));
  });
});
