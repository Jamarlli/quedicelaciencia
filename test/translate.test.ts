import { describe, expect, it, vi } from "vitest";

import { TranslationError, translateEsEn, translateWithWorkersAI } from "../src/worker/translate";
import { TRANSLATOR, json, mockFetch } from "./helpers";

const ok = (text: string) => json({ responseStatus: 200, responseData: { translatedText: text } });

it("translates and sends the language pair", async () => {
  const m = mockFetch({ [TRANSLATOR]: ok("Is milk good for bones?") });
  expect(await translateEsEn(m.fn, TRANSLATOR, "¿La leche es buena para los huesos?")).toBe("Is milk good for bones?");
  expect(m.calls[0]!.url.searchParams.get("langpair")).toBe("es|en");
  expect(m.calls[0]!.url.searchParams.has("de")).toBe(false);
});

it("fixes false friends before translating and sends the email when configured", async () => {
  const m = mockFetch({ [TRANSLATOR]: ok("Does dark chocolate lower blood pressure?") });
  await translateEsEn(m.fn, TRANSLATOR, "¿El chocolate negro baja la tensión?", "yo@example.com");
  expect(m.calls[0]!.url.searchParams.get("q")).toBe("¿El chocolate negro baja la presión arterial?");
  expect(m.calls[0]!.url.searchParams.get("de")).toBe("yo@example.com");
});

it("reports quota errors", async () => {
  const m = mockFetch({
    [TRANSLATOR]: json({ responseStatus: 429, responseDetails: "QUOTA EXCEEDED", responseData: {} }),
  });
  await expect(translateEsEn(m.fn, TRANSLATOR, "hola")).rejects.toThrow(/QUOTA/);
});

it("reports network errors", async () => {
  const m = mockFetch({ [TRANSLATOR]: new TypeError("down") });
  await expect(translateEsEn(m.fn, TRANSLATOR, "hola")).rejects.toBeInstanceOf(TranslationError);
});

describe("translateWithWorkersAI", () => {
  it("uses the m2m100 model with language codes", async () => {
    const run = vi.fn(async () => ({ translated_text: " Is milk good for bones? " }));
    expect(await translateWithWorkersAI({ run } as never, "¿La leche es buena para los huesos?")).toBe("Is milk good for bones?");
    expect(run).toHaveBeenCalledWith("@cf/meta/m2m100-1.2b", {
      text: "¿La leche es buena para los huesos?",
      source_lang: "es",
      target_lang: "en",
    });
  });

  it("reports errors and empty answers", async () => {
    await expect(translateWithWorkersAI({ run: async () => Promise.reject(new Error("quota")) } as never, "hola")).rejects.toThrow(TranslationError);
    await expect(translateWithWorkersAI({ run: async () => ({}) } as never, "hola")).rejects.toThrow(/vacía/);
  });
});
