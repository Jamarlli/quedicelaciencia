import { beforeEach, describe, expect, it } from "vitest";

import { SNOWBALL_MAX, SearchSession, VIA_REVIEW } from "../src/core/pipeline";
import { createApp } from "../src/worker/app";
import { referencesPage, resolveDois } from "../src/worker/references";
import { type Call, EPMC, JEV, OA, json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

beforeEach(() => {
  noSleep();
});

const work = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `https://openalex.org/W${i}`,
  title: `Referenced study ${i}`,
  abstract_inverted_index: { abstract: [0] },
  ...extra,
});

describe("worker", () => {
  it("resolves DOIs to OpenAlex ids, ignoring the ones that fail", async () => {
    const m = mockFetch({
      [`${OA}/doi:10.1%2Fa`]: json({ id: "https://openalex.org/W11" }),
      [`${OA}/doi:10.1%2Fb`]: new Response("", { status: 404 }),
    });
    expect(await resolveDois(m.fn, OA, "k", ["10.1/a", "10.1/b"])).toEqual(["W11"]);
    expect(m.calls[0]!.url.searchParams.get("select")).toBe("id");
  });

  it("asks for the references of several reviews at once, most cited first", async () => {
    const m = mockFetch({ [OA]: json({ meta: { count: 2, next_cursor: "n2" }, results: [work(1), work(2)] }) });
    const page = await referencesPage(m.fn, OA, "k", ["W11", "W12", "bad"], undefined, 15);
    const p = m.calls[0]!.url.searchParams;
    expect(p.get("filter")).toBe("cited_by:W11|W12,has_abstract:true,type:article|review|preprint,is_retracted:false");
    expect(p.get("sort")).toBe("cited_by_count:desc");
    expect(page.papers.map((x) => x.source_id)).toEqual(["OA:W1", "OA:W2"]);
    expect(page.next_cursor).toBe("n2");
  });

  it("validates /api/references", async () => {
    const app = createApp({ fetchFn: mockFetch({}).fn });
    const post = (body: unknown) =>
      app.request("/api/references", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, testEnv());
    expect((await post({})).status).toBe(422);
    expect((await post({ openalex_ids: ["X1"] })).status).toBe(422);
    expect((await post({ dois: Array.from({ length: 6 }, (_, i) => `10.1/${i}`) })).status).toBe(422);
  });
});

// ---- en la búsqueda exhaustiva

/** Jev simulado: los papers con «Review» en el título son meta-análisis relevantes. */
const jev = (call: Call) => {
  const title = (call.body as { state: { title: string } }).state.title;
  const review = title.includes("Review");
  return json({
    answers: {
      relevant: { noul: 0.9 },
      answer: { choice: "yes", probabilities: { yes: 1 }, confidence: 0.9 },
      design: { choice: review ? "meta_analysis" : "rct", probabilities: { [review ? "meta_analysis" : "rct"]: 1 }, confidence: 0.9 },
      humans: { noul: 0.9 },
    },
  });
};

function setup(references: ((call: Call) => Response) | Response) {
  const epmc = [
    { id: "1", source: "MED", title: "A Systematic Review of milk and bone", abstractText: "a", doi: "10.1/review" },
    { id: "2", source: "MED", title: "Milk trial in children number two", abstractText: "a" },
  ];
  const m = mockFetch({
    [`${OA}/doi:`]: json({ id: "https://openalex.org/W500" }),
    [OA]: references,
    [EPMC]: json({ hitCount: 2, resultList: { result: epmc } }),
    [JEV]: jev,
  });
  const api = localApi(m.fn, testEnv({ PAPERJEV_BACKEND: "jev", TYPESAFE_API_KEY: "k" }));
  const s = new SearchSession(api, { question: "Is milk good for bones?", limit: 10, backend: "jev", sources: ["europepmc"] });
  return { s, m };
}

describe("snowballing in the exhaustive search", () => {
  it("first adds the studies cited by the relevant systematic reviews", async () => {
    const { s, m } = setup(json({ meta: { count: 3, next_cursor: null }, results: [work(1), work(2), work(3)] }));
    await s.quick();
    const result = await s.exhaustive({ max: 100 });
    const viaReview = result.results.filter((r) => r.paper.via === VIA_REVIEW);
    expect(viaReview.map((r) => r.paper.source_id).sort()).toEqual(["OA:W1", "OA:W2", "OA:W3"]);
    const refCall = m.calls.find((c) => c.url.searchParams.get("filter")?.startsWith("cited_by:"))!;
    expect(refCall.url.searchParams.get("filter")).toContain("cited_by:W500");
    expect(result.exhaustive_done).toBe(true);
  });

  it("does not repeat papers already analyzed", async () => {
    const dup = work(9, { doi: "https://doi.org/10.1/review", title: "A Systematic Review of milk and bone" });
    const { s } = setup(json({ meta: { count: 2, next_cursor: null }, results: [dup, work(4)] }));
    await s.quick();
    const result = await s.exhaustive({ max: 100 });
    expect(result.results.filter((r) => r.paper.via === VIA_REVIEW).map((r) => r.paper.source_id)).toEqual(["OA:W4"]);
  });

  it("is capped", async () => {
    let n = 0;
    const { s } = setup(() => {
      const results = Array.from({ length: 15 }, () => work(1000 + n++));
      return json({ meta: { count: 10_000, next_cursor: `c${n}` }, results });
    });
    await s.quick();
    const result = await s.exhaustive({ max: 1000 });
    expect(result.results.filter((r) => r.paper.via === VIA_REVIEW)).toHaveLength(SNOWBALL_MAX);
  });

  it("if it fails, the exhaustive search goes on and says so", async () => {
    const { s } = setup(new Response("boom", { status: 400 }));
    await s.quick();
    const result = await s.exhaustive({ max: 100 });
    expect(result.notices.some((n) => n.includes("referencias de las revisiones"))).toBe(true);
    expect(result.exhaustive_done).toBe(true);
  });
});
