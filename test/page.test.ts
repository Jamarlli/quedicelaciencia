import { existsSync } from "node:fs";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DICTIONARIES } from "../src/core/i18n";

import { SearchSession } from "../src/core/pipeline";
import { slugify } from "../src/core/slug";
import { createApp } from "../src/worker/app";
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

const epmc = (n: number) =>
  json({
    hitCount: n,
    resultList: {
      result: Array.from({ length: n }, (_, i) => ({ id: String(i + 1), source: "MED", pmid: String(i + 1), title: `Milk and bone study ${i + 1}`, abstractText: "Milk improved bone density." })),
    },
  });

it("slugify: lowercase, no accents or signs, cut by word", () => {
  expect(slugify("¿La leche es buena para los huesos?")).toBe("la-leche-es-buena-para-los-huesos");
  expect(slugify("¿Añadir sal engorda?")).toBe("anadir-sal-engorda");
  expect(slugify("x ".repeat(100)).length).toBeLessThanOrEqual(80);
  expect(slugify("¿?")).toBe("pregunta");
});

describe("question page (#17)", () => {
  const env = () => testEnv({ DB });
  const question = "¿La leche es buena para los huesos?";

  beforeAll(async () => {
    const m = mockFetch({ [EPMC]: epmc(12) });
    const r = await new SearchSession(localApi(m.fn, env()), { question, limit: 12, backend: "fake", batchSize: 6, sources: ["europepmc"] }).quick();
    expect(r.slug).toBe("la-leche-es-buena-para-los-huesos");
  });

  it("is full HTML without JavaScript, with the verdict, summary and share metadata", async () => {
    const resp = await createApp({ fetchFn: mockFetch({}).fn }).request("https://paper.test/es/q/la-leche-es-buena-para-los-huesos", {}, env());
    expect(resp.status).toBe(200);
    const html = await resp.text();
    expect(html).toContain('<html lang="es">');
    expect(html).toContain("<h1>¿La leche es buena para los huesos?</h1>");
    expect(html).toMatch(/<div class="kicker">Veredicto<\/div>\s*<h2>[^<]+<\/h2>/);
    expect(html).toContain('<meta property="og:title" content="¿La leche es buena para los huesos? — quedicelaciencia">');
    expect(html).toMatch(/<meta property="og:description" content="[^"]*certeza/);
    expect(html).toMatch(/<meta property="og:image" content="https:\/\/paper\.test\/og\/es-[a-z_]+\.png">/);
    expect(html).toContain('<link rel="alternate" hreflang="en" href="https://paper.test/en/q/la-leche-es-buena-para-los-huesos">');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toContain("<script");
    // Enlace a la búsqueda interactiva completa (sale de la caché)
    expect(html).toContain(`href="/es/?q=${encodeURIComponent(question)}"`);
  });

  it("the same page in English", async () => {
    const html = await (await createApp({ fetchFn: mockFetch({}).fn }).request("https://paper.test/en/q/la-leche-es-buena-para-los-huesos", {}, env())).text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<div class="kicker">Verdict</div>');
    expect(html).toMatch(/certainty\)/);
  });

  it("an unknown or malformed slug is a 404 that invites to search", async () => {
    const app = createApp({ fetchFn: mockFetch({}).fn });
    const missing = await app.request("https://paper.test/es/q/el-cafe-quita-el-sueno", {}, env());
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("Buscarla ahora");
    expect((await app.request("https://paper.test/es/q/Mal%20Slug", {}, env())).status).toBe(404);
  });
});

it("the page shows the search with the most papers, not just the latest (#17)", async () => {
  const env = testEnv({ DB });
  const question = "¿El café quita el sueño?";
  for (const n of [12, 4]) {
    const m = mockFetch({ [EPMC]: epmc(n) });
    await new SearchSession(localApi(m.fn, env), { question, limit: n, backend: "fake", batchSize: 6, sources: ["europepmc"], refresh: true }).quick();
  }
  const html = await (await createApp({ fetchFn: mockFetch({}).fn }).request("https://paper.test/es/q/el-cafe-quita-el-sueno", {}, env)).text();
  expect(html).toMatch(/12 papers analizados/);
});

it("every verdict has its share image in both languages (#65)", () => {
  const labels = Object.keys(DICTIONARIES.es).filter((k) => k.startsWith("headline.")).map((k) => k.slice("headline.".length));
  expect(labels).toHaveLength(8);
  for (const lang of ["es", "en"]) for (const l of labels) expect(existsSync(new URL(`../public/og/${lang}-${l}.png`, import.meta.url)), `${lang}-${l}`).toBe(true);
});
