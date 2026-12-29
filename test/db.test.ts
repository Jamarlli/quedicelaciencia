import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Paper } from "../src/core/models";
import { SearchSession } from "../src/core/pipeline";
import { createApp } from "../src/worker/app";
import { type StoredSearch, normalizeQuestion, paperKey, searchForPage, setSlugFlags } from "../src/worker/db";
import { localD1 } from "./d1";
import { type Call, EPMC, JEV, json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

let DB: D1Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
  ({ db: DB, dispose } = await localD1());
});
afterAll(async () => {
  await dispose();
});
beforeEach(() => {
  noSleep();
});

const epmc = (n: number) =>
  json({
    hitCount: n,
    resultList: {
      result: Array.from({ length: n }, (_, i) => ({ id: String(i + 1), source: "MED", pmid: String(i + 1), title: `Milk and bone study ${i + 1}`, abstractText: "Milk improved bone density." })),
    },
  });

// Jev simulado: disciplina «health» y todo paper relevante, «sí», cohorte
const jevReply = (call: Call) => {
  const q = (call.body as { questions: Record<string, unknown> }).questions;
  if (q.field) return json({ answers: { field: { choice: "health", probabilities: { health: 1 }, confidence: 1 } } });
  return json({
    answers: {
      relevant: { noul: 0.9 },
      answer: { choice: "yes", probabilities: { yes: 1 }, confidence: 1 },
      design: { choice: "cohort", probabilities: { cohort: 1 }, confidence: 1 },
      humans: { noul: 0.9 },
    },
  });
};
const jevCalls = (m: ReturnType<typeof mockFetch>) => m.calls.filter((c) => c.url.href.startsWith(JEV)).length;

