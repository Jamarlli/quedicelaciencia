import { existsSync, readFileSync } from "node:fs";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DICTIONARIES } from "../src/core/i18n";

import type { PaperResult } from "../src/core/models";
import { SearchSession } from "../src/core/pipeline";
import { slugify } from "../src/core/slug";
import { createApp } from "../src/worker/app";
import { CONTADOR } from "../src/worker/layout";
import type { PageSearch } from "../src/worker/db";
import { renderQuestionPage } from "../src/worker/page";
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
    expect(html).toMatch(/<h1 class="question"><span class="sr-only">¿<\/span><svg class="q-mark"[^]*?<\/svg>La leche es buena para los huesos\?<\/h1>/);
    expect(html).toMatch(/<h2 class="answer"[^>]*><span class="sr-only">Veredicto: <\/span>(?:[^<]*)<span class="nw">[^<]+<span class="pt (?:yes|no|partial|inconclusive)"/);
    expect(html).toContain('<meta property="og:title" content="¿La leche es buena para los huesos? — quedicelaciencia">');
    expect(html).toMatch(/<meta property="og:description" content="[^"]*certeza/);
    expect(html).toMatch(/<meta property="og:image" content="https:\/\/paper\.test\/og\/es-[a-z_]+\.png">/);
    expect(html).toContain('<link rel="alternate" hreflang="en" href="https://paper.test/en/q/la-leche-es-buena-para-los-huesos">');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain(CONTADOR);
    expect(html.replace(CONTADOR, "")).not.toContain("<script");
    // Los de más peso llegan con su extracto (#91)
    expect(html).toContain('<blockquote lang="en">“Milk improved bone density.”</blockquote>');
    expect(html.match(/<blockquote/g)!.length).toBeLessThanOrEqual(10);
    // Enlace a la búsqueda interactiva completa (sale de la caché)
    expect(html).toContain(`href="/es/?q=${encodeURIComponent(question)}"`);
  });

  it("the same page in English", async () => {
    const html = await (await createApp({ fetchFn: mockFetch({}).fn }).request("https://paper.test/en/q/la-leche-es-buena-para-los-huesos", {}, env())).text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<span class="sr-only">Verdict: </span>');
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
  const size = (path: string) => {
    const png = readFileSync(new URL(`../public/${path}`, import.meta.url));
    const ihdr = new DataView(png.buffer, png.byteOffset);
    return `${ihdr.getUint32(16)}x${ihdr.getUint32(20)}`;
  };
  for (const lang of ["es", "en"]) for (const l of labels) {
    expect(existsSync(new URL(`../public/og/${lang}-${l}.png`, import.meta.url)), `${lang}-${l}`).toBe(true);
    expect(size(`og/${lang}-${l}.png`), `${lang}-${l}`).toBe("1200x630");
  }
  expect(size("og.png")).toBe("1200x630");
});

describe("question page layout (#91)", () => {
  const long = `${"Methods sentence describing the cohort and its follow up. ".repeat(40)}Conclusions: Milk did not change fracture risk.`;
  const result = (i: number, design: string): PaperResult => ({
    paper: { source_id: `MED:${i}`, title: `Study ${i}`, abstract: i < 10 ? long : "", year: 2000 + i, url: `https://doi.org/10.1/${i}`, authors: "Taylor LE, Eslick GD", journal: "Vaccine", publication_types: [] },
    classification: { relevance: 1, raw_answer: "no_effect", answer_probabilities: {}, answer_confidence: 1, design, design_confidence: 0, design_probabilities: {}, humans: 1, answer: "no_effect", uncertain: false, weight: 1 - i / 100 },
    error: null,
  });
  const results = Array.from({ length: 20 }, (_, i) => result(i, i < 8 ? "meta_analysis" : "cohort"));
  const search: PageSearch = {
    id: "x", question: "¿La leche es buena para los huesos?", question_en: "Is milk good for your bones?", plan: { human_focus: true } as PageSearch["plan"],
    phase: "quick", updated_at: Date.UTC(2026, 11, 9), n_analyzed: 40, n_relevant: 20, approved: true, hidden: false, gallery: 1, stored_verdict: null, results,
  };

  it("the top studies count matches the rows, reviews are a list and papers quote only an excerpt", () => {
    const html = renderQuestionPage(search, "es", "https://x.test", "la-leche-es-buena-para-los-huesos");
    const count = Number(html.match(/<h2 id="top">[^<]*<span class="count">(\d+)<\/span>/)![1]);
    const rows = html.slice(html.indexOf('<ol class="papers">')).match(/<li class="paper">/g)!.length;
    expect(rows).toBe(10);
    expect(count).toBe(rows);
    expect(html).toContain("Los 20 estudios que responden a la pregunta");
    expect(html).toMatch(/<h2 id="rev">Revisiones sistemáticas y meta-análisis&nbsp;<span class="count">6<\/span><\/h2>/);
    expect(html).toContain("Se muestran 6 de 8.");
    expect(html.slice(html.indexOf('<ul class="reviews">')).match(/<li>/g)!.length).toBe(6);
    expect(html).toContain('<blockquote lang="en">“Milk did not change fracture risk.”</blockquote>');
    expect(html).not.toContain(long.slice(0, 400));
    expect(html).not.toContain("style=\"background");
  });
});
