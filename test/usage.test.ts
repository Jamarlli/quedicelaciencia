import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ApiError } from "../src/core/models";
import { SearchSession } from "../src/core/pipeline";
import { createApp } from "../src/worker/app";
import { getSettings } from "../src/worker/config";
import { limits } from "../src/worker/usage";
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
beforeEach(async () => {
  noSleep();
  await DB.prepare("DELETE FROM usage").run();
});

const env = () => testEnv({ DB, PAPERJEV_BACKEND: "jev", TYPESAFE_API_KEY: "k", ADMIN_KEY: "admin" });
const { daily, monthly } = limits(getSettings(env()));
const today = () => new Date().toISOString().slice(0, 10);
const spent = (day: string, usd: number) =>
  DB.prepare(
    "INSERT INTO usage (day, provider, requests, input_tokens, cost_usd) VALUES (?, 'jev', 1, 1, ?) ON CONFLICT (day, provider) DO UPDATE SET cost_usd = cost_usd + excluded.cost_usd",
  )
    .bind(day, usd)
    .run();

// Jev simulado que informa de 800 tokens de entrada por llamada
const jev = (call: Call) => {
  const q = (call.body as { questions: Record<string, unknown> }).questions;
  const answers = q.field
    ? { field: { choice: "health", probabilities: { health: 1 }, confidence: 1 } }
    : {
        relevant: { noul: 0.9 },
        answer: { choice: "yes", probabilities: { yes: 1 }, confidence: 1 },
        design: { choice: "cohort", probabilities: { cohort: 1 }, confidence: 1 },
        humans: { noul: 0.9 },
      };
  return json({ answers, usage: { input_tokens: 800, output_tokens: 20 } });
};
const epmc = (n: number, offset = 0) =>
  json({
    hitCount: n,
    resultList: { result: Array.from({ length: n }, (_, i) => ({ id: String(offset + i + 1), source: "MED", pmid: String(offset + i + 1), title: `Salt study ${offset + i + 1}`, abstractText: "Salt raised blood pressure." })) },
  });
const paper = (i: number) => ({ source_id: `MED:${900 + i}`, pmid: String(900 + i), title: `Paper ${i}`, abstract: "a", publication_types: [] });

describe("spending control (#13)", () => {
  it("records Jev's input tokens and their cost per day", async () => {
    const api = localApi(mockFetch({ [JEV]: jev }).fn, env());
    await api.classify({ question: "Does salt raise blood pressure?", papers: [paper(1), paper(2)] });
    const row = await DB.prepare("SELECT * FROM usage").first<{ day: string; requests: number; input_tokens: number; cost_usd: number }>();
    expect(row).toMatchObject({ day: today(), requests: 2, input_tokens: 1600 });
    expect(row!.cost_usd).toBeCloseTo((1600 / 1e6) * 0.042);
  });

  it("over the daily or monthly cap, new searches are refused with a clear message", async () => {
    const api = localApi(mockFetch({ [JEV]: jev, [EPMC]: epmc(3) }).fn, env());
    await spent(today(), daily + 0.01);
    await expect(api.plan({ question: "Does salt raise blood pressure?" })).rejects.toThrow(/límite de uso de hoy/);
    await expect(api.classify({ question: "Does salt raise blood pressure?", papers: [paper(3)] })).rejects.toMatchObject({ status: 429 });

    await DB.prepare("DELETE FROM usage").run();
    // Días anteriores del mismo mes (si hoy es día 1, todo cae hoy: vale igual para el tope mensual)
    const monthDay = `${today().slice(0, 7)}-01`;
    await spent(monthDay, monthly);
    await expect(api.plan({ question: "Does salt raise blood pressure?" })).rejects.toThrow(/límite de uso (de este mes|de hoy)/);
  });

  it("papers already classified are still served over the cap (no Jev needed)", async () => {
    const m = mockFetch({ [JEV]: jev });
    const api = localApi(m.fn, env());
    const plan = await api.plan({ question: "Does sugar raise blood pressure?" });
    await api.classify({ question: "Does sugar raise blood pressure?", papers: [paper(4)], search_id: plan.search_id });
    await spent(today(), daily + 1);
    const again = await api.classify({ question: "Does sugar raise blood pressure?", papers: [paper(4)] });
    expect(again).toMatchObject({ cached: 1 });
  });

  it("near the daily cap the exhaustive phase stops cleanly, keeping the quick results", async () => {
    await spent(today(), daily * 0.95);
    const m = mockFetch({ [JEV]: jev, [EPMC]: (call) => epmc(20, call.url.searchParams.get("cursorMark") === "*" ? 0 : 20) });
    const s = new SearchSession(localApi(m.fn, env()), { question: "Does salt raise heart rate?", limit: 6, backend: "jev", batchSize: 3, sources: ["europepmc"] });
    const quick = await s.quick();
    expect(quick.results.every((r) => r.classification)).toBe(true);
    const ex = await s.exhaustive({ max: 20 });
    expect(ex.results).toHaveLength(quick.results.length);
    expect(ex.results.some((r) => r.error)).toBe(false);
    expect(ex.notices.at(-1)).toMatch(/búsqueda exhaustiva no está disponible hasta mañana/);
  });

  it("the spending panel needs the admin key", async () => {
    const app = createApp({ fetchFn: mockFetch({}).fn });
    expect((await app.request("/api/usage", {}, env())).status).toBe(404);
    await spent(today(), 0.2);
    const resp = await app.request("/api/usage", { headers: { "x-admin-key": "admin" } }, env());
    expect(await resp.json()).toMatchObject({ today_usd: 0.2, month_usd: 0.2, monthly_limit_usd: monthly, days: [{ day: today() }] });
  });
});

it("ApiError keeps the HTTP status (the session relies on 429)", () => {
  expect(new ApiError("x", 429).status).toBe(429);
});
