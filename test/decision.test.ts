import { beforeEach, describe, expect, it } from "vitest";

import { DecisionError, type Question } from "../src/worker/decision/base";
import { FakeBackend } from "../src/worker/decision/fake";
import { JevBackend } from "../src/worker/decision/jev";
import { JEV, json, mockFetch, noSleep } from "./helpers";

const QUESTIONS: Record<string, Question> = {
  relevant: { type: "noul", instructions: "Is it relevant?" },
  answer: { type: "choice", instructions: "What does it answer?", criteria: { yes: "Supports", no: "Refutes" } },
  size: { type: "score", instructions: "Sample size?", criteria: ["small", "medium", "large"] },
};
// Formato documentado en https://docs.typesafe.ai/primitives
const JEV_RESPONSE = {
  model: "jev-latest",
  answers: {
    relevant: { noul: 0.92 },
    answer: { choice: "no", probabilities: { yes: 0.1, no: 0.9 }, confidence: 0.84 },
    size: {
      score: 1.3,
      legend: { "0": "small", "1": "medium", "2": "large" },
      probabilities: [0.15, 0.72, 0.13],
      confidence: 0.61,
    },
  },
  usage: { input_tokens: 120, output_tokens: 0 },
};

const jev = (fetchFn: typeof fetch, extra = {}) => new JevBackend({ apiKey: "k", url: JEV, fetchFn, ...extra });

describe("JevBackend", () => {
  beforeEach(() => {
    noSleep();
  });

  it("sends the documented payload and parses answers", async () => {
    const m = mockFetch({ [JEV]: json(JEV_RESPONSE) });
    const answers = await jev(m.fn).decide({ title: "t" }, QUESTIONS);

    const call = m.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.headers.get("Authorization")).toBe("Bearer k");
    const body = call.body as { model: string; state: unknown; questions: Record<string, unknown> };
    expect(body.model).toBe("jev-latest");
    expect(body.state).toEqual({ title: "t" });
    expect(body.questions.answer).toEqual({
      type: "choice",
      instructions: "What does it answer?",
      criteria: { yes: "Supports", no: "Refutes" },
    });
    expect((body.questions.size as { criteria: string[] }).criteria).toEqual(["small", "medium", "large"]);
    expect(answers.relevant).toEqual({ type: "noul", p_yes: 0.92 });
    expect(answers.answer).toMatchObject({ choice: "no", confidence: 0.84 });
    expect(answers.size).toMatchObject({ type: "score", score: 1.3 });
  });

  it.each([429, 529])("retries on %i (rate limit / overload)", async (status) => {
    const m = mockFetch({ [JEV]: [new Response("", { status }), json(JEV_RESPONSE)] });
    await jev(m.fn).decide("s", QUESTIONS);
    expect(m.calls).toHaveLength(2);
  });

  it("gives up after max retries", async () => {
    const m = mockFetch({ [JEV]: new Response("", { status: 503 }) });
    await expect(jev(m.fn).decide("s", QUESTIONS)).rejects.toThrow(/503/);
    expect(m.calls).toHaveLength(4);
  });

  it("raises on auth errors without retrying", async () => {
    const m = mockFetch({ [JEV]: new Response("bad key", { status: 401 }) });
    await expect(jev(m.fn).decide("s", QUESTIONS)).rejects.toThrow(/401/);
    expect(m.calls).toHaveLength(1);
  });

  it("raises on a missing answer", async () => {
    const m = mockFetch({ [JEV]: json({ answers: {} }) });
    await expect(jev(m.fn).decide("s", QUESTIONS)).rejects.toBeInstanceOf(DecisionError);
  });

  it("requires an API key", () => {
    expect(() => new JevBackend({ apiKey: "" })).toThrow(DecisionError);
  });

  it("stops at the per-invocation request budget", async () => {
    const m = mockFetch({ [JEV]: new Response("", { status: 529 }) });
    await expect(jev(m.fn, { requestBudget: 2 }).decide("s", QUESTIONS)).rejects.toThrow(/Límite de peticiones/);
    expect(m.calls).toHaveLength(2);
  });
});

it("FakeBackend is deterministic and well typed", async () => {
  const fake = new FakeBackend();
  const a1 = await fake.decide({ x: 1, y: 2 }, QUESTIONS);
  expect(await fake.decide({ y: 2, x: 1 }, QUESTIONS)).toEqual(a1);
  const relevant = a1.relevant as { p_yes: number };
  expect(relevant.p_yes).toBeGreaterThanOrEqual(0);
  expect(relevant.p_yes).toBeLessThanOrEqual(1);
  const answer = a1.answer as { choice: string; probabilities: Record<string, number> };
  expect(["yes", "no"]).toContain(answer.choice);
  expect(Math.abs(Object.values(answer.probabilities).reduce((a, b) => a + b, 0) - 1)).toBeLessThan(0.01);
  expect((a1.size as { probabilities: number[] }).probabilities).toHaveLength(3);
});
