import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { OPENALEX_URL, openalexSearch } from "../src/client/openalex";

import { SearchSession } from "../src/core/pipeline";
import { edgeCached } from "../src/worker/edgecache";
import { ANONYMOUS_NOTICE, BudgetError, searchPage } from "../src/worker/openalex";
import { withNcbiKey } from "../src/worker/thesaurus";
import { localD1 } from "./d1";
import { EPMC, OA, fixture, json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

const FIXTURE = fixture("openalex_milk.json");
const req = { query: "milk AND bone", sort: "default" as const, pageSize: 15, titleAbsOnly: true };
const exhausted = () => new Response("{}", { status: 429, headers: { "Retry-After": "50000", "X-RateLimit-Remaining-USD": "0" } });
const ok = (usd = "0.001") => new Response(JSON.stringify(FIXTURE), { headers: { "Content-Type": "application/json", "X-RateLimit-Cost-USD": usd } });

beforeEach(() => {
  noSleep();
});

describe("OpenAlex without the key when its budget runs out (#47)", () => {
  it("retries once without api_key, reports the cost and warns the user", async () => {
    const m = mockFetch({ [OA]: [exhausted(), ok("0.001")] });
    const calls: [number, boolean][] = [];
    let keyExhausted = false;
    const page = await searchPage(m.fn, OA, "key", req, 4, { onCall: (usd, anon) => calls.push([usd, anon]), onKeyExhausted: () => (keyExhausted = true) });
    expect(m.calls.map((c) => c.url.searchParams.has("api_key"))).toEqual([true, false]);
    expect(page.papers.length).toBeGreaterThan(0);
    expect(page.notice).toBe(ANONYMOUS_NOTICE);
    expect(keyExhausted).toBe(true);
    expect(calls).toEqual([[0.001, true]]);
  });

  it("if the anonymous access is exhausted too, it gives up at once", async () => {
    const m = mockFetch({ [OA]: exhausted() });
    await expect(searchPage(m.fn, OA, "key", req)).rejects.toBeInstanceOf(BudgetError);
    expect(m.calls).toHaveLength(2);
  });
});

describe("OpenAlex daily ledger in D1", () => {
  let DB: D1Database;
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    ({ db: DB, dispose } = await localD1());
  });
  afterAll(async () => {
    await dispose();
  });

  it("records the cost of each call and, over the daily cap, goes keyless with a notice", async () => {
    const env = testEnv({ DB, OPENALEX_API_KEY: "key", OPENALEX_DAILY_USD: "0.0025" });
    const m = mockFetch({ [OA]: () => ok("0.001"), [EPMC]: json({ hitCount: 0, resultList: { result: [] } }) });
    const api = localApi(m.fn, env);
    const search = (cursor?: string) => api.search({ query: "milk AND bone", sort: "cited", source: "openalex", cursor });
    for (const cur of ["a", "b", "c"]) expect((await search(cur)).notice).toBeUndefined();
    const row = await DB.prepare("SELECT requests, cost_usd FROM usage WHERE provider = 'openalex'").first<{ requests: number; cost_usd: number }>();
    expect(row!.requests).toBe(3);
    expect(row!.cost_usd).toBeCloseTo(0.003);
    // Por encima del tope: sin clave, con aviso, y el coste va aparte
    const page = await search("d");
    expect(page.notice).toBe(ANONYMOUS_NOTICE);
    expect(m.calls.at(-1)!.url.searchParams.has("api_key")).toBe(false);
    const anon = await DB.prepare("SELECT requests FROM usage WHERE provider = 'openalex-anon'").first<{ requests: number }>();
    expect(anon!.requests).toBe(1);
  });

  it("the session shows the notice once", async () => {
    const env = testEnv({ DB, OPENALEX_API_KEY: "key", OPENALEX_DAILY_USD: "0.0001" });
    const m = mockFetch({ [OA]: () => ok(), [EPMC]: json({ hitCount: 0, resultList: { result: [] } }) });
    const r = await new SearchSession(localApi(m.fn, env), { question: "Is milk good for bones?", limit: 10, backend: "fake", sources: ["europepmc", "openalex"] }).quick();
    expect(r.notices.filter((n) => n === ANONYMOUS_NOTICE)).toHaveLength(1);
  });
});

