import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { assess } from "../src/core/evidence";
import { SearchSession } from "../src/core/pipeline";
import { createApp } from "../src/worker/app";
import { getSettings } from "../src/worker/config";
import { type GalleryRow, saveVerdict, searchForPage } from "../src/worker/db";
import { AUTO_INDEX_MIN_RELEVANT, autoIndexable, isBlocked, robotsTxt, shouldIndex, sitemapXml } from "../src/worker/indexing";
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
beforeEach(() => {
  noSleep();
});

describe("indexing criteria (#18)", () => {
  it("automatic indexing needs enough evidence, moderate or high certainty and no sensitive terms", () => {
    const ok = { question: "Does coffee raise blood pressure?", n_relevant: AUTO_INDEX_MIN_RELEVANT, certainty: "moderada" };
    expect(autoIndexable(ok)).toBe(true);
    expect(autoIndexable({ ...ok, n_relevant: AUTO_INDEX_MIN_RELEVANT - 1 })).toBe(false);
    expect(autoIndexable({ ...ok, certainty: "baja" })).toBe(false);
    expect(autoIndexable({ ...ok, question: "¿El porno afecta al cerebro?" })).toBe(false);
    expect(isBlocked("¿La cocaína daña el corazón?")).toBe(true);
    expect(isBlocked("Do research methods matter?")).toBe(false);
  });

  it("without AUTO_INDEX only approved questions are indexed; hidden never", () => {
    const base = { question: "Does coffee raise blood pressure?", n_relevant: 100, certainty: "alta" };
    expect(shouldIndex({ ...base, approved: false, hidden: false, autoIndex: false })).toBe(false);
    expect(shouldIndex({ ...base, approved: true, hidden: false, autoIndex: false })).toBe(true);
    expect(shouldIndex({ ...base, approved: false, hidden: false, autoIndex: true })).toBe(true);
    expect(shouldIndex({ ...base, approved: true, hidden: true, autoIndex: true })).toBe(false);
  });

  it("sitemap and robots.txt", () => {
    const xml = sitemapXml("https://x.test", [{ slug: "la-leche", updated_at: Date.UTC(2026, 8, 24) }]);
    expect(xml).toContain("<loc>https://x.test/es/q/la-leche</loc><lastmod>2026-09-24</lastmod>");
    expect(xml).toContain('hreflang="en" href="https://x.test/en/q/la-leche"');
    expect(robotsTxt("https://x.test")).toContain("Sitemap: https://x.test/sitemap.xml");
  });
});