describe("cache (#12)", () => {
  const env = () => testEnv({ DB, PAPERJEV_BACKEND: "jev", TYPESAFE_API_KEY: "k" });
  const session = (m: ReturnType<typeof mockFetch>, question: string, extra = {}) => {
    const app = createApp({ fetchFn: m.fn });
    const api = localApi(m.fn, env());
    api.stored = async (id) => (await (await app.request(`/api/searches/${id}`, {}, env())).json()) as StoredSearch;
    return new SearchSession(api, { question, limit: 12, backend: "jev", batchSize: 6, sources: ["europepmc"], ...extra });
  };

  it("repeating a question reuses the stored search without calling Jev", async () => {
    const question = "Does coffee raise blood pressure?";
    const first = mockFetch({ [EPMC]: epmc(12), [JEV]: jevReply });
    const a = await session(first, question).quick();
    expect(a.cached).toBe(false);
    expect(jevCalls(first)).toBeGreaterThan(0);

    const again = mockFetch({ [EPMC]: epmc(12), [JEV]: jevReply });
    const b = await session(again, "does COFFEE raise blood pressure").quick();
    expect(jevCalls(again)).toBe(0);
    expect(b).toMatchObject({ cached: true, search_id: a.search_id });
    expect(b.results).toHaveLength(12);
    expect(b.verdict!.headline).toBe(a.verdict!.headline);
    expect(b.total_found).toBe(12);
    expect(b.notices.some((n) => n.startsWith("Resultado guardado del"))).toBe(true);

    // «Actualizar»: búsqueda nueva, aunque las clasificaciones siguen en caché (sin Jev para los papers)
    const fresh = mockFetch({ [EPMC]: epmc(12), [JEV]: jevReply });
    const c = await session(fresh, question, { refresh: true }).quick();
    expect(c.cached).toBe(false);
    expect(c.search_id).not.toBe(a.search_id);
    const classifyCalls = fresh.calls.filter((x) => x.url.href.startsWith(JEV) && (x.body as { questions: object }).questions && "relevant" in (x.body as { questions: object }).questions);
    expect(classifyCalls).toHaveLength(0);
  });

  it("classifications are reused per paper and question, not across questions or models", async () => {
    const paper = { source_id: "MED:77", pmid: "77", title: "Tea and sleep", abstract: "Tea reduced sleep.", publication_types: [] };
    const classify = async (m: ReturnType<typeof mockFetch>, question: string, e = env()) =>
      (await (await createApp({ fetchFn: m.fn }).request("/api/classify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question, papers: [paper] }) }, e)).json()) as { cached: number };
    // Sin búsqueda asociada no se guarda nada; con ella, sí
    const m1 = mockFetch({ [EPMC]: epmc(1), [JEV]: jevReply });
    const plan = await localApi(m1.fn, env()).plan({ question: "Does tea worsen sleep?" });
    await localApi(m1.fn, env()).classify({ question: "Does tea worsen sleep?", papers: [paper], search_id: plan.search_id });
    const m2 = mockFetch({ [JEV]: jevReply });
    expect(await classify(m2, "does tea worsen sleep")).toMatchObject({ cached: 1 });
    expect(jevCalls(m2)).toBe(0);
    const m3 = mockFetch({ [JEV]: jevReply });
    expect(await classify(m3, "Does tea improve sleep?")).toMatchObject({ cached: 0 });
    expect(jevCalls(m3)).toBe(1);
    const m4 = mockFetch({ [JEV]: jevReply });
    expect(await classify(m4, "Does tea worsen sleep?", { ...env(), JEV_MODEL: "jev-next" })).toMatchObject({ cached: 0 });
  });
});

describe("keys", () => {
  it("normalizes the question (English if available) and uses the canonical paper key", () => {
    expect(normalizeQuestion("¿La leche es buena?", "Is milk good for bones?")).toBe("is milk good for bones");
    expect(normalizeQuestion("¿Café y corazón?")).toBe("cafe y corazon");
    const p: Paper = { source_id: "MED:1", title: "T", abstract: "a", publication_types: [], doi: "10.1/X", pmid: "1" };
    expect(paperKey(p)).toBe("doi:10.1/x");
  });
});

describe("searches stored in D1", () => {
  it("a whole search is saved and can be read back by id", async () => {
    const env = testEnv({ DB });
    const m = mockFetch({ [EPMC]: epmc(12) });
    const api = localApi(m.fn, env);
    const s = new SearchSession(api, { question: "Is milk good for bones?", limit: 12, backend: "fake", batchSize: 5, sources: ["europepmc"] });
    const quick = await s.quick();
    expect(quick.search_id).toMatch(/^[A-Za-z0-9_-]{12}$/);

    const resp = await createApp({ fetchFn: m.fn }).request(`/api/searches/${quick.search_id}`, {}, env);
    expect(resp.status).toBe(200);
    const stored = (await resp.json()) as StoredSearch;
    expect(stored).toMatchObject({ id: quick.search_id, question: "Is milk good for bones?", phase: "quick" });
    expect(stored.plan.queries).toEqual(quick.results.length ? expect.any(Array) : []);
    // Los mismos papers, en el orden en que se analizaron, con su clasificación
    expect(stored.results).toHaveLength(12);
    const byId = new Map(quick.results.map((r) => [r.paper.source_id, r]));
    for (const r of stored.results) {
      expect(r.classification).toEqual(byId.get(r.paper.source_id)!.classification);
      expect(r.paper.title).toBe(byId.get(r.paper.source_id)!.paper.title);
    }
  });

  it("the exhaustive phase is recorded and papers already stored are not duplicated", async () => {
    const env = testEnv({ DB });
    const m = mockFetch({ [EPMC]: epmc(8) });
    const s = new SearchSession(localApi(m.fn, env), { question: "Is milk good for teeth?", limit: 4, backend: "fake", batchSize: 4, sources: ["europepmc"] });
    const quick = await s.quick();
    await s.exhaustive({ max: 8 });
    const stored = (await (await createApp({ fetchFn: m.fn }).request(`/api/searches/${quick.search_id}`, {}, env)).json()) as StoredSearch;
    expect(stored.phase).toBe("exhaustive");
    expect(stored.results).toHaveLength(8);
    expect(new Set(stored.results.map((r) => r.paper.source_id)).size).toBe(8);
  });

  it("the client cannot write results: only what the server classified is stored", async () => {
    const env = testEnv({ DB });
    const app = createApp({ fetchFn: mockFetch({ [EPMC]: epmc(1) }).fn });
    const plan = (await (await app.request("/api/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: "Is milk good for skin?" }) }, env)).json()) as { search_id: string };
    // Aunque el cliente mande una «clasificación», el servidor clasifica de nuevo y guarda la suya
    const forged = { source_id: "MED:9", title: "Forged", abstract: "x", publication_types: [], classification: { answer: "yes" } };
    const body = JSON.stringify({ question: "Is milk good for skin?", search_id: plan.search_id, papers: [forged] });
    const { results } = (await (await app.request("/api/classify", { method: "POST", headers: { "Content-Type": "application/json" }, body }, env)).json()) as { results: { classification: unknown }[] };
    const stored = (await (await app.request(`/api/searches/${plan.search_id}`, {}, env)).json()) as StoredSearch;
    expect(stored.results[0]!.classification).toEqual(results[0]!.classification);
  });

  it("unknown or malformed ids are 404; without a database, searches are not saved", async () => {
    const app = createApp({ fetchFn: mockFetch({}).fn });
    expect((await app.request("/api/searches/AAAAAAAAAAAA", {}, testEnv({ DB }))).status).toBe(404);
    expect((await app.request("/api/searches/x'--", {}, testEnv({ DB }))).status).toBe(404);
    const m = mockFetch({ [EPMC]: epmc(1) });
    const plan = await localApi(m.fn, testEnv()).plan({ question: "Is milk good for bones?" });
    expect(plan.search_id).toBeUndefined();
  });
});

it("a physical-science search uses the physics questions and is stored and reloaded with them (#61)", async () => {
  const jevPhysical = (call: Call) => {
    const q = (call.body as { questions: Record<string, { criteria?: Record<string, string> }> }).questions;
    if (q.field) return json({ answers: { field: { choice: "physical", probabilities: { physical: 1 }, confidence: 1 } } });
    expect(Object.keys(q.design!.criteria!)).toContain("measurement");
    return json({
      answers: {
        relevant: { noul: 0.9 },
        answer: { choice: "no_effect", probabilities: { no_effect: 1 }, confidence: 1 },
        design: { choice: "measurement", probabilities: { measurement: 1 }, confidence: 1 },
        humans: { noul: 0.1 },
      },
    });
  };
  const env = testEnv({ DB, PAPERJEV_BACKEND: "jev", TYPESAFE_API_KEY: "k" });
  const m = mockFetch({ [EPMC]: epmc(12), [JEV]: jevPhysical });
  const app = createApp({ fetchFn: m.fn });
  const api = localApi(m.fn, env);
  api.stored = async (id) => (await (await app.request(`/api/searches/${id}`, {}, env)).json()) as StoredSearch;
  const question = "Is dark matter made of axions?";
  const first = await new SearchSession(api, { question, limit: 12, backend: "jev", batchSize: 6, sources: ["europepmc"] }).quick();
  expect(first.results.every((r) => r.classification?.design === "measurement")).toBe(true);
  const again = await new SearchSession(api, { question, limit: 12, backend: "jev", batchSize: 6, sources: ["europepmc"] }).quick();
  expect(again.cached).toBe(true);
  expect(again.results.filter((r) => r.classification)).toHaveLength(12);
});

it("only open-licensed abstracts are stored in full; the rest as an excerpt (#21)", async () => {
  const env = testEnv({ DB });
  const long = `${"Background sentence about the topic. ".repeat(12)}Conclusions: Milk helps bones in adults.`;
  const m = mockFetch({
    [EPMC]: json({
      hitCount: 2,
      resultList: {
        result: [
          { id: "901", source: "MED", pmid: "901", title: "Open milk study", abstractText: long, license: "cc by" },
          { id: "902", source: "MED", pmid: "902", title: "Closed milk study", abstractText: long },
        ],
      },
    }),
  });
  const r = await new SearchSession(localApi(m.fn, env), { question: "Does milk help adult bones?", limit: 2, backend: "fake", batchSize: 2, sources: ["europepmc"] }).quick();
  const stored = (await (await createApp({ fetchFn: m.fn }).request(`/api/searches/${r.search_id}`, {}, env)).json()) as StoredSearch;
  const byTitle = Object.fromEntries(stored.results.map((x) => [x.paper.title, x.paper]));
  expect(byTitle["Open milk study"]!.abstract).toBe(long);
  expect(byTitle["Closed milk study"]!.abstract).toBe("Milk helps bones in adults.");
  expect(byTitle["Closed milk study"]!.abstract_is_excerpt).toBe(true);
});

it("a repeated question reuses the saved search with the most papers, not the latest small one (#12)", async () => {
  const env = testEnv({ DB });
  const question = "Does green tea improve memory?";
  // Primero una de 15 y después una de 12: las dos superan el mínimo; gana la de más papers
  for (const n of [15, 12]) {
    const m = mockFetch({ [EPMC]: epmc(n) });
    const api = localApi(m.fn, env);
    await new SearchSession(api, { question, limit: n, backend: "fake", batchSize: 6, sources: ["europepmc"], refresh: true }).quick();
  }
  const plan = await localApi(mockFetch({}).fn, env).plan({ question });
  expect(plan.cached?.n).toBe(15);
});

it("the same question saved in both languages: each language gets its own search", async () => {
  const env = testEnv({ DB });
  const en = "Does cocoa lower blood pressure?";
  const es = "¿El cacao baja la tensión arterial?";
  // Primero en inglés con más papers; luego en español, traducida igual, con menos
  await new SearchSession(localApi(mockFetch({ [EPMC]: epmc(15) }).fn, env), { question: en, limit: 15, backend: "fake", batchSize: 5, sources: ["europepmc"] }).quick();
  const saved = await new SearchSession(localApi(mockFetch({ [EPMC]: epmc(12) }).fn, env), { question: es, limit: 12, backend: "fake", batchSize: 6, sources: ["europepmc"], translate: async () => en, refresh: true }).quick();
  const plan = await localApi(mockFetch({}).fn, env).plan({ question: es, question_en: en });
  expect(plan).toMatchObject({ search_id: saved.search_id, cached: { n: 12 } });
});

it("without the access key, saved questions are shown, however old, but nothing new is searched", async () => {
  const env = testEnv({ DB, ACCESS_KEY: "secreto" });
  const question = "¿El ejercicio mejora el ánimo?";
  // La búsqueda guardada, con clave y hace 90 días (más allá del TTL de 30)
  const m = mockFetch({ [EPMC]: epmc(12) });
  const saved = await new SearchSession(localApi(m.fn, env), { question, limit: 12, backend: "fake", batchSize: 6, sources: ["europepmc"] }).quick();
  await DB.prepare("UPDATE searches SET created_at = created_at - ? WHERE id = ?").bind(90 * 86_400_000, saved.search_id).run();

  const net = mockFetch({});
  const plan = (body: object) =>
    createApp({ fetchFn: net.fn }).request("/api/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);
  // Misma pregunta, con otra traducción del navegador: la encuentra por el texto
  const open = await plan({ question, question_en: "Does physical exercise improve mood?" });
  expect(open.status).toBe(200);
  expect(await open.json()).toMatchObject({ search_id: saved.search_id, cached: { n: 12 } });
  // Sin traducción del navegador, el Worker no traduce (no gasta cupo) y la encuentra igual
  expect(await (await plan({ question })).json()).toMatchObject({ search_id: saved.search_id });
  // Otra pregunta con el mismo slug (aquí, solo cambian los signos) no se lleva esos resultados
  expect((await plan({ question: "El ejercicio mejora el ánimo", question_en: "Exercise and mood" })).status).toBe(401);
  // Lo que costaría: pregunta nueva, «Actualizar» o consulta a mano
  expect((await plan({ question: "Does yoga improve mood?" })).status).toBe(401);
  expect((await plan({ question, refresh: true })).status).toBe(401);
  expect((await plan({ question, query: "exercise AND mood" })).status).toBe(401);
  // Nada de lo anterior ha salido a la red (ni traductores ni fuentes)
  expect(net.calls).toHaveLength(0);
  // Con clave, la de hace 90 días ya no vale: búsqueda nueva
  expect((await localApi(mockFetch({ [EPMC]: epmc(12) }).fn, env).plan({ question })).cached).toBeUndefined();
});

it("a question approved for the home gallery does not expire", async () => {
  const env = testEnv({ DB });
  const question = "¿El té verde ayuda a adelgazar?";
  const old = await new SearchSession(localApi(mockFetch({ [EPMC]: epmc(10) }).fn, env), { question, limit: 10, backend: "fake", batchSize: 5, sources: ["europepmc"] }).quick();
  await setSlugFlags(DB, old.slug!, { gallery: 1 });
  // Después de aprobarla se repite con más papers: esa búsqueda nueva no lleva la marca, pero tampoco caduca
  const saved = await new SearchSession(localApi(mockFetch({ [EPMC]: epmc(12) }).fn, env), { question, limit: 12, backend: "fake", batchSize: 6, sources: ["europepmc"], refresh: true }).quick();
  await DB.prepare("UPDATE searches SET created_at = created_at - ? WHERE slug = ?").bind(90 * 86_400_000, saved.slug).run();
  // Las dos búsquedas de la pregunta (mismo slug) pasan a ser de hace 90 días, más allá del TTL de 30: vale la de más papers, sin salir a la red
  const net = mockFetch({});
  expect(await localApi(net.fn, env).plan({ question, question_en: "Does green tea help weight loss?" })).toMatchObject({ search_id: saved.search_id, cached: { n: 12 } });
  expect(net.calls).toHaveLength(0);
  // Oculta de la galería, vuelve a caducar
  await setSlugFlags(DB, saved.slug!, { gallery: -1 });
  expect((await localApi(mockFetch({ [EPMC]: epmc(12) }).fn, env).plan({ question })).cached).toBeUndefined();
});

it("a question's page reads only its own papers, not those of every search (D1 daily read limit)", async () => {
  let sql = "";
  const spy = { prepare: (s: string) => ((sql = s), DB.prepare(s)) } as unknown as D1Database;
  await searchForPage(spy, "x", "jev-latest");
  const plan = (await DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind("x", "jev-latest").all<{ detail: string }>()).results;
  // Ninguna tabla de verdad se recorre entera (s es la búsqueda elegida, ya filtrada por slug)
  expect(plan.map((r) => r.detail).filter((d) => /^SCAN (sp|p|c|searches|papers|classifications|search_papers)\b/.test(d))).toEqual([]);
});
