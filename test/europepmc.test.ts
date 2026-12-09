import { beforeEach, describe, expect, it } from "vitest";

import { SearchError, TAG_RE, buildQuery, searchPage, stripHtml } from "../src/worker/europepmc";
import { EPMC, fixture, json, mockFetch, noSleep } from "./helpers";

const FIXTURE = fixture<{ hitCount: number }>("europepmc_milk.json");
const req = { query: "milk", sort: "default" as const, pageSize: 25, titleAbsOnly: true };

describe("stripHtml", () => {
  it("handles sections and escaped tags", () => {
    const raw = '<h4>Background</h4>Milk &lt;i&gt;in vivo&lt;/i&gt; and <sup class="x">2</sup>bone.';
    expect(stripHtml(raw)).toBe("Background: Milk in vivo and 2bone.");
  });

  it("keeps statistical comparisons", () => {
    const raw = "BMD rose (p &lt; 0.05) in those with BMI &gt; 25 and p<0.01 vs age>60.";
    expect(stripHtml(raw)).toBe("BMD rose (p < 0.05) in those with BMI > 25 and p<0.01 vs age>60.");
  });
});

it("buildQuery restricts to title and abstract", () => {
  expect(buildQuery("milk AND bone", true)).toBe("TITLE_ABS:(milk AND bone)");
  expect(buildQuery("milk AND bone", false)).toBe("milk AND bone");
});

describe("searchPage", () => {
  beforeEach(() => {
    noSleep();
  });

  it("parses results and skips papers without abstract", async () => {
    const m = mockFetch({ [EPMC]: json(FIXTURE) });
    const page = await searchPage(m.fn, EPMC, req);

    expect(page.hit_count).toBe(FIXTURE.hitCount);
    expect(page.papers).toHaveLength(5); // el sexto no tiene abstract
    const p = page.papers[0]!;
    expect(p.title && p.abstract).toBeTruthy();
    expect(new RegExp(TAG_RE.source).test(p.abstract)).toBe(false);
    expect(p.url).toBeTruthy();
    const params = m.calls[0]!.url.searchParams;
    expect(params.get("query")).toBe("TITLE_ABS:(milk)");
    expect(params.get("synonym")).toBe("false");
    expect(params.get("pageSize")).toBe("25");
    expect(params.has("sort")).toBe(false);
    expect(page.next_cursor).toBeNull(); // la fixture repite el cursor: no hay más páginas
  });

  it("asks for the most cited first and returns the next cursor", async () => {
    const m = mockFetch({ [EPMC]: json({ ...FIXTURE, nextCursorMark: "abc" }) });
    const page = await searchPage(m.fn, EPMC, { ...req, sort: "cited", cursor: "xyz" });
    expect(m.calls[0]!.url.searchParams.get("sort")).toBe("CITED desc");
    expect(m.calls[0]!.url.searchParams.get("cursorMark")).toBe("xyz");
    expect(page.next_cursor).toBe("abc");
  });

  it("retries the empty body instead of returning zero papers", async () => {
    // Europe PMC a veces responde 200 con solo {"version": "6.9"}
    const m = mockFetch({ [EPMC]: [json({ version: "6.9" }), new Response("", { status: 503 }), json(FIXTURE)] });
    const page = await searchPage(m.fn, EPMC, req);
    expect(m.calls).toHaveLength(3);
    expect(page.papers).toHaveLength(5);
    expect(page.hit_count).toBe(FIXTURE.hitCount);
  });

  it("raises when failures persist", async () => {
    const m = mockFetch({ [EPMC]: json({ version: "6.9" }) });
    await expect(searchPage(m.fn, EPMC, req, 2)).rejects.toThrow(/incompleta/);
    expect(m.calls).toHaveLength(3);
  });

  it("does not retry client errors", async () => {
    const m = mockFetch({ [EPMC]: new Response("bad query", { status: 400 }) });
    await expect(searchPage(m.fn, EPMC, { ...req, query: "milk(" })).rejects.toThrow(SearchError);
    expect(m.calls).toHaveLength(1);
  });

  it("treats zero hits as a valid empty result", async () => {
    const m = mockFetch({ [EPMC]: json({ version: "6.9", hitCount: 0, resultList: { result: [] } }) });
    expect(await searchPage(m.fn, EPMC, { ...req, query: "zzzz" })).toEqual({
      papers: [],
      hit_count: 0,
      next_cursor: null,
    });
  });
});
