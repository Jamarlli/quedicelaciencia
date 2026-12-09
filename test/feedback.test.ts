import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { SearchSession } from "../src/core/pipeline";
import { createApp } from "../src/worker/app";
import { FEEDBACK_PER_HOUR } from "../src/worker/limits";
import { localD1 } from "./d1";
import { EPMC, json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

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

const env = () => testEnv({ DB, ADMIN_KEY: "adm" });
const epmc = (n: number) =>
  json({
    hitCount: n,
    resultList: { result: Array.from({ length: n }, (_, i) => ({ id: String(i + 1), source: "MED", pmid: String(i + 1), title: `Tea study ${i + 1}`, abstractText: "Tea improved sleep." })) },
  });
const send = (body: unknown, ip = "203.0.113.9") =>
  createApp({ fetchFn: mockFetch({}).fn }).request(
    "/api/feedback",
    { method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) },
    env(),
  );

describe("classification feedback (#19)", () => {
  let searchId: string;
  let paper: { source_id: string; pmid?: string | null; title: string; abstract: string; publication_types: string[] };
  let original: unknown;

  beforeAll(async () => {
    const m = mockFetch({ [EPMC]: epmc(4) });
    const r = await new SearchSession(localApi(m.fn, env()), { question: "Does tea improve sleep?", limit: 4, backend: "fake", batchSize: 4, sources: ["europepmc"] }).quick();
    searchId = r.search_id!;
    paper = r.results[0]!.paper;
    original = r.results[0]!.classification;
  });

  it("stores the report with the original classification read from D1, not from the browser", async () => {
    // Aunque el navegador mande una «clasificación», se guarda la que hay en D1
    const resp = await send({ search_id: searchId, suggested: "not_relevant", comment: " About coffee, not tea ", paper: { ...paper, classification: { answer: "fake" } } });
    expect(resp.status).toBe(200);
    const list = (await (
      await createApp({ fetchFn: mockFetch({}).fn }).request("/api/admin/feedback", { headers: { "x-admin-key": "adm" } }, env())
    ).json()) as { suggested: string; comment: string; original: unknown; question_norm: string; paper_key: string }[];
    expect(list[0]).toMatchObject({ suggested: "not_relevant", comment: "About coffee, not tea", question_norm: "does tea improve sleep", original });
    expect(JSON.stringify(list[0])).not.toMatch(/203\.0\.113/);
  });

  it("rejects unknown searches or papers and invalid answers", async () => {
    expect((await send({ search_id: "AAAAAAAAAAAA", suggested: "yes", paper })).status).toBe(404);
    expect((await send({ search_id: searchId, suggested: "yes", paper: { ...paper, source_id: "MED:999", pmid: "999", title: "Other" } })).status).toBe(404);
    expect((await send({ search_id: searchId, suggested: "maybe", paper })).status).toBe(422);
    expect((await send({ search_id: searchId, suggested: "yes", comment: "x".repeat(501), paper })).status).toBe(422);
  });

  it("is limited per IP; the export needs the admin key", async () => {
    for (let i = 0; i < FEEDBACK_PER_HOUR; i++) expect((await send({ search_id: searchId, suggested: "no", paper }, "198.51.100.3")).status).toBe(200);
    expect((await send({ search_id: searchId, suggested: "no", paper }, "198.51.100.3")).status).toBe(429);
    expect((await createApp({ fetchFn: mockFetch({}).fn }).request("/api/admin/feedback", {}, env())).status).toBe(404);
  });
});
