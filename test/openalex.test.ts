import { beforeEach, describe, expect, it } from "vitest";

import { paperKeys } from "../src/core/dedupe";

const paperKey = (p: Parameters<typeof paperKeys>[0]) => paperKeys(p)[0]!;
import { SearchSession, analyze, fetchMixed } from "../src/core/pipeline";
import { invertedToText, parseWork, searchPage } from "../src/worker/openalex";
import { type Call, EPMC, OA, fixture, json, localApi, mockFetch, noSleep } from "./helpers";

const FIXTURE = fixture<{ meta: { count: number }; results: Record<string, unknown>[] }>("openalex_milk.json");
const req = { query: "(milk OR milks) AND (bone OR bones)", sort: "default" as const, pageSize: 20, titleAbsOnly: true };

beforeEach(() => {
  noSleep();
});

describe("parsing", () => {
  it("rebuilds the abstract from the inverted index", () => {
    expect(invertedToText({ milk: [0, 4], is: [1], good: [2], for: [3], bones: [5] })).toBe("milk is good for milk bones");
  });

  it("cuts very long 'abstracts' (full text stored as abstract) to save CPU", () => {
    const index = { word: Array.from({ length: 5000 }, (_, i) => i) };
    expect(invertedToText(index).split(" ")).toHaveLength(500);
    expect(invertedToText({ a: [0], b: [3] })).toBe("a b"); // huecos en las posiciones
  });

  it("shows the text up to the first gap without the unfinished sentence, but classifies the whole abstract", () => {
    const work = (index: Record<string, number[]>) => parseWork({ id: "https://openalex.org/W1", title: "t", abstract_inverted_index: index })!;
    // 30 palabras con punto al final, un hueco y el resto
    const words = Array.from({ length: 34 }, (_, i) => (i === 29 ? "w29." : `w${i}`));
    const gaps = work(Object.fromEntries(words.map((w, i) => [w, [i]]).filter((_, i) => i !== 30)));
    expect(gaps.abstract).toBe(words.filter((_, i) => i !== 30).join(" "));
    expect(gaps.abstract_display).toBe(words.slice(0, 30).join(" "));
    // Un hueco antes de la primera frase entera: se enseña el texto con huecos, no un trozo
    expect(work({ Milk: [0], intake: [1], "health.": [3], We: [4], "found.": [5] })).not.toHaveProperty("abstract_display");
    const long = work(Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`w${i}${i === 300 ? "." : ""}`, [i]])));
    expect(long.abstract.split(" ")).toHaveLength(500);
    expect(long.abstract_display!.endsWith("w300.")).toBe(true);
    expect(work({ Milk: [0], "helps.": [1] })).not.toHaveProperty("abstract_display");
  });

  it("maps a work to a paper", () => {
    const p = parseWork({
      id: "https://openalex.org/W123",
      doi: "https://doi.org/10.1000/ABC",
      title: "Milk &amp; <i>bones</i>",
      publication_year: 2020,
      type: "review",
      cited_by_count: 42,
      abstract_inverted_index: { Milk: [0], helps: [1] },
      ids: { pmid: "https://pubmed.ncbi.nlm.nih.gov/999" },
      primary_location: { source: { display_name: "Nutrients" } },
    })!;
    expect(p).toMatchObject({
      source_id: "OA:W123",
      source: "openalex",
      title: "Milk & bones",
      abstract: "Milk helps",
      doi: "10.1000/abc",
      pmid: "999",
      year: 2020,
      journal: "Nutrients",
      publication_types: ["review"],
      cited_by_count: 42,
      url: "https://doi.org/10.1000/abc",
    });
  });

  it("skips works without abstract", () => {
    expect(parseWork({ id: "https://openalex.org/W1", title: "t", abstract_inverted_index: null })).toBeNull();
  });

  it("skips full texts stored as abstracts", () => {
    const index = Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`w${i}`, [i]]));
    expect(parseWork({ id: "https://openalex.org/W1", title: "t", abstract_inverted_index: index })).toBeNull();
  });
});

describe("searchPage", () => {
  it("searches title + abstract, only works with abstract, by relevance", async () => {
    const m = mockFetch({ [OA]: json(FIXTURE) });
    const page = await searchPage(m.fn, OA, "clave", req);
    expect(page.papers).toHaveLength(5); // el sexto no tiene abstract
    expect(page.hit_count).toBe(FIXTURE.meta.count);
    expect(page.next_cursor).toBeNull();
    const p = m.calls[0]!.url.searchParams;
    expect(p.get("filter")).toBe(
      "title_and_abstract.search:(milk OR milks) AND (bone OR bones),type:article|review|preprint,is_retracted:false,has_abstract:true",
    );
    expect(p.get("search")).toBe(req.query);
    expect(p.get("sort")).toBe("relevance_score:desc");
    expect(p.get("per_page")).toBe("20");
    expect(p.get("api_key")).toBe("clave");
    expect(p.get("select")).not.toContain("authorships");
  });

  it("sorts by citations and removes commas (they separate OpenAlex filters)", async () => {
    const m = mockFetch({ [OA]: json({ ...FIXTURE, meta: { ...FIXTURE.meta, next_cursor: "abc" } }) });
    const page = await searchPage(m.fn, OA, "", { ...req, query: "milk, bone", sort: "cited", cursor: "xyz" });
    const p = m.calls[0]!.url.searchParams;
    expect(p.get("sort")).toBe("cited_by_count:desc");
    expect(p.has("search")).toBe(false);
    expect(p.get("filter")).toContain("title_and_abstract.search:milk  bone,");
    expect(p.get("cursor")).toBe("xyz");
    expect(p.has("api_key")).toBe(false);
    expect(page.next_cursor).toBe("abc");
  });

  it("retries rate limits and fails clearly on bad requests", async () => {
    const ok = mockFetch({ [OA]: [new Response("", { status: 429 }), json(FIXTURE)] });
    await searchPage(ok.fn, OA, "", req);
    expect(ok.calls).toHaveLength(2);

    // Presupuesto diario agotado: sin reintentos (cada uno también cuenta)
    const broke = mockFetch({ [OA]: new Response("{}", { status: 429, headers: { "Retry-After": "55179", "X-RateLimit-Remaining-USD": "0" } }) });
    await expect(searchPage(broke.fn, OA, "", req)).rejects.toThrow(/presupuesto diario/);
    expect(broke.calls).toHaveLength(1);

    const bad = mockFetch({ [OA]: new Response("Invalid query", { status: 400 }) });
    await expect(searchPage(bad.fn, OA, "", req)).rejects.toThrow(/OpenAlex devolvió HTTP 400/);
    expect(bad.calls).toHaveLength(1);
  });
});

