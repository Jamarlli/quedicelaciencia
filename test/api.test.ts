import { describe, expect, it } from "vitest";

import type { AppConfig } from "../src/core/models";
import { createApp } from "../src/worker/app";
import type { Env } from "../src/worker/config";
import { EPMC, fixture, json, mockFetch, testEnv } from "./helpers";

const PAPER = { source_id: "MED:1", title: "Milk and bone", abstract: "Milk increased bone mineral density." };

function request(path: string, body?: unknown, env: Env = testEnv(), headers: Record<string, string> = {}) {
  const m = mockFetch({ [EPMC]: json(fixture("europepmc_milk.json")) });
  const app = createApp({ fetchFn: m.fn });
  const init: RequestInit =
    body === undefined
      ? {}
      : { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) };
  return app.request(path, init, env);
}

describe("GET /api/config", () => {
  it("describes the backend and the limits", async () => {
    const config = (await (await request("/api/config")).json()) as AppConfig;
    expect(config).toMatchObject({ backend: "fake", backend_error: null, access_required: false });
    expect(config.batch_size).toBeLessThanOrEqual(25);
  });

  it("reports a missing Jev key", async () => {
    const config = (await (await request("/api/config", undefined, testEnv({ PAPERJEV_BACKEND: "jev" }))).json()) as AppConfig;
    expect(config.backend_error).toMatch(/TYPESAFE_API_KEY/);
  });
});

describe("POST /api/classify", () => {
  it("classifies with the fake backend", async () => {
    const resp = await request("/api/classify", { question: "Is milk good for bones?", papers: [PAPER] });
    expect(resp.status).toBe(200);
    const { results } = (await resp.json()) as { results: { classification: { weight: number } }[] };
    expect(results).toHaveLength(1);
    expect(results[0]!.classification.weight).toBeGreaterThanOrEqual(0);
  });

  it("returns 503 when Jev has no key", async () => {
    const resp = await request("/api/classify", { question: "Is milk good?", papers: [PAPER] }, testEnv({ PAPERJEV_BACKEND: "jev" }));
    expect(resp.status).toBe(503);
  });

  it("rejects batches over the per-invocation limit", async () => {
    const papers = Array.from({ length: 11 }, (_, i) => ({ ...PAPER, source_id: `MED:${i}` }));
    expect((await request("/api/classify", { question: "Is milk good?", papers })).status).toBe(422);
  });
});

describe("validation", () => {
  it.each([
    ["/api/plan", { question: "" }],
    ["/api/plan", { question: "ok" }],
    ["/api/search", { query: "milk", page_size: 0 }],
    ["/api/search", { query: "milk", sort: "random" }],
    ["/api/classify", { question: "Is milk good?", papers: [{ title: "no id" }] }],
  ])("%s %j → 422", async (path, body) => {
    expect((await request(path, body)).status).toBe(422);
  });

  it("rejects a non-JSON body", async () => {
    const app = createApp({ fetchFn: mockFetch({}).fn });
    const resp = await app.request("/api/plan", { method: "POST", body: "no json" }, testEnv());
    expect(resp.status).toBe(422);
  });
});

describe("access key (test deployment)", () => {
  const env = testEnv({ ACCESS_KEY: "secreto" });

  it("is required for the API when configured", async () => {
    expect((await request("/api/search", { query: "milk" }, env)).status).toBe(401);
    expect((await request("/api/search", { query: "milk" }, env, { "x-access-key": "mal" })).status).toBe(401);
  });

  it("lets requests with the right key through", async () => {
    expect((await request("/api/search", { query: "milk" }, env, { "x-access-key": "secreto" })).status).toBe(200);
  });

  it("lets the admin key through too, so the admin panel can approve questions", async () => {
    const admin = testEnv({ ACCESS_KEY: "secreto", ADMIN_KEY: "jefe" });
    expect((await request("/api/search", { query: "milk" }, admin, { "x-admin-key": "jefe" })).status).toBe(200);
    expect((await request("/api/search", { query: "milk" }, admin, { "x-admin-key": "mal" })).status).toBe(401);
  });

  it("does not ask for it to report a wrong classification (it has its own per-IP limit)", async () => {
    const resp = await request("/api/feedback", { search_id: "abcdefghijkl", suggested: "no", paper: PAPER }, env);
    expect(resp.status).not.toBe(401);
  });

  it("does not block the public config", async () => {
    const config = (await (await request("/api/config", undefined, env)).json()) as AppConfig;
    expect(config.access_required).toBe(true);
  });
});
