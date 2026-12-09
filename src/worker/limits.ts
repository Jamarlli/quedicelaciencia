/**
 * Límites por IP y captcha invisible (#14), para frenar bots y abusos sin molestar a personas.
 *
 * - La IP nunca se guarda: se usa SHA-256(sal secreta + día + IP), así que el hash cambia cada día
 *   y no permite seguir a nadie.
 * - Se cuentan las búsquedas nuevas (las de la caché no) y los papers que se pagan a Jev por hora;
 *   este segundo límite también frena a quien llame a /api/classify directamente.
 * - Turnstile (Cloudflare, gratis) se verifica solo al empezar una búsqueda nueva.
 */

import { type Lang, num, t } from "../core/i18n";
import type { FetchFn, Settings } from "./config";

export type LimitKind = "search" | "papers" | "feedback";
// Reportes de clasificación por IP y hora (#19)
export const FEEDBACK_PER_HOUR = 30;

const hourWindow = (now: number) => new Date(now).toISOString().slice(0, 13);

export async function clientKey(ip: string | undefined, salt: string, now = Date.now()): Promise<string> {
  const data = new TextEncoder().encode(`${salt}|${new Date(now).toISOString().slice(0, 10)}|${ip ?? "local"}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Suma `amount` al contador de la hora y dice si se ha pasado del límite (null si no).
 * Una sola consulta (upsert con RETURNING). De vez en cuando, borra las horas antiguas.
 */
export async function hit(
  db: D1Database,
  key: string,
  kind: LimitKind,
  amount: number,
  limit: number,
  now = Date.now(),
): Promise<number | null> {
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (window, key, kind, count) VALUES (?, ?, ?, ?)
       ON CONFLICT (window, key, kind) DO UPDATE SET count = count + excluded.count
       RETURNING count`,
    )
    .bind(hourWindow(now), key, kind, amount)
    .first<{ count: number }>();
  if (Math.random() < 0.01) {
    await db.prepare("DELETE FROM rate_limits WHERE window < ?").bind(hourWindow(now - 2 * 86_400_000)).run();
  }
  const count = row?.count ?? amount;
  return count > limit ? count : null;
}

export function limitMessage(kind: LimitKind, s: Settings, lang: Lang = "es"): string {
  if (kind === "feedback") return t(lang, "api.limit_feedback", { max: FEEDBACK_PER_HOUR });
  return kind === "search"
    ? t(lang, "api.limit_search", { max: s.limitSearchesPerHour })
    : t(lang, "api.limit_papers", { max: num(lang, s.limitPapersPerHour) });
}

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Verifica el token de Turnstile con Cloudflare. Sin secreto configurado, no se exige. */
export async function verifyTurnstile(fetchFn: FetchFn, secret: string, token: unknown, ip?: string): Promise<boolean> {
  if (!secret) return true;
  if (typeof token !== "string" || !token || token.length > 2048) return false;
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  try {
    const resp = await fetchFn(SITEVERIFY, { method: "POST", body: form, signal: AbortSignal.timeout(8_000) });
    const data = (await resp.json()) as { success?: boolean };
    return data.success === true;
  } catch (e) {
    console.warn(`Turnstile no respondió: ${e}`);
    return false;
  }
}