// ---- integración con la orquestación

const epmcPaper = (i: number, doi?: string) => ({ id: String(i), source: "MED", title: `EPMC ${i}`, abstractText: `A ${i}`, doi });
const oaWork = (i: number, doi?: string) => ({
  id: `https://openalex.org/W${i}`,
  doi: doi ? `https://doi.org/${doi.toUpperCase()}` : null,
  title: `OA ${i}`,
  abstract_inverted_index: { abstract: [0] },
});

function sources(epmc: unknown[], oa: unknown[]) {
  return mockFetch({
    [EPMC]: json({ hitCount: epmc.length, resultList: { result: epmc } }),
    [OA]: json({ meta: { count: oa.length, next_cursor: null }, results: oa }),
  });
}

describe("both sources", () => {
  it("interleave results and count the same DOI once", async () => {
    const m = sources([epmcPaper(1, "10.1/a"), epmcPaper(2)], [oaWork(7, "10.1/a"), oaWork(8)]);
    const found = await fetchMixed(localApi(m.fn), "milk", 10);
    const ids = found.papers.map((p) => p.source_id);
    expect(ids).toEqual(["MED:1", "MED:2", "OA:W8"]);
    expect(new Set(found.papers.map(paperKey)).size).toBe(3);
    expect(found.total).toBe(4); // suma de resultados de ambas fuentes
    const sourcesAsked = new Set(m.calls.map((c) => c.url.origin));
    expect(sourcesAsked).toEqual(new Set([new URL(EPMC).origin, new URL(OA).origin]));
  });

  it("if one source fails, the search goes on with the other and says so", async () => {
    const m = mockFetch({
      [EPMC]: json({ hitCount: 1, resultList: { result: [epmcPaper(1)] } }),
      [OA]: new Response("Invalid query", { status: 400 }),
    });
    const notices: string[] = [];
    const found = await fetchMixed(localApi(m.fn), "milk", 10, {}, notices);
    expect(found.papers.map((p) => p.source_id)).toEqual(["MED:1"]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/No se pudo consultar OpenAlex/);
  });

  it("a full analysis uses both sources", async () => {
    const m = sources([epmcPaper(1), epmcPaper(2)], [oaWork(8), oaWork(9)]);
    const result = await analyze(localApi(m.fn), { question: "Is milk good for bones?", limit: 10, backend: "fake" });
    expect(result.results.map((r) => r.paper.source).sort()).toEqual(["europepmc", "europepmc", "openalex", "openalex"]);
  });

  it("the exhaustive search goes through both sources without repeating papers", async () => {
    // Europe PMC: 30 papers; OpenAlex: 30 papers, 10 de ellos con el mismo DOI que en Europe PMC
    const epmc = Array.from({ length: 30 }, (_, i) => epmcPaper(i, i < 10 ? `10.1/${i}` : undefined));
    const oa = Array.from({ length: 30 }, (_, i) => oaWork(100 + i, i < 10 ? `10.1/${i}` : undefined));
    const byCursor = (list: unknown[], shape: (items: unknown[], next: string | null) => unknown) => (call: Call) => {
      const p = call.url.searchParams;
      const cursor = p.get("cursorMark") ?? p.get("cursor") ?? "*";
      const size = Number(p.get("pageSize") ?? p.get("per_page"));
      const start = cursor === "*" ? 0 : Number(cursor);
      const next = start + size < list.length ? String(start + size) : null;
      return json(shape(list.slice(start, start + size), next));
    };
    const m = mockFetch({
      [EPMC]: byCursor(epmc, (items, next) => ({ hitCount: 30, resultList: { result: items }, nextCursorMark: next ?? undefined })),
      [OA]: byCursor(oa, (items, next) => ({ meta: { count: 30, next_cursor: next }, results: items })),
    });
    const s = new SearchSession(localApi(m.fn), { question: "Is milk good for bones?", limit: 10, backend: "fake", pageSize: 10 });
    await s.quick();
    const result = await s.exhaustive({ max: 1000 });
    expect(result.exhaustive_done).toBe(true);
    expect(result.results).toHaveLength(50); // 30 + 30 − 10 repetidos
    expect(new Set(result.results.map((r) => paperKey(r.paper))).size).toBe(50);
  });
});
