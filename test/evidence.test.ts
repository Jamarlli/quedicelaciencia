import { describe, expect, it } from "vitest";

import { DESIGN_WEIGHTS, NON_HUMAN_FACTOR, assess, paperWeight } from "../src/core/evidence";
import { type Classification, DESIGN_LABELS, type PaperResult, type Verdict } from "../src/core/models";
import { fixture } from "./helpers";

function cls(
  o: { answer?: string; design?: string; relevance?: number; confidence?: number; humans?: number; probs?: Record<string, number> } = {},
): Classification {
  const answer = o.answer ?? "yes";
  const design = o.design ?? "rct";
  const c: Classification = {
    relevance: o.relevance ?? 1,
    raw_answer: answer,
    answer_probabilities: { [answer]: 1 },
    answer_confidence: o.confidence ?? 1,
    design,
    design_confidence: 1,
    design_probabilities: o.probs ?? { [design]: 1 },
    humans: o.humans ?? 1,
    answer,
    uncertain: false,
    weight: 0,
  };
  c.weight = paperWeight(c);
  return c;
}

const results = (...cs: Classification[]): PaperResult[] =>
  cs.map((classification, i) => ({
    paper: { source_id: `MED:${i}`, title: "t", abstract: "a", publication_types: [] },
    classification,
    error: null,
  }));
const times = (n: number, c: Classification) => Array.from({ length: n }, () => c);

describe("paperWeight", () => {
  it("every design has a weight", () => {
    expect(new Set(Object.keys(DESIGN_WEIGHTS))).toEqual(new Set(Object.keys(DESIGN_LABELS)));
  });

  it("follows the evidence hierarchy", () => {
    expect(paperWeight(cls({ design: "meta_analysis" }))).toBeGreaterThan(paperWeight(cls({ design: "rct" })));
    expect(paperWeight(cls({ design: "rct" }))).toBeGreaterThan(paperWeight(cls({ design: "cohort" })));
    expect(paperWeight(cls({ design: "cohort" }))).toBeGreaterThan(paperWeight(cls({ design: "animal_in_vitro" })));
  });

  it("scales with relevance, confidence and humans", () => {
    const base = paperWeight(cls());
    expect(paperWeight(cls({ confidence: 0.5 }))).toBeCloseTo(base * 0.5);
    expect(paperWeight(cls({ relevance: 0.6 }))).toBeCloseTo(base * 0.6);
    expect(paperWeight(cls({ humans: 0.1 }))).toBeCloseTo(base * NON_HUMAN_FACTOR);
  });

  it("uses the design probabilities", () => {
    expect(paperWeight(cls({ design: "rct", probs: { rct: 0.5, cohort: 0.5 } }))).toBeCloseTo((0.8 + 0.55) / 2);
  });

  it("gives no weight to papers that do not answer", () => {
    expect(paperWeight(cls({ answer: "not_addressed" }))).toBe(0);
  });
});

describe("assess", () => {
  it("is insufficient with few relevant papers", () => {
    const v = assess(results(cls(), cls({ answer: "not_addressed" }), cls({ answer: "not_addressed" })));
    expect(v).toMatchObject({ label: "insufficient", certainty: "muy baja", n_relevant: 1 });
  });

  it("consistent meta-analyses give yes with high certainty", () => {
    const v = assess(results(...times(3, cls({ design: "meta_analysis" })), ...times(3, cls({ design: "rct" }))));
    expect(v).toMatchObject({ label: "yes", certainty: "alta" });
    expect(v.score).toBeCloseTo(1);
    expect(v.reviews.total).toBe(3);
    expect(v.reviews.counts.yes).toBe(3);
  });

  it("one strong study outweighs several weak ones", () => {
    const v = assess(
      results(
        cls({ answer: "no_effect", design: "meta_analysis" }),
        cls({ answer: "no_effect", design: "rct" }),
        ...times(4, cls({ answer: "yes", design: "animal_in_vitro", humans: 0 })),
      ),
    );
    expect(v.score).toBeLessThan(0);
    expect(v.label).toBe("no_effect");
  });

  it("reports null results as no effect, not as harm", () => {
    expect(assess(results(...times(5, cls({ answer: "no_effect", design: "cohort" })))).label).toBe("no_effect");
    expect(assess(results(...times(5, cls({ answer: "no", design: "cohort" })))).label).toBe("no");
  });

  it("mostly inconclusive means no solid evidence", () => {
    const v = assess(results(...times(4, cls({ answer: "inconclusive", design: "meta_analysis" })), cls({ design: "rct" })));
    expect(v.label).toBe("no_evidence");
  });

  it("split evidence is mixed with low certainty", () => {
    const v = assess(results(...times(3, cls({ design: "cohort" })), ...times(3, cls({ answer: "no", design: "cohort" }))));
    expect(v.label).toBe("mixed");
    expect(["baja", "muy baja"]).toContain(v.certainty);
  });

  it("consistent, clear observational evidence can be high certainty", () => {
    // p. ej. tabaco y cáncer: sin ensayos, pero muchas cohortes que coinciden
    expect(assess(results(...times(9, cls({ design: "cohort" })))).certainty).toBe("alta");
  });

  it("the consistency upgrade needs clear results", () => {
    expect(assess(results(...times(9, cls({ answer: "partial", design: "cohort" })))).certainty).toBe("moderada");
  });

  it("partial support is likely yes", () => {
    expect(assess(results(...times(4, cls({ answer: "partial", design: "rct" })))).label).toBe("likely_yes");
  });
});

// Veredictos de la versión Python sobre 10 preguntas reales clasificadas con Jev
describe("parity with the Python version", () => {
  const cases = fixture<{ question: string; results: PaperResult[]; expected: Verdict }[]>("verdict_parity.json");

  it.each(cases.map((c) => [c.question, c] as const))("%s", (_, c) => {
    const v = assess(c.results);
    expect(v.label).toBe(c.expected.label);
    expect(v.headline).toBe(c.expected.headline);
    expect(v.certainty).toBe(c.expected.certainty);
    expect(v.n_relevant).toBe(c.expected.n_relevant);
    expect(v.reviews).toEqual(c.expected.reviews);
    expect(v.score).toBeCloseTo(c.expected.score, 3);
    expect(v.effective_n).toBeCloseTo(c.expected.effective_n, 2);
    for (const side of ["support", "neutral", "against"] as const) {
      expect(v.shares[side]).toBeCloseTo(c.expected.shares[side], 3);
    }
    expect(v.explanation).toBe(c.expected.explanation);
  });

  it("recomputes the same weights", () => {
    for (const c of cases) {
      for (const r of c.results) {
        // ±1 en el 4.º decimal: Python redondea los empates al par (0.11115 → 0.1111) y JS hacia arriba
        if (r.classification) expect(Math.abs(paperWeight(r.classification) - r.classification.weight)).toBeLessThanOrEqual(1.01e-4);
      }
    }
  });
});
