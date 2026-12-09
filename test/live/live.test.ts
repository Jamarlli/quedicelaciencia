/**
 * Tests contra las APIs reales (Europe PMC, MyMemory y, si hay clave, Jev).
 * No se ejecutan con `npm test`. Lánzalos con: npm run test:live
 */

import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { analyze } from "../../src/core/pipeline";
import type { Env } from "../../src/worker/config";
import { localApi } from "../helpers";

/** Lee .env (formato CLAVE=valor) sin dependencias. */
function dotenv(): Env {
  const path = new URL("../../.env", import.meta.url);
  if (!existsSync(path)) return {};
  const entries = readFileSync(path, "utf-8")
    .split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.trimStart().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]);
  return Object.fromEntries(entries) as Env;
}

const QUESTIONS = [
  "¿La leche es buena para los huesos?",
  "¿El café es malo para el corazón?",
  "¿La vitamina C previene los resfriados?",
  "¿El ayuno intermitente ayuda a perder peso?",
  "Does sugar cause hyperactivity in children?",
  "Do vaccines cause autism?",
];

describe("real APIs", () => {
  it.each(QUESTIONS)("finds papers: %s", async (question) => {
    const api = localApi(fetch, { ...dotenv(), PAPERJEV_BACKEND: "fake", ACCESS_KEY: "" });
    const result = await analyze(api, { question, limit: 20, backend: "fake" });
    expect(result.total_found, result.notices.join(" | ")).toBeGreaterThan(0);
    expect(result.results.length, result.notices.join(" | ")).toBeGreaterThanOrEqual(10);
  });

  const env = dotenv();
  it.skipIf(env.PAPERJEV_BACKEND !== "jev" || !env.TYPESAFE_API_KEY)("Jev classifies a Spanish question", async () => {
    const api = localApi(fetch, { ...env, ACCESS_KEY: "" });
    const result = await analyze(api, { question: "¿La leche es buena para los huesos?", limit: 20, backend: "jev" });
    expect(result.results.filter((r) => r.error).map((r) => r.error)).toEqual([]);
    const relevant = result.results.filter((r) => r.classification?.answer !== "not_addressed");
    expect(relevant.length, JSON.stringify(result.summary)).toBeGreaterThanOrEqual(5);
    expect(result.verdict).not.toBeNull();
  });
});
