import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DICTIONARIES, type I18nKey, t, toLang } from "../src/core/i18n";
import { ANSWER_LABELS, DESIGN_LABELS } from "../src/core/models";
import { SearchSession } from "../src/core/pipeline";
import { createApp } from "../src/worker/app";
import { limitMessage } from "../src/worker/limits";
import { getSettings } from "../src/worker/config";
import { EPMC, json, localApi, mockFetch, testEnv } from "./helpers";

const params = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("translations (#16)", () => {
  it("both languages have the same keys, none empty, with the same {parameters}", () => {
    const es = DICTIONARIES.es;
    const en = DICTIONARIES.en;
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    for (const key of Object.keys(es) as I18nKey[]) {
      expect(es[key].trim(), key).not.toBe("");
      expect(en[key].trim(), key).not.toBe("");
      expect(params(en[key]), key).toEqual(params(es[key]));
    }
  });

  it("every answer and design has its label, and the page uses only existing keys", () => {
    for (const k of Object.keys(ANSWER_LABELS)) expect(DICTIONARIES.en).toHaveProperty(`answer.${k}`);
    for (const k of Object.keys(DESIGN_LABELS)) expect(DICTIONARIES.en).toHaveProperty(`design.${k}`);
    const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf-8");
    const keys = [...html.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(10);
    for (const k of keys) expect(DICTIONARIES.es, k).toHaveProperty(k);
  });

  it("every example is a saved question, so clicking it never starts a paid search", () => {
    const saved = JSON.parse(readFileSync(new URL("../scripts/ejemplos.json", import.meta.url), "utf-8")) as Record<"es" | "en", string[]>;
    const examples = Object.keys(DICTIONARIES.es).filter((k) => /^ex\.\d+$/.test(k)) as I18nKey[];
    expect(examples).toHaveLength(4);
    for (const lang of ["es", "en"] as const) for (const k of examples) expect(saved[lang], `${lang} ${k}`).toContain(DICTIONARIES[lang][k]);
  });

  it("interpolates parameters and picks the language from a tag", () => {
    expect(t("en", "progress.classifying", { classified: 3, found: 10 })).toBe("Classifying 3 of 10 papers…");
    expect(toLang("es-ES,es;q=0.9")).toBe("es");
    expect(toLang("en-GB")).toBe("en");
    expect(toLang("fr")).toBe("en");
    expect(toLang(undefined)).toBe("es");
  });
});

describe("the API answers in the page's language", () => {
  it("notices of /api/plan and errors follow x-lang", async () => {
    const app = createApp({ fetchFn: mockFetch({ [EPMC]: json({ hitCount: 0, resultList: { result: [] } }) }).fn });
    const plan = async (question: string, lang: string) =>
      app.request("/api/plan", { method: "POST", headers: { "Content-Type": "application/json", "x-lang": lang }, body: JSON.stringify({ question }) }, testEnv());
    const en = (await (await plan("Is milk good for bones?", "en")).json()) as { notices: string[] };
    expect(en.notices.at(-1)).toMatch(/^Query generated from the question: /);
    const es = (await (await plan("Is milk good for bones?", "es")).json()) as { notices: string[] };
    expect(es.notices.at(-1)).toMatch(/^Consulta generada a partir de la pregunta: /);
    const err = await plan("why is the the", "en");
    expect(err.status).toBe(422);
    expect(((await err.json()) as { detail: string }).detail).toMatch(/^No search terms were found/);
    expect(limitMessage("papers", getSettings(testEnv()), "en")).toMatch(/maximum 3,000/);
  });

  it("the session writes its own notices in its language", async () => {
    const m = mockFetch({ [EPMC]: json({ hitCount: 0, resultList: { result: [] } }) });
    const r = await new SearchSession(localApi(m.fn, testEnv()), { question: "Is milk good for bones?", limit: 5, backend: "fake", sources: ["europepmc"], lang: "en" }).quick();
    expect(r.notices.at(-1)).toMatch(/^No papers with an abstract were found/);
  });
});
