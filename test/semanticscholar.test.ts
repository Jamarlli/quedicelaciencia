import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../src/core/models";
import { fetchMixed, pacing, searchSorted } from "../src/core/pipeline";
import { createApp } from "../src/worker/app";
import { parsePaper, searchPage, toPlainQuery } from "../src/worker/semanticscholar";
import { EPMC, OA, json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

const S2 = "https://s2.test/paper/search";
// Formato de https://api.semanticscholar.org/api-docs/graph#tag/Paper-Data/operation/get_graph_paper_relevance_search
const RESPONSE = {
  total: 2,
  offset: 0,
  next: 2,
  data: [
    {
      paperId: "abc123",
      title: "Minimum wages and employment",
      abstract: "We find small effects &amp; no job losses.",
      externalIds: { DOI: "10.3386/W4509", PubMed: "111" },
      year: 1994,
      venue: "American Economic Review",
      citationCount: 3000,
      publicationTypes: ["JournalArticle"],
    },
    { paperId: "noabs", title: "Sin abstract", abstract: null },
  ],
};
const req = { query: "(minimum OR minimums) AND (wage OR wages) AND employment", pageSize: 15 };

let pauses: number[] = [];
beforeEach(() => {
  noSleep();
  pauses = [];
  vi.spyOn(pacing, "sleep").mockImplementation(async (ms) => {
    pauses.push(ms);
  });
});

it("turns the boolean query into plain search terms", () => {
  expect(toPlainQuery(req.query)).toBe("minimum wage employment");
  expect(toPlainQuery('"vitamin c" AND (cold OR colds)')).toBe("vitamin c cold");
});

it("maps a paper", () => {
  expect(parsePaper(RESPONSE.data[0]!)).toMatchObject({
    source_id: "S2:abc123",
    source: "semanticscholar",
    abstract: "We find small effects & no job losses.",
    doi: "10.3386/w4509",
    pmid: "111",
    journal: "American Economic Review",
    cited_by_count: 3000,
    publication_types: ["JournalArticle"],
    url: "https://doi.org/10.3386/w4509",
  });
  expect(parsePaper(RESPONSE.data[1]!)).toBeNull();
});

describe("searchPage", () => {
  it("sends the key, paginates by offset and skips papers without abstract", async () => {
    const m = mockFetch({ [S2]: json(RESPONSE) });
    const page = await searchPage(m.fn, S2, "clave", { ...req, cursor: "30" });
    const call = m.calls[0]!;
    expect(call.headers.get("x-api-key")).toBe("clave");
    expect(call.url.searchParams.get("query")).toBe("minimum wage employment");
    expect(call.url.searchParams.get("offset")).toBe("30");
    expect(call.url.searchParams.get("limit")).toBe("15");
    expect(page.papers).toHaveLength(1);
    expect(page.hit_count).toBe(2);
    expect(page.next_cursor).toBeNull(); // next (2) no avanza respecto al offset 30
  });

  it("returns the next offset and stops at the 1,000 results limit", async () => {
    const m = mockFetch({ [S2]: json({ ...RESPONSE, total: 850000, next: 15 }) });
    const first = await searchPage(m.fn, S2, "k", req);
    expect(first.next_cursor).toBe("15");
    expect(first.hit_count).toBe(1000); // solo se pueden recorrer 1.000
    expect(await searchPage(m.fn, S2, "k", { ...req, cursor: "1000" })).toEqual({ papers: [], hit_count: 0, next_cursor: null });
    await searchPage(m.fn, S2, "k", { ...req, cursor: "990" });
    expect(m.calls.at(-1)!.url.searchParams.get("limit")).toBe("10");
  });

  it("retries once and then gives up (better to go on without it than to wait)", async () => {
    const m = mockFetch({ [S2]: new Response('{"code":"429"}', { status: 429 }) });
    await expect(searchPage(m.fn, S2, "k", req)).rejects.toThrow(/Semantic Scholar no respondió bien/);
    expect(m.calls).toHaveLength(2);
  });
});

describe("activation", () => {
  const config = async (env = testEnv()) =>
    (await (await createApp({ fetchFn: mockFetch({}).fn }).request("/api/config", {}, env)).json()) as AppConfig;

  it("is off without a key", async () => {
    expect((await config()).sources).toEqual(["europepmc", "openalex", "arxiv"]);
    const m = mockFetch({});
    await expect(localApi(m.fn).search({ query: "x", sort: "default", source: "semanticscholar" })).rejects.toMatchObject({
      status: 422,
    });
    expect(m.calls).toHaveLength(0);
  });

  it("is on with a key and only contributes its relevance list", async () => {
    const env = testEnv({ SEMANTIC_SCHOLAR_API_KEY: "k", SEMANTIC_SCHOLAR_URL: S2 });
    expect((await config(env)).sources).toEqual(["europepmc", "openalex", "semanticscholar", "arxiv"]);
    const m = mockFetch({
      [EPMC]: json({ hitCount: 0, resultList: { result: [] } }),
      [OA]: json({ meta: { count: 0, next_cursor: null }, results: [] }),
      [S2]: json(RESPONSE),
    });
    const found = await fetchMixed(localApi(m.fn, env), req.query, 10, {
      sources: ["europepmc", "openalex", "semanticscholar"],
    });
    expect(found.papers.map((p) => p.source_id)).toEqual(["S2:abc123"]);
    // Una sola lista (relevancia): solo una primera página, sin lista de «más citados»
    const firstPages = m.calls.filter((c) => c.url.href.startsWith(S2) && c.url.searchParams.get("offset") === "0");
    expect(firstPages).toHaveLength(1);
  });
});

describe("pace", () => {
  it("waits ~1.1 s between Semantic Scholar pages and asks for big pages", async () => {
    const env = testEnv({ SEMANTIC_SCHOLAR_API_KEY: "k", SEMANTIC_SCHOLAR_URL: S2 });
    const m = mockFetch({
      [S2]: (call) => {
        const offset = Number(call.url.searchParams.get("offset"));
        const data = Array.from({ length: 50 }, (_, i) => ({ paperId: `p${offset + i}`, title: `T ${offset + i}`, abstract: "A" }));
        return json({ total: 500, offset, next: offset + 50, data });
      },
    });
    const found = await searchSorted(localApi(m.fn, env), "milk", 100, "default", { source: "semanticscholar", pageSize: 25 });
    expect(found.papers).toHaveLength(100);
    expect(m.calls.map((c) => c.url.searchParams.get("limit"))).toEqual(["50", "50"]);
    expect(pauses).toHaveLength(1);
    expect(pauses[0]).toBeGreaterThan(1000);
  });

  it("does not pace the other sources", async () => {
    const m = mockFetch({
      [EPMC]: (call) => json({ hitCount: 100, nextCursorMark: call.url.searchParams.get("cursorMark") === "*" ? "c2" : "c2", resultList: { result: [{ id: "1", source: "MED", title: "t", abstractText: "a" }] } }),
    });
    await searchSorted(localApi(m.fn), "milk", 2, "default", { source: "europepmc" });
    expect(pauses).toEqual([]);
  });
});
