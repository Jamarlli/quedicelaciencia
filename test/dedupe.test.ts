import { describe, expect, it } from "vitest";

import { Deduper, paperKeys, titleKey } from "../src/core/dedupe";
import type { Paper } from "../src/core/models";
import { interleave } from "../src/core/pipeline";

const paper = (o: Partial<Paper>): Paper => ({
  source_id: o.source_id ?? "X:1",
  title: o.title ?? "A study of milk intake and bone mineral density",
  abstract: o.abstract ?? "Short abstract.",
  publication_types: o.publication_types ?? [],
  ...o,
});

describe("titleKey", () => {
  it("ignores case, accents and punctuation", () => {
    expect(titleKey("Milk intake & bone mineral density: a RCT")).toBe(titleKey("milk intake bone-mineral density — a rct."));
    expect(titleKey("Café, salud ósea y leche en niños")).toBe("cafe salud osea y leche en ninos");
  });

  it("does not key short generic titles", () => {
    expect(titleKey("Editorial")).toBeNull();
    expect(titleKey("Vitamin D and bones")).toBeNull();
  });
});

describe("Deduper", () => {
  it("matches the same DOI in different case and with the doi.org prefix", () => {
    const d = new Deduper();
    expect(d.add(paper({ source_id: "MED:1", doi: "10.1000/ABC", title: "Uno" }))).not.toBeNull();
    expect(d.add(paper({ source_id: "OA:W1", doi: "https://doi.org/10.1000/abc", title: "Otro título" }))).toBeNull();
  });

  it("matches by PMID when there is no DOI", () => {
    const d = new Deduper();
    d.add(paper({ source_id: "MED:1", pmid: "123", title: "Uno" }));
    expect(d.add(paper({ source_id: "OA:W1", pmid: "123", title: "Dos" }))).toBeNull();
  });

  it("matches by title with different punctuation", () => {
    const d = new Deduper();
    d.add(paper({ source_id: "MED:1", title: "Milk intake and bone mineral acquisition in adolescent girls" }));
    expect(d.add(paper({ source_id: "S2:x", title: "Milk Intake and Bone Mineral Acquisition in Adolescent Girls." }))).toBeNull();
  });

  it("does not merge different short titles or different papers", () => {
    const d = new Deduper();
    d.add(paper({ source_id: "A", title: "Editorial" }));
    expect(d.add(paper({ source_id: "B", title: "Editorial" }))).not.toBeNull();
    expect(d.add(paper({ source_id: "C", title: "Coffee consumption and the risk of heart failure" }))).not.toBeNull();
  });

  it("merges the metadata of both records", () => {
    const d = new Deduper();
    const kept = d.add(
      paper({ source_id: "MED:1", source: "europepmc", doi: "10.1/a", abstract: "Short.", cited_by_count: 10, authors: "Doe J" }),
    )!;
    d.add(
      paper({
        source_id: "OA:W1",
        source: "openalex",
        doi: "10.1/A",
        pmid: "77",
        abstract: "A much longer and more complete abstract.",
        cited_by_count: 25,
        journal: "Nutrients",
      }),
    );
    expect(kept).toMatchObject({
      source_id: "MED:1",
      abstract: "A much longer and more complete abstract.",
      pmid: "77",
      journal: "Nutrients",
      authors: "Doe J",
      cited_by_count: 25,
      sources: ["europepmc", "openalex"],
    });
  });

  it("prefers the published version over the preprint", () => {
    const d = new Deduper();
    const kept = d.add(
      paper({ source_id: "OA:W1", title: "Coffee intake and incident heart failure risk", publication_types: ["preprint"], doi: "10.1101/2020.01.01", year: 2020 }),
    )!;
    d.add(paper({ source_id: "MED:9", title: "Coffee intake and incident heart failure risk.", publication_types: ["Journal Article"], doi: "10.1161/circ.123", journal: "Circulation", year: 2021 }));
    expect(kept).toMatchObject({ doi: "10.1161/circ.123", journal: "Circulation", year: 2021, publication_types: ["Journal Article"] });
  });

  it("links records through any shared identifier", () => {
    const d = new Deduper();
    d.add(paper({ source_id: "A", doi: "10.1/a", title: "Uno" }));
    d.add(paper({ source_id: "B", doi: "10.1/a", pmid: "5", title: "Dos" })); // aporta el PMID al registro A
    expect(d.add(paper({ source_id: "C", pmid: "5", title: "Tres" }))).toBeNull();
    expect(d.has(paper({ source_id: "D", pmid: "5", title: "Cuatro" }))).toBe(true);
  });

  it("gives every paper at least one key", () => {
    expect(paperKeys(paper({ source_id: "Z:9", title: "Short" }))).toEqual(["id:Z:9"]);
  });
});

it("interleave keeps one record per paper across sources", () => {
  const epmc = [paper({ source_id: "MED:1", source: "europepmc", pmid: "1", title: "Uno" })];
  const oa = [
    paper({ source_id: "OA:W1", source: "openalex", pmid: "1", title: "Uno", cited_by_count: 9 }),
    paper({ source_id: "OA:W2", source: "openalex", title: "Otro paper distinto sobre leche y huesos" }),
  ];
  const out = interleave(epmc, oa);
  expect(out.map((p) => p.source_id)).toEqual(["MED:1", "OA:W2"]);
  expect(out[0]).toMatchObject({ cited_by_count: 9, sources: ["europepmc", "openalex"] });
});
