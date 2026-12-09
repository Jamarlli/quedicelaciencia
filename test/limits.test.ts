import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/worker/app";
import type { Env } from "../src/worker/config";
import { clientKey } from "../src/worker/limits";
import { localD1 } from "./d1";
import { type Call, JEV, json, mockFetch, noSleep, testEnv } from "./helpers";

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
  await DB.prepare("DELETE FROM rate_limits").run();
});

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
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
  return json({ answers, usage: { input_tokens: 800 } });
};
const env = (extra: Env = {}) => testEnv({ DB, PAPERJEV_BACKEND: "jev", TYPESAFE_API_KEY: "k", RATE_SALT: "salt", ...extra });
const post = (app: ReturnType<typeof createApp>, path: string, body: unknown, e: Env, ip = "203.0.113.7") =>
  app.request(path, { method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }, e);
const paper = (i: number) => ({ source_id: `MED:${i}`, pmid: String(i), title: `Paper ${i}`, abstract: "a", publication_types: [] });

describe("per-IP limits (#14)", () => {
  it("the IP is never stored: a salted hash that changes every day", async () => {
    const day = Date.UTC(2026, 8, 24, 12);
    const a = await clientKey("203.0.113.7", "salt", day);
    expect(a).toBe(await clientKey("203.0.113.7", "salt", day + 3_600_000));
    expect(a).not.toBe(await clientKey("203.0.113.7", "salt", day + 86_400_000));
    expect(a).not.toBe(await clientKey("203.0.113.8", "salt", day));
    expect(a).not.toContain("203");
    const { results } = await DB.prepare("SELECT key FROM rate_limits").all();
    expect(JSON.stringify(results)).not.toContain("203.0.113");
  });

  it("new searches per hour are limited per IP", async () => {
    const app = createApp({ fetchFn: mockFetch({ [JEV]: jev }).fn });
    const e = env({ LIMIT_SEARCHES_PER_HOUR: "2" });
    for (const q of ["Does salt raise blood pressure?", "Does salt cause stroke?"]) expect((await post(app, "/api/plan", { question: q }, e)).status).toBe(200);
    const third = await post(app, "/api/plan", { question: "Does salt cause headaches?" }, e);
    expect(third.status).toBe(429);
    expect(((await third.json()) as { detail: string }).detail).toMatch(/muchas búsquedas nuevas/);
    // Otra IP no se ve afectada
    expect((await post(app, "/api/plan", { question: "Does salt cause headaches?" }, e, "198.51.100.1")).status).toBe(200);
 
    // Las evaluaciones del proyecto, con ADMIN_KEY, no cuentan
    const admin = await app.request("/api/plan", { method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.7", "x-admin-key": "adm" }, body: JSON.stringify({ question: "Does salt cause gout?" }) }, { ...e, ADMIN_KEY: "adm" });
    expect(admin.status).toBe(200);
  });

  it("papers paid to Jev per hour are limited, also when calling /api/classify directly; cached ones are free", async () => {
    const app = createApp({ fetchFn: mockFetch({ [JEV]: jev }).fn });
    const e = env({ LIMIT_PAPERS_PER_HOUR: "3" });
    const question = "Does coffee cause insomnia?";
    const plan = (await (await post(app, "/api/plan", { question }, e)).json()) as { search_id: string };
    expect((await post(app, "/api/classify", { question, papers: [paper(1), paper(2)], search_id: plan.search_id }, e)).status).toBe(200);
    expect((await post(app, "/api/classify", { question, papers: [paper(3), paper(4)] }, e)).status).toBe(429);
    // Los ya clasificados salen de la caché y no cuentan
    expect((await post(app, "/api/classify", { question, papers: [paper(1), paper(2)] }, e)).status).toBe(200);
  });
});

describe("Turnstile (#14)", () => {
  it("without a valid token no new search starts; with one it does", async () => {
    const m = mockFetch({
      [JEV]: jev,
      [SITEVERIFY]: async (call) => json({ success: call.method === "POST" && validTokens.has(await tokenOf(call)) }),
    });
    const validTokens = new Set(["good-token"]);
    let lastBody: FormData | null = null;
    const tokenOf = async (_: Call) => String(lastBody?.get("response"));
    const fetchFn: typeof fetch = async (input, init) => {
      if (String(input).startsWith(SITEVERIFY)) lastBody = init?.body as FormData;
      return m.fn(input, init);
    };
    const app = createApp({ fetchFn });
    const e = env({ TURNSTILE_SECRET: "secret", TURNSTILE_SITE_KEY: "site-key" });
    expect((await post(app, "/api/plan", { question: "Does tea prevent colds?" }, e)).status).toBe(403);
    expect((await post(app, "/api/plan", { question: "Does tea prevent colds?", turnstile_token: "bad" }, e)).status).toBe(403);
    expect((await post(app, "/api/plan", { question: "Does tea prevent colds?", turnstile_token: "good-token" }, e)).status).toBe(200);
    expect(lastBody!.get("secret")).toBe("secret");
    expect(lastBody!.get("remoteip")).toBe("203.0.113.7");
    // La web recibe la clave pública para pintar el widget
    const config = (await (await app.request("/api/config", {}, e)).json()) as { turnstile_site_key: string };
    expect(config.turnstile_site_key).toBe("site-key");
  });
});

it("the project's own tests (ADMIN_KEY) skip the captcha, like the IP limits", async () => {
  const app = createApp({ fetchFn: mockFetch({ [JEV]: jev }).fn });
  const e = env({ TURNSTILE_SECRET: "secret", ADMIN_KEY: "adm" });
  const req = (headers: Record<string, string>) =>
    app.request("/api/plan", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ question: "Does tea prevent flu?" }) }, e);
  expect((await req({})).status).toBe(403);
  expect((await req({ "x-admin-key": "adm" })).status).toBe(200);
});
