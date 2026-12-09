import { describe, expect, it } from "vitest";

import { mergeInto } from "../src/core/dedupe";
import { REVIEWS_TIEBREAK_MIN, assess, paperWeight } from "../src/core/evidence";
import type { Classification, Paper, PaperResult } from "../src/core/models";
import { RETRACTED_TYPE, authorGroups, authorKey, isRetracted } from "../src/core/reliability";
import { plainSummary } from "../src/core/summary";
import { parseWork } from "../src/worker/openalex";
import { parsePaper } from "../src/worker/semanticscholar";

const cls = (answer: string, design = "cohort"): Classification => {
  const c: Classification = {
    relevance: 1, raw_answer: answer, answer_probabilities: {}, answer_confidence: 1,
    design, design_confidence: 1, design_probabilities: { [design]: 1 }, humans: 1, answer, uncertain: false, weight: 0,
  };
  c.weight = paperWeight(c);
  return c;
};
let id = 0;
const res = (answer: string, o: { authors?: string; design?: string; types?: string[]; title?: string } = {}): PaperResult => ({
  paper: { source_id: `X:${++id}`, title: o.title ?? `Study ${id}`, abstract: "a", publication_types: o.types ?? [], authors: o.authors ?? `Author${id} A, Other${id} B`, year: 2020 },
  classification: cls(answer, o.design),
  error: null,
});
const many = (n: number, answer: string, o: Parameters<typeof res>[1] = {}) => Array.from({ length: n }, () => res(answer, o));

describe("author identity", () => {
  it("normalizes Europe PMC and full-name formats to the same key", () => {
    expect(authorKey("Geier MR")).toBe("geier m");
    expect(authorKey("Mark R. Geier")).toBe("geier m");
    expect(authorKey("Soedamah-Muthu SS.")).toBe("soedamah-muthu s");
    expect(authorKey("Plato")).toBeNull();
  });

  it("groups papers sharing at least two authors, also through chains; one shared author is not enough", () => {
    const p = (authors: string): Paper => ({ source_id: authors, title: "t", abstract: "a", publication_types: [], authors });
    const groups = authorGroups([
      p("Geier MR, Geier DA"), p("Mark R. Geier, David A. Geier, Kern JK"), p("Geier DA, Kern JK"),
      p("Wang Y, Smith J"), p("Wang Y, Brown K"), p("Wang Y, Lee C"),
    ]);
    expect(groups).toEqual([[0, 1, 2]]);
  });
});

describe("reliability corrections in the verdict", () => {
  it("retracted papers do not count", () => {
    const retracted = many(6, "yes", { types: [RETRACTED_TYPE] });
    const v = assess([...retracted, ...many(6, "no_effect")]);
    expect(v.label).toBe("no_effect");
    expect(v.corrections[0]).toMatchObject({ kind: "retracted", factor: 0, papers: retracted.map((r) => r.paper.source_id) });
    expect(isRetracted({ source_id: "x", title: "RETRACTED: A study", abstract: "", publication_types: [] })).toBe(true);
  });

  it("a prolific author group counts as √n papers, not n", () => {
    // 16 «sí» del mismo grupo frente a 8 «sin efecto» independientes: sin corrección ganaría el «sí»
    const group = many(16, "yes", { authors: "Geier MR, Geier DA" });
    const v = assess([...group, ...many(8, "no_effect")]);
    const k = v.corrections.find((c) => c.kind === "author_group")!;
    expect(k.factor).toBeCloseTo(0.25);
    expect(k.text).toContain("16 papers del mismo grupo de autores (Geier MR");
    // 16 × 0,25 = 4 papers equivalentes frente a 8 × 0,55… en contra
    expect(v.shares.support).toBeCloseTo(4 / 12);
    expect(v.label).toBe("no_effect");
  });

  it("a split with many systematic reviews follows the reviews", () => {
    const reviews = [...many(3, "yes", { design: "meta_analysis" }), ...many(3, "no_effect", { design: "meta_analysis" }), ...many(REVIEWS_TIEBREAK_MIN - 6 + 4, "inconclusive", { design: "meta_analysis" })];
    const studies = [...many(20, "yes", { design: "rct" }), ...many(20, "no", { design: "rct" })];
    const v = assess([...reviews, ...studies]);
    expect(v.label).toBe("no_evidence");
    expect(v.corrections.at(-1)).toMatchObject({ kind: "reviews_tiebreak" });
    expect(v.corrections.at(-1)!.text).toContain(`${reviews.length} revisiones sistemáticas`);
    // Con pocas revisiones, el titular sigue dividido
    expect(assess([...reviews.slice(0, 6), ...studies]).label).toBe("mixed");
  });

  it("the plain summary does not cite retracted papers", () => {
    const retracted = res("yes", { design: "meta_analysis", types: [RETRACTED_TYPE] });
    const rs = [retracted, ...many(9, "yes")];
    const s = plainSummary(assess(rs), rs)!;
    expect(s.citations.map((c) => c.source_id)).not.toContain(retracted.paper.source_id);
  });
});

describe("reliability data from the sources", () => {
  it("OpenAlex marks retracted works; Semantic Scholar gives authors", () => {
    const w = parseWork({ id: "https://openalex.org/W1", title: "T", abstract_inverted_index: { Hi: [0] }, type: "article", is_retracted: true })!;
    expect(w.publication_types).toEqual(["article", RETRACTED_TYPE]);
    const p = parsePaper({ paperId: "1", title: "T", abstract: "a", authors: [{ name: "Mark R. Geier" }, { name: "David A. Geier" }] })!;
    expect(p.authors).toBe("Mark R. Geier, David A. Geier");
  });

  it("a retraction seen in any source survives deduplication", () => {
    const preprint: Paper = { source_id: "A", title: "T", abstract: "a", publication_types: ["preprint", RETRACTED_TYPE] };
    mergeInto(preprint, { source_id: "B", title: "T", abstract: "a", publication_types: ["Journal Article"] });
    expect(preprint.publication_types).toEqual(["Journal Article", RETRACTED_TYPE]);
    const published: Paper = { source_id: "C", title: "T", abstract: "a", publication_types: ["Journal Article"] };
    mergeInto(published, { source_id: "D", title: "T", abstract: "a", publication_types: ["article", RETRACTED_TYPE] });
    expect(isRetracted(published)).toBe(true);
  });
});