describe("admin panel, sitemap and gallery", () => {
  const env = () => testEnv({ DB, ADMIN_KEY: "adm" });
  const app = () => createApp({ fetchFn: mockFetch({}).fn });
  const admin = (path: string, init: RequestInit = {}) =>
    app().request(path, { ...init, headers: { "Content-Type": "application/json", "x-admin-key": "adm", ...init.headers } }, env());

  beforeAll(async () => {
    const m = mockFetch({
      [EPMC]: json({ hitCount: 3, resultList: { result: [1, 2, 3].map((i) => ({ id: String(i), source: "MED", pmid: String(i), title: `Tea study ${i}`, abstractText: "Tea improved sleep." })) } }),
    });
    await new SearchSession(localApi(m.fn, env()), { question: "Does tea improve sleep?", limit: 3, backend: "fake", sources: ["europepmc"] }).quick();
  });

  it("a new search is not in the sitemap nor indexable until approved", async () => {
    const sitemap = async () => (await app().request("https://x.test/sitemap.xml", {}, env())).text();
    const page = async () => (await app().request("https://x.test/es/q/does-tea-improve-sleep", {}, env())).text();
    expect(await sitemap()).not.toContain("does-tea-improve-sleep");
    expect(await page()).toContain('<meta name="robots" content="noindex">');

    const list = (await (await admin("/api/admin/searches")).json()) as { slug: string; indexable: boolean; gallery: number }[];
    expect(list.find((x) => x.slug === "does-tea-improve-sleep")).toMatchObject({ indexable: false, gallery: 0 });
    expect((await admin("/api/admin/searches/does-tea-improve-sleep", { method: "POST", body: JSON.stringify({ indexable: true, gallery: 1 }) })).status).toBe(200);

    expect(await sitemap()).toContain("<loc>https://x.test/es/q/does-tea-improve-sleep</loc>");
    // La página de /en/ no estaba en caché: ya sale indexable
    expect(await (await app().request("https://x.test/en/q/does-tea-improve-sleep", {}, env())).text()).toContain('<meta name="robots" content="index, follow">');
    const gallery = (await (await app().request("/api/gallery", {}, env())).json()) as { slug: string }[];
    expect(gallery.map((g) => g.slug)).toContain("does-tea-improve-sleep");

    // La galería trae el veredicto de su página (#91), y pintar la página lo actualiza si ha cambiado
    const expected = async () => {
      const s = (await searchForPage(DB, "does-tea-improve-sleep", getSettings(env()).jevModel))!;
      const v = assess(s.results);
      return { label: v.label, certainty: v.certainty, n_relevant: s.n_relevant };
    };
    const featured = async () => ((await (await app().request("/api/gallery", {}, env())).json()) as GalleryRow[]).find((g) => g.slug === "does-tea-improve-sleep");
    expect(await featured()).toEqual({ slug: "does-tea-improve-sleep", question: "Does tea improve sleep?", ...(await expected()) });
    await saveVerdict(DB, "does-tea-improve-sleep", { label: "yes", certainty: "baja", relevant: 99 });
    expect(await featured()).toMatchObject({ label: "yes", n_relevant: 99 });
    await app().request("https://x.test/es/q/does-tea-improve-sleep", {}, env());
    expect(await featured()).toMatchObject(await expected());

    // Oculta: fuera del sitemap y de la galería aunque siga aprobada
    await admin("/api/admin/searches/does-tea-improve-sleep", { method: "POST", body: JSON.stringify({ gallery: -1 }) });
    expect(await sitemap()).not.toContain("does-tea-improve-sleep");
    expect(((await (await app().request("/api/gallery", {}, env())).json()) as unknown[]).length).toBe(0);
  });

  it("admin routes need the key; delete removes the question", async () => {
    expect((await app().request("/api/admin/searches", {}, env())).status).toBe(404);
    expect((await admin("/api/admin/searches/x", { method: "POST", body: JSON.stringify({ gallery: 5 }) })).status).toBe(422);
    expect(((await (await admin("/api/admin/searches/does-tea-improve-sleep", { method: "DELETE" })).json()) as { deleted: number }).deleted).toBeGreaterThan(0);
    expect((await app().request("https://x.test/es/q/does-tea-improve-sleep", {}, env())).status).toBe(404);
  });
});

describe("canonical domain (#28)", () => {
  const app = () => createApp({ fetchFn: mockFetch({}).fn });
  const env = () => testEnv({ DB, CANONICAL_HOST: "quedicelaciencia.pages.dev" });

  it("redirects pages from workers.dev, keeps the API and the canonical host", async () => {
    const old = await app().request("https://paper-jev.x.workers.dev/es/q/la-leche?x=1", {}, env());
    expect(old.status).toBe(301);
    expect(old.headers.get("location")).toBe("https://quedicelaciencia.pages.dev/es/q/la-leche?x=1");
    const api = await app().request("https://paper-jev.x.workers.dev/api/config", {}, env());
    expect(api.status).toBe(200);
    expect(((await api.json()) as { canonical_host: string }).canonical_host).toBe("quedicelaciencia.pages.dev");
    const robots = await app().request("https://quedicelaciencia.pages.dev/robots.txt", {}, env());
    expect(robots.status).toBe(200);
  });
});
