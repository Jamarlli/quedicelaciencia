import { expect, it } from "vitest";

import { ANSWER_LABELS, DESIGN_LABELS, type Paper } from "../src/core/models";
import { DESIGN_WEIGHTS } from "../src/core/evidence";
import { PHYSICAL_QUESTIONS, QUESTIONS, classifyPaper, modelKey, questionsFor, toClassification } from "../src/worker/classify";
import { type Answer, DecisionError, type DecisionModel } from "../src/worker/decision/base";

const PAPER: Paper = { source_id: "MED:1", title: "Milk and bone", abstract: "Milk increased BMD.", publication_types: [] };

function answers(relevance = 0.9, choice = "yes", confidence = 0.8): Record<string, Answer> {
  return {
    relevant: { type: "noul", p_yes: relevance },
    answer: { type: "choice", choice, probabilities: { [choice]: 1 }, confidence },
    design: { type: "choice", choice: "rct", probabilities: { rct: 1 }, confidence: 0.9 },
    humans: { type: "noul", p_yes: 0.95 },
  };
}

it("the questions match the labels", () => {
  expect(new Set(Object.keys(QUESTIONS.answer.criteria))).toEqual(new Set(Object.keys(ANSWER_LABELS)));
  expect(new Set(Object.keys(PHYSICAL_QUESTIONS.answer.criteria))).toEqual(new Set(Object.keys(ANSWER_LABELS)));
  // Entre las dos variantes (general y ciencias físicas) cubren todos los diseños, y todos pesan
  const designs = new Set([...Object.keys(QUESTIONS.design.criteria), ...Object.keys(PHYSICAL_QUESTIONS.design.criteria)]);
  expect(designs).toEqual(new Set(Object.keys(DESIGN_LABELS)));
  for (const d of designs) expect(DESIGN_WEIGHTS[d]).toBeGreaterThan(0);
});

it("physical-science questions use their own variant and cache key (#61)", () => {
  expect(questionsFor("physical")).toBe(PHYSICAL_QUESTIONS);
  expect(questionsFor("health")).toBe(QUESTIONS);
  expect(questionsFor(null)).toBe(QUESTIONS);
  expect(modelKey("jev-latest", "physical")).toBe("jev-latest+physical2");
  expect(modelKey("jev-latest", "social")).toBe("jev-latest");
});

it("keeps the answer of a relevant paper and computes its weight", () => {
  const c = toClassification(answers());
  expect(c.answer).toBe("yes");
  expect(c.uncertain).toBe(false);
  expect(c.weight).toBeCloseTo(0.8 * 0.9 * 0.8);
});

it("an irrelevant paper becomes not_addressed but keeps the raw answer", () => {
  const c = toClassification(answers(0.2, "no"));
  expect(c.answer).toBe("not_addressed");
  expect(c.raw_answer).toBe("no");
  expect(c.weight).toBe(0);
});

it("flags low confidence", () => {
  expect(toClassification(answers(0.9, "yes", 0.3)).uncertain).toBe(true);
});

it("captures backend errors per paper", async () => {
  const broken: DecisionModel = {
    name: "broken",
    decide: async () => {
      throw new DecisionError("boom");
    },
  };
  const result = await classifyPaper(PAPER, "q", broken);
  expect(result.classification).toBeNull();
  expect(result.error).toBe("boom");
});