describe("edge cache", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { caches?: unknown }).caches = {
      default: {
        match: async (r: Request) => (store.has(r.url) ? new Response(store.get(r.url)) : undefined),
        put: async (r: Request, resp: Response) => void store.set(r.url, await resp.text()),
      },
    };
  });
  afterEach(() => {
    delete (globalThis as { caches?: unknown }).caches;
  });

  it("a repeated page is served from the cache; pages with a notice are not stored", async () => {
    let produced = 0;
    const produce = async (): Promise<{ n: number; notice?: string }> => ({ n: ++produced });
    expect(await edgeCached("k", produce)).toEqual({ n: 1 });
    expect(await edgeCached("k", produce)).toEqual({ n: 1 });
    expect(produced).toBe(1);
    await edgeCached("w", async () => ({ notice: "sin clave" }));
    expect(store.size).toBe(1);
  });

  it("/api/search does not call OpenAlex twice for the same page", async () => {
    const m = mockFetch({ [OA]: () => ok() });
    const api = localApi(m.fn, testEnv());
    const r = { query: "milk AND bone", sort: "cited" as const, source: "openalex" as const };
    const a = await api.search(r);
    const b = await api.search(r);
    expect(b.hit_count).toBe(a.hit_count);
    expect(m.calls).toHaveLength(1);
  });
});

it("the NCBI key is added only to E-utilities calls", async () => {
  const m = mockFetch({ "https://eutils.test": json({}), "https://other.test": json({}) });
  const f = withNcbiKey(m.fn, "https://eutils.test", "ncbi-key");
  await f("https://eutils.test/esearch.fcgi?db=mesh");
  await f("https://other.test/x");
  expect(m.calls[0]!.url.searchParams.get("api_key")).toBe("ncbi-key");
  expect(m.calls[1]!.url.searchParams.has("api_key")).toBe(false);
  expect(withNcbiKey(m.fn, "https://eutils.test", "")).toBe(m.fn);
});

it("a quick search makes at most 3 OpenAlex calls (30 by relevance + 15 by citations)", async () => {
  // PÃ¡ginas de 15 trabajos con cursor siempre nuevo: sin tope, pedirÃ­a hasta 100 por orden
  let n = 0;
  const page = () => {
    const base = FIXTURE as { results: { id: string; doi?: string | null }[]; meta: object };
    const results = Array.from({ length: 15 }, (_, i) => ({ ...base.results[i % base.results.length]!, id: `https://openalex.org/W9${n}${i}`, doi: null, title: `Work ${n} ${i} about milk and bone` }));
    n++;
    return json({ ...base, results, meta: { count: 5000, next_cursor: `c${n}` } });
  };
  const m = mockFetch({ [OA]: page, [EPMC]: json({ hitCount: 0, resultList: { result: [] } }) });
  await new SearchSession(localApi(m.fn, testEnv()), { question: "Is milk good for bones?", limit: 100, backend: "fake", sources: ["europepmc", "openalex"] }).quick();
  expect(m.calls.filter((c) => c.url.href.startsWith(OA))).toHaveLength(3);
});

describe("OpenAlex from the browser (#47)", () => {
  const r = { query: "milk AND bone", sort: "cited" as const, source: "openalex" as const };

  it("asks OpenAlex directly without a key and in pages of 50", async () => {
    const m = mockFetch({ [OPENALEX_URL]: () => ok() });
    const fallback = vi.fn();
    const page = await openalexSearch(m.fn, r, fallback);
    expect(page.papers.length).toBeGreaterThan(0);
    expect(m.calls[0]!.url.searchParams.has("api_key")).toBe(false);
    expect(m.calls[0]!.url.searchParams.get("per_page")).toBe("50");
    expect(fallback).not.toHaveBeenCalled();
  });

  it("if the person's quota is exhausted, the Worker (with the project key) takes over and keeps the pagination", async () => {
    const m = mockFetch({ [OPENALEX_URL]: exhausted() });
    const fallback = vi.fn(async () => ({ papers: [], hit_count: 7, next_cursor: "abc" }));
    const first = await openalexSearch(m.fn, r, fallback);
    expect(first).toMatchObject({ hit_count: 7, next_cursor: "w:abc" });
    await openalexSearch(m.fn, { ...r, cursor: first.next_cursor! }, fallback);
    expect(fallback).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "abc" }));
    // La segunda página va directa al Worker, sin volver a intentarlo en el navegador
    expect(m.calls).toHaveLength(1);
  });
});
