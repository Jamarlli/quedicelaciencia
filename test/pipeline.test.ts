import { beforeEach, describe, expect, it, vi } from "vitest";

import { ANSWER_LABELS, ApiError } from "../src/core/models";
import { type Api, SearchSession, analyze, findPapers, searchSorted } from "../src/core/pipeline";
import { candidateQueries } from "../src/core/query";
import { type Call, EPMC, JEV, TRANSLATOR, fixture, json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

const FIXTURE = fixture("europepmc_milk.json");
const EMPTY = { version: "6.9", hitCount: 0, resultList: { result: [] } };

const translation = (text: string) => json({ responseStatus: 200, responseData: { translatedText: text } });

/** Página de Europe PMC con papers de ids dados. */
function page(ids: Iterable<number>, nextCursorMark?: string) {
  const result = [...ids].map((i) => ({ id: String(i), source: "MED", title: `Paper ${i}`, abstractText: `Abstract ${i}` }));
  return { version: "6.9", hitCount: result.length * 10, resultList: { result }, nextCursorMark };
}

/** Respuesta según (número de términos AND, orden). */
function epmcByQuery(pages: Record<string, unknown>) {
  return (call: Call) => {
    const p = call.url.searchParams;
    const key = `${p.get("query")!.split(" AND ").length}|${p.get("sort") ?? ""}`;
    return json(pages[key] ?? EMPTY);
  };
}

// Estos tests prueban la orquestación con Europe PMC; OpenAlex tiene los suyos (openalex.test.ts)
const EPMC_ONLY = { sources: ["europepmc" as const] };
const run = (api: Api, question: string, query = "", limit = 10) =>
  analyze(api, { question, query, limit, backend: "fake", ...EPMC_ONLY });

beforeEach(() => {
  noSleep();
});

describe("analyze", () => {
  it("generates a keyword query from an English question", async () => {
    const m = mockFetch({ [EPMC]: json(FIXTURE) });
    const result = await run(localApi(m.fn), "Is milk good for bones?");

    expect(result.query).toBe("(milk OR milks) AND (bone OR bones)");
    expect(m.calls[0]!.url.searchParams.get("query")).toBe(`TITLE_ABS:(${result.query})`);
    expect(result.question_en).toBeNull();
    expect(result.backend).toBe("fake");
    expect(result.results).toHaveLength(5);
    expect(Object.values(result.summary).reduce((a, b) => a + b, 0)).toBe(5);
    expect(Object.keys(result.summary)).toEqual(Object.keys(ANSWER_LABELS));
    expect(result.verdict).not.toBeNull();
  });

  it("sorts results by evidence weight", async () => {
    const m = mockFetch({ [EPMC]: json(FIXTURE) });
    const result = await run(localApi(m.fn), "Is milk good for bones?");
    const weights = result.results
      .filter((r) => r.classification!.answer !== "not_addressed")
      .map((r) => r.classification!.weight);
    expect(weights).toEqual([...weights].sort((a, b) => b - a));
    expect(weights.every((w) => w > 0)).toBe(true);
  });

  it("translates a Spanish question and sends the English one to the model", async () => {
    const m = mockFetch({
      [TRANSLATOR]: translation("Is milk good for bones?"),
      [EPMC]: json(FIXTURE),
      [JEV]: json({
        answers: {
          relevant: { noul: 0.9 },
          answer: { choice: "yes", probabilities: { yes: 1 }, confidence: 0.9 },
          design: { choice: "rct", probabilities: { rct: 1 }, confidence: 0.9 },
          humans: { noul: 0.9 },
        },
      }),
    });
    const api = localApi(m.fn, testEnv({ PAPERJEV_BACKEND: "jev", TYPESAFE_API_KEY: "k" }));
    const result = await run(api, "¿La leche es buena para los huesos?");

    expect(result.question).toBe("¿La leche es buena para los huesos?");
    expect(result.question_en).toBe("Is milk good for bones?");
    expect(result.query).toBe("(milk OR milks) AND (bone OR bones)");
    expect(result.results).toHaveLength(5);
    // Solo las llamadas de clasificación de papers (la de la disciplina no lleva título)
    const states = m.calls
      .filter((c) => c.url.href.startsWith(JEV))
      .map((c) => (c.body as { state: { question: string; title?: string } }).state)
      .filter((st) => st.title);
    expect(states).toHaveLength(5);
    expect(states.every((s) => s.question === "Is milk good for bones?")).toBe(true);
    expect(result.notices.some((n) => n.includes("traducida"))).toBe(true);
  });

  it("uses an explicit query verbatim, once per sort order", async () => {
    const m = mockFetch({ [TRANSLATOR]: translation("Is milk good for bones?"), [EPMC]: json(FIXTURE) });
    const result = await run(localApi(m.fn), "¿La leche es buena para los huesos?", "dairy AND fracture");
    expect(result.query).toBe("dairy AND fracture");
    const epmc = m.calls.filter((c) => c.url.href.startsWith(EPMC));
    expect(epmc).toHaveLength(2);
    expect(new Set(epmc.map((c) => c.url.searchParams.get("query")))).toEqual(new Set(["TITLE_ABS:(dairy AND fracture)"]));
    expect(epmc.map((c) => c.url.searchParams.get("sort") ?? "").sort()).toEqual(["", "CITED desc"]);
  });

  it("in the Worker, Workers AI goes first and MyMemory is the fallback", async () => {
    const m = mockFetch({ [TRANSLATOR]: translation("Is milk good for bones?"), [EPMC]: json(FIXTURE) });
    const ai = { run: async () => ({ translated_text: "Is milk good for the bones?" }) };
    const withAi = await run(localApi(m.fn, testEnv({ AI: ai as never })), "¿La leche es buena para los huesos?");
    expect(withAi.question_en).toBe("Is milk good for the bones?");
    expect(m.calls.some((c) => c.url.href.startsWith(TRANSLATOR))).toBe(false);

    const broken = { run: async () => Promise.reject(new Error("quota")) };
    const fallback = await run(localApi(m.fn, testEnv({ AI: broken as never })), "¿La leche es buena para los huesos?");
    expect(fallback.question_en).toBe("Is milk good for bones?");
  });

  it("uses the browser translation when there is one, without translating in the Worker", async () => {
    const ai = { run: vi.fn(async () => ({ translated_text: "Is milk good for the bones?" })) };
    const m = mockFetch({ [EPMC]: json(FIXTURE) });
    const api = localApi(m.fn, testEnv({ AI: ai as never }));
    const plan = vi.spyOn(api, "plan");
    const result = await analyze(api, {
      question: "¿La leche es buena para los huesos?",
      limit: 10,
      backend: "fake",
      translate: async () => "Is milk good for bones?",
      ...EPMC_ONLY,
    });
    expect(plan.mock.calls[0]![0].question_en).toBe("Is milk good for bones?");
    expect(await plan.mock.results[0]!.value).toMatchObject({ translator: "mymemory-browser" });
    expect(result.question_en).toBe("Is milk good for bones?");
    expect(ai.run).not.toHaveBeenCalled();
    expect(m.calls.some((c) => c.url.href.startsWith(TRANSLATOR))).toBe(false);
  });

  it("when the browser translation fails, the Worker translates", async () => {
    const ai = { run: async () => ({ translated_text: "Is milk good for the bones?" }) };
    const m = mockFetch({ [EPMC]: json(FIXTURE) });
    const result = await analyze(localApi(m.fn, testEnv({ AI: ai as never })), {
      question: "¿La leche es buena para los huesos?",
      limit: 10,
      backend: "fake",
      translate: async () => Promise.reject(new Error("429")),
      ...EPMC_ONLY,
    });
    expect(result.question_en).toBe("Is milk good for the bones?");
  });

  it("does not ask the browser to translate English questions", async () => {
    const translate = vi.fn(async () => "x");
    const m = mockFetch({ [EPMC]: json(FIXTURE) });
    await analyze(localApi(m.fn), { question: "Is milk good for bones?", limit: 10, backend: "fake", translate, ...EPMC_ONLY });
    expect(translate).not.toHaveBeenCalled();
  });

  it("falls back to the original question when translation fails", async () => {
    const m = mockFetch({ [TRANSLATOR]: new TypeError("down"), [EPMC]: json(FIXTURE) });
    const result = await run(localApi(m.fn), "¿La leche es buena para los huesos?");
    expect(result.question_en).toBeNull();
    expect(result.notices.some((n) => n.includes("No se pudo traducir"))).toBe(true);
    expect(result.results.length).toBeGreaterThan(0); // sigue buscando con lo que tiene
  });

  it("relaxes the query when nothing is found", async () => {
    const m = mockFetch({ [EPMC]: epmcByQuery({ "2|": page(range(10, 30)), "2|CITED desc": page(range(10, 30)) }) });
    const result = await run(localApi(m.fn), "Does coffee affect sleep in teenagers?");
    const queries = m.calls.map((c) => c.url.searchParams.get("query"));
    const strict = "TITLE_ABS:((coffee OR coffees) AND (sleep OR sleeps) AND (teenager OR teenagers))";
    expect(queries.filter((q) => q === strict)).toHaveLength(2);
    expect(queries.filter((q) => q === "TITLE_ABS:((coffee OR coffees) AND (sleep OR sleeps))")).toHaveLength(2);
    expect(result.query).toBe("(coffee OR coffees) AND (sleep OR sleeps)");
    expect(result.results).toHaveLength(10);
    expect(result.notices.some((n) => n.includes("relajado"))).toBe(true);
  });

  it("returns an empty result with advice when nothing is found", async () => {
    const m = mockFetch({ [EPMC]: json(EMPTY) });
    const result = await run(localApi(m.fn), "Does zqxv cure wrtp?");
    expect(result.results).toEqual([]);
    expect(result.total_found).toBe(0);
    expect(result.verdict).toBeNull();
    expect(result.notices.some((n) => n.includes("No se han encontrado papers"))).toBe(true);
  });

  it("fails clearly for a question without terms", async () => {
    const m = mockFetch({});
    await expect(run(localApi(m.fn), "Is it really good?")).rejects.toMatchObject({ status: 422 });
  });

  it("classifies in batches and reports partial results", async () => {
    const m = mockFetch({ [EPMC]: epmcByQuery({ "2|": page(range(1, 46)), "2|CITED desc": page(range(1, 46)) }) });
    const updates: number[] = [];
    const result = await analyze(localApi(m.fn), {
      ...EPMC_ONLY,
      question: "Is milk good for bones?",
      limit: 45,
      backend: "fake",
      batchSize: 10,
      concurrency: 1,
      onUpdate: (r) => updates.push(r.results.length),
    });
    expect(updates).toEqual([10, 20, 30, 40, 45]);
    expect(result.results.every((r) => r.error === null)).toBe(true);
    expect(result.results).toHaveLength(45);
  });

  it("a failed batch marks its papers with an error instead of failing the search", async () => {
    const m = mockFetch({ [EPMC]: json(FIXTURE) });
    const api = localApi(m.fn);
    const flaky: Api = { ...api, classify: async () => Promise.reject(new ApiError("Error interno", 500)) };
    const result = await run(flaky, "Is milk good for bones?");
    expect(result.results).toHaveLength(5);
    expect(result.results.every((r) => r.error === "Error interno")).toBe(true);
    expect(result.verdict?.label).toBe("insufficient");
  });

  it("can be cancelled", async () => {
    const m = mockFetch({ [EPMC]: json(FIXTURE) });
    const controller = new AbortController();
    controller.abort();
    await expect(
      analyze(localApi(m.fn), { question: "Is milk good for bones?", limit: 10, backend: "fake", signal: controller.signal, ...EPMC_ONLY }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("search", () => {
  const order = async (fetchFn: typeof fetch, question: string) => {
    const notices: string[] = [];
    const found = await findPapers(localApi(fetchFn), candidateQueries(question), 10, notices, EPMC_ONLY);
    return { query: found.query, order: found.papers.map((p) => p.source_id), notices };
  };

  it("combines recent and most cited without duplicates; papers in both lists go first", async () => {
    const m = mockFetch({ [EPMC]: epmcByQuery({ "2|": page([1, 2, 3]), "2|CITED desc": page([9, 2, 8]) }) });
    expect((await order(m.fn, "Is milk good for bones?")).order).toEqual(["MED:2", "MED:9", "MED:1", "MED:8", "MED:3"]);
  });

  it("completes few results with the relaxed query, strict ones first", async () => {
    const m = mockFetch({
      [EPMC]: epmcByQuery({
        "3|": page([1, 2]),
        "3|CITED desc": page([2]),
        "2|": page(range(1, 40)),
        "2|CITED desc": page(range(1, 40)),
      }),
    });
    const { query, order: ids, notices } = await order(m.fn, "Does coffee affect sleep in teenagers?");
    expect(ids.slice(0, 2)).toEqual(["MED:2", "MED:1"]);
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(10);
    expect(query.split(" AND ")).toHaveLength(3);
    expect(notices.some((n) => n.includes("completado"))).toBe(true);
  });

  it("follows cursors across pages up to the limit", async () => {
    const m = mockFetch({
      [EPMC]: (call) => {
        const cursor = call.url.searchParams.get("cursorMark");
        return json(cursor === "*" ? page(range(1, 26), "c2") : page(range(26, 51), "c3"));
      },
    });
    const found = await searchSorted(localApi(m.fn), "milk", 30, "default", { pageSize: 25 });
    expect(found.papers).toHaveLength(30);
    expect(m.calls.map((c) => c.url.searchParams.get("cursorMark"))).toEqual(["*", "c2"]);
  });
});

function* range(start: number, end: number) {
  for (let i = start; i < end; i++) yield i;
}

it("a browser translation that loses a key concept is discarded (the Worker translates)", async () => {
  const plans: unknown[] = [];
  const api = {
    plan: async (r: unknown) => {
      plans.push(r);
      return { question: "q", question_en: null, translator: null, queries: ["x"], groups: [], field: null, human_focus: true, notices: [] };
    },
    search: async () => ({ papers: [], hit_count: 0, next_cursor: null }),
    classify: async () => ({ results: [] }),
    references: async () => ({ papers: [], hit_count: 0, next_cursor: null, openalex_ids: [] }),
    expand: async () => ({ accepted: [] }),
  };
  await new SearchSession(api, { question: "¿El chocolate negro baja la tensión?", limit: 5, backend: "fake", translate: async () => "Does Dark Chocolate Reduce Tension?" }).quick();
  expect(plans[0]).toMatchObject({ question_en: undefined });
});
