import { beforeEach, describe, expect, it } from "vitest";

import { DESIGN_WEIGHTS, NON_HUMAN_FACTOR, assess, paperWeight } from "../src/core/evidence";
import type { Classification, PaperResult } from "../src/core/models";
import { JevBackend } from "../src/worker/decision/jev";
import { detectField } from "../src/worker/expand";
import { type Call, EPMC, JEV, json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

beforeEach(() => {
  noSleep();
});

const cls = (answer: string, design = "cohort", humans = 1): Classification => {
  const c: Classification = {
    relevance: 1, raw_answer: answer, answer_probabilities: {}, answer_confidence: 1,
    design, design_confidence: 1, design_probabilities: { [design]: 1 }, humans, answer, uncertain: false, weight: 0,
  };
  c.weight = paperWeight(c);
  return c;
};
const results = (cs: Classification[]): PaperResult[] =>
  cs.map((classification, i) => ({ paper: { source_id: `X:${i}`, title: "t", abstract: "a", publication_types: [] }, classification, error: null }));

describe("designs beyond biomedicine", () => {
  it("weights quasi-experiments between trials and cohorts, and modelling low", () => {
    expect(DESIGN_WEIGHTS.quasi_experimental).toBeLessThan(DESIGN_WEIGHTS.rct!);
    expect(DESIGN_WEIGHTS.quasi_experimental).toBeGreaterThan(DESIGN_WEIGHTS.cohort!);
    expect(DESIGN_WEIGHTS.modelling).toBeLessThan(DESIGN_WEIGHTS.cross_sectional!);
  });

  it("only penalizes non-human studies in questions about human health", () => {
    const animal = cls("yes", "cohort", 0.1);
    expect(paperWeight(animal, true)).toBeCloseTo(DESIGN_WEIGHTS.cohort! * NON_HUMAN_FACTOR);
    expect(paperWeight(animal, false)).toBeCloseTo(DESIGN_WEIGHTS.cohort!);
  });
});

describe("headline by dominant side", () => {
  it("mostly null results with some positive ones read as 'no effect', not 'mixed'", () => {
    // Caso real (vacunas, exhaustiva): 74 % en contra (casi todo «sin efecto»), 23 % a favor
    const v = assess(results([...Array(15).fill(0).map(() => cls("no_effect")), ...Array(5).fill(0).map(() => cls("yes"))]));
    expect(v.shares.against).toBeCloseTo(0.75);
    expect(v.label).toBe("no_effect");
  });

  it("a close split is mixed", () => {
    expect(assess(results([...Array(6).fill(0).map(() => cls("yes")), ...Array(5).fill(0).map(() => cls("no"))])).label).toBe("mixed");
  });

  it("support without enough weight against is likely yes; clear support is yes", () => {
    expect(assess(results([...Array(7).fill(0).map(() => cls("partial")), ...Array(2).fill(0).map(() => cls("no_effect"))])).label).toBe("likely_yes");
    expect(assess(results([...Array(9).fill(0).map(() => cls("yes")), cls("no")])).label).toBe("yes");
  });

  it("a non-conclusive majority is 'no solid evidence' unless what does conclude is lopsided (#61)", () => {
    // Masa del neutrino: muchos límites sin detección (no concluyentes) y toda la evidencia decidida a favor
    const lopsided = assess(results([...Array(12).fill(0).map(() => cls("inconclusive")), ...Array(8).fill(0).map(() => cls("yes"))]));
    expect(lopsided.shares.neutral).toBeGreaterThan(0.5);
    expect(lopsided.label).toMatch(/yes/);
    // Homeopatía: mayoría no concluyente y el resto repartido
    expect(assess(results([...Array(12).fill(0).map(() => cls("inconclusive")), ...Array(4).fill(0).map(() => cls("yes")), ...Array(4).fill(0).map(() => cls("no_effect"))])).label).toBe("no_evidence");
  });

  it("mostly harm is no or likely no", () => {
    expect(assess(results([...Array(9).fill(0).map(() => cls("no")), cls("yes")])).label).toBe("no");
  });
});

describe("field detection", () => {
  const jevField = (field: string) => (call: Call) => {
    const q = (call.body as { questions: Record<string, unknown> }).questions;
    if (q.field) return json({ answers: { field: { choice: field, probabilities: { [field]: 1 }, confidence: 0.9 } } });
    return json({
      answers: {
        relevant: { noul: 0.9 },
        answer: { choice: "yes", probabilities: { yes: 1 }, confidence: 1 },
        design: { choice: "cohort", probabilities: { cohort: 1 }, confidence: 1 },
        humans: { noul: 0.1 },
      },
    });
  };

  it("asks Jev for the field of the question", async () => {
    const m = mockFetch({ [JEV]: jevField("social") });
    expect(await detectField(new JevBackend({ apiKey: "k", url: JEV, fetchFn: m.fn }), "Does the minimum wage reduce jobs?")).toBe("social");
    expect(await detectField(null, "q")).toBeNull();
  });

  it("questions outside health do not penalize non-human studies", async () => {
    const env = testEnv({ PAPERJEV_BACKEND: "jev", TYPESAFE_API_KEY: "k" });
    for (const [field, humanFocus] of [["social", false], ["health", true]] as const) {
      const m = mockFetch({
        [JEV]: jevField(field),
        [EPMC]: json({ hitCount: 1, resultList: { result: [{ id: "1", source: "MED", title: "A study", abstractText: "a" }] } }),
      });
      const api = localApi(m.fn, env);
      const plan = await api.plan({ question: "Does the minimum wage reduce employment?" });
      expect(plan).toMatchObject({ field, human_focus: humanFocus });
      const { results: [r] } = await api.classify({ question: "Does the minimum wage reduce employment?", human_focus: plan.human_focus, papers: [{ source_id: "X:1", title: "t", abstract: "a", publication_types: [] }] });
      // Estudio «no en humanos» (humans 0,1): pesa entero fuera de salud, un 30 % en salud
      // (× 0,9 de relevancia simulada)
      expect(r!.classification!.weight).toBeCloseTo(DESIGN_WEIGHTS.cohort! * 0.9 * (humanFocus ? NON_HUMAN_FACTOR : 1));
    }
  });
});
