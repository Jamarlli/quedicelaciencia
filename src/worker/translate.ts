/**
 * Traducción de la pregunta en el Worker, cuando el navegador no ha podido traducirla
 * con MyMemory (ver src/core/translate.ts). Sin LLMs:
 * 1. Workers AI `m2m100` (modelo de traducción de Cloudflare; 10.000 neurons/día gratis).
 * 2. MyMemory como último recurso (desde Cloudflare suele dar 429 por las IPs compartidas).
 */

import { normalizeSpanish, toAscii } from "../core/language";
import { TranslationError } from "../core/translate";
import type { Env } from "./config";

export { TranslationError, translateEsEn } from "../core/translate";

export async function translateWithWorkersAI(ai: NonNullable<Env["AI"]>, text: string): Promise<string> {
  let out: unknown;
  try {
    out = await ai.run("@cf/meta/m2m100-1.2b", { text: normalizeSpanish(text), source_lang: "es", target_lang: "en" });
  } catch (e) {
    throw new TranslationError(`No se pudo traducir la pregunta: ${e}`);
  }
  const translated = (out as { translated_text?: string } | null)?.translated_text?.trim();
  if (!translated) throw new TranslationError("No se pudo traducir la pregunta: respuesta vacía");
  return toAscii(translated);
}
