import { beforeEach, describe, expect, it, vi } from "vitest";

import { type Api, SearchSession } from "../src/core/pipeline";
import { type Call, EPMC, json, localApi, mockFetch, noSleep } from "./helpers";

/** Europe PMC con `n` papers repartidos en páginas de 25 (el cursor es el índice de inicio). */
function corpus(n: number) {
  return (call: Call) => {
    const cursor = call.url.searchParams.get("cursorMark");
    const start = cursor === "*" ? 0 : Number(cursor);
    const size = Number(call.url.searchParams.get("pageSize"));
    const ids = Array.from({ length: Math.max(0, Math.min(size, n - start)) }, (_, i) => start + i + 1);
    const next = start + size < n ? String(start + size) : cursor;
    return json({
      hitCount: n,
      nextCursorMark: next,
      resultList: { result: ids.map((i) => ({ id: String(i), source: "MED", title: `Paper ${i}`, abstractText: `Abstract ${i}` })) },
    });
  };
}

function session(n: number, limit = 10) {
  const m = mockFetch({ [EPMC]: corpus(n) });
  const api = localApi(m.fn);
  const classified: string[] = [];
  const spy: Api = {
    ...api,
    classify: async (req) => {
      classified.push(...req.papers.map((p) => p.source_id));
      return api.classify(req);
    },
  };
  const s = new SearchSession(spy, {
    question: "Is milk good for bones?",
    limit,
    backend: "fake",
    pageSize: 25,
    batchSize: 10,
    sources: ["europepmc"],
  });
  return { s, classified, m };
}

beforeEach(() => {
  noSleep();
});

describe("SearchSession", () => {
  it("the quick phase leaves the rest of the query for later", async () => {
    const { s } = session(60);
    const quick = await s.quick();
    expect(quick.phase).toBe("quick");
    expect(quick.results).toHaveLength(10);
    expect(quick.total_found).toBe(60);
    expect(quick.exhaustive_done).toBe(false);
    expect(s.remaining).toBe(50);
  });

  it("the exhaustive phase analyzes everything left without reclassifying", async () => {
    const { s, classified } = session(60);
    await s.quick();
    const updates: number[] = [];
    const result = await s.exhaustive({ max: 1000, onUpdate: (r) => updates.push(r.results.length) });

    expect(result.phase).toBe("exhaustive");
    expect(result.results).toHaveLength(60);
    expect(result.exhaustive_done).toBe(true);
    expect(result.limit_reached).toBe(false);
    expect(new Set(classified).size).toBe(classified.length); // ningún paper dos veces
    expect(classified).toHaveLength(60);
    expect(updates.at(-1)).toBe(60);
    expect(updates.length).toBeGreaterThan(1); // resultados en directo
    expect(s.remaining).toBe(0);
  });

  it("stops at the maximum number of papers", async () => {
    const { s, classified } = session(500);
    await s.quick();
    const result = await s.exhaustive({ max: 45 });
    expect(result.results).toHaveLength(45);
    expect(classified).toHaveLength(45);
    expect(result.limit_reached).toBe(true);
    expect(result.exhaustive_done).toBe(false);
    expect(result.notices.some((n) => n.includes("limitada a 45"))).toBe(true);
    expect(s.remaining).toBe(0);
  });

  it("follows the most cited order when paging", async () => {
    const { s, m } = session(60);
    await s.quick();
    const before = m.calls.length;
    await s.exhaustive({ max: 1000 });
    const pages = m.calls.slice(before);
    expect(pages.every((c) => c.url.searchParams.get("sort") === "CITED desc")).toBe(true);
    expect(pages.map((c) => c.url.searchParams.get("cursorMark"))).toEqual(["*", "25", "50"]);
  });

  it("can be stopped, keeping what was analyzed", async () => {
    const { s } = session(300);
    await s.quick();
    const controller = new AbortController();
    const done = s.exhaustive({
      max: 1000,
      signal: controller.signal,
      onUpdate: (r) => {
        if (r.results.length >= 30) controller.abort();
      },
    });
    await expect(done).rejects.toMatchObject({ name: "AbortError" });
    const partial = s.snapshot();
    expect(partial.results.length).toBeGreaterThanOrEqual(30);
    expect(partial.results.length).toBeLessThan(300);
  });

  it("requires the quick phase first", async () => {
    const { s } = session(10);
    await expect(s.exhaustive({ max: 10 })).rejects.toThrow(/rápida/);
  });

  it("with no papers there is nothing left to do", async () => {
    const { s } = session(0);
    const quick = await s.quick();
    expect(quick.results).toEqual([]);
    expect(quick.exhaustive_done).toBe(true);
    expect(s.remaining).toBe(0);
  });
});

it("the exhaustive phase keeps the Worker config consistent", async () => {
  const app = (await import("../src/worker/app")).createApp({ fetchFn: vi.fn() as never });
  const config = (await (await app.request("/api/config", {}, { PAPERJEV_BACKEND: "fake" })).json()) as {
    default_limit: number;
    exhaustive_max: number;
  };
  expect(config.default_limit).toBe(100);
  expect(config.exhaustive_max).toBeGreaterThan(config.default_limit);
});
