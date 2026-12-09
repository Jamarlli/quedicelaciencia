import { describe, expect, it } from "vitest";

import { looksSpanish, normalizeSpanish, toAscii, translationKeepsTerms } from "../src/core/language";

describe("looksSpanish", () => {
  it.each([
    "¿La leche es buena para los huesos?",
    "el cafe es malo para el corazon",
    "Consumir leche mejora la salud ósea",
    "la vitamina c previene los resfriados",
  ])("detects Spanish: %s", (text) => {
    expect(looksSpanish(text)).toBe(true);
  });

  it.each(["Is milk good for bones?", "Does coffee cause heart disease?", "milk AND bone", ""])(
    "English is not Spanish: %j",
    (text) => {
      expect(looksSpanish(text)).toBe(false);
    },
  );
});

describe("normalizeSpanish fixes false friends", () => {
  it.each([
    ["¿El chocolate baja la tensión?", "¿El chocolate baja la presión arterial?"],
    ["¿El pan engorda?", "¿El pan hace ganar peso?"],
    ["¿Los frutos secos engordan?", "¿Los frutos secos hacen ganar peso?"],
    ["¿Ayuda a adelgazar?", "¿Ayuda a perder peso?"],
    ["Su pretensión es alta", "Su pretensión es alta"],
  ])("%s", (text, expected) => {
    expect(normalizeSpanish(text)).toBe(expected);
  });
});

it("toAscii drops leftover accents", () => {
  expect(toAscii("Is café bad for the heart?")).toBe("Is cafe bad for the heart?");
});

describe("translationKeepsTerms", () => {
  it("rejects a translation that loses a key concept (MyMemory memory matches)", () => {
    expect(translationKeepsTerms("¿El chocolate negro baja la tensión?", "Does Dark Chocolate Reduce Tension?")).toBe(false);
    expect(translationKeepsTerms("¿El chocolate negro baja la tensión?", "Does dark chocolate lower blood pressure?")).toBe(true);
    expect(translationKeepsTerms("¿Dormir poco engorda?", "Does little sleep make you gain weight?")).toBe(true);
    expect(translationKeepsTerms("¿El café es malo?", "Is coffee bad?")).toBe(true);
  });
});
