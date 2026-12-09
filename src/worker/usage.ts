/**
 * Control de gasto de Jev (#13). Jev cobra 0,042 $ por millón de tokens de entrada; la salida es
 * gratis. Cada invocación del Worker suma sus tokens en `usage` (una sola escritura) y, antes de
 * gastar, se comprueba el tope mensual y el diario. Con el tope alcanzado, la web sigue
 * funcionando con lo guardado (caché, #12).
 */

import type { I18nKey } from "../core/i18n";
import type { Settings } from "./config";

export const PROVIDER = "jev";

/** Gasto de una invocación: tokens de Jev y coste de otros proveedores (OpenAlex). */
export class UsageMeter {
  requests = 0;
  inputTokens = 0;
  // Proveedor → llamadas y coste en dólares
  readonly others = new Map<string, { requests: number; usd: number }>();
  // Proveedores cuyo presupuesto del día se ha agotado (se marca con el tope)
  readonly exhausted = new Map<string, number>();

  add(inputTokens: number): void {
    this.requests++;
    this.inputTokens += inputTokens;
  }

  addCost(provider: string, usd: number): void {
    const e = this.others.get(provider) ?? { requests: 0, usd: 0 };
    e.requests++;
    e.usd += usd;
    this.others.set(provider, e);
  }

  markExhausted(provider: string, limitUsd: number): void {
    this.exhausted.set(provider, limitUsd);
  }

  get empty(): boolean {
    return !this.requests && !this.others.size && !this.exhausted.size;
  }
}

export interface Spend {
  today_usd: number;
  month_usd: number;
  daily_limit_usd: number;
  monthly_limit_usd: number;
}

const day = (now: number) => new Date(now).toISOString().slice(0, 10);
const monthStart = (now: number) => `${day(now).slice(0, 7)}-01`;

export function costUsd(s: Settings, inputTokens: number): number {
  return (inputTokens / 1e6) * s.jevUsdPerMillionInput;
}

export function limits(s: Settings): { daily: number; monthly: number } {
  const monthly = s.budgetMonthlyEur * s.usdPerEur;
  // Diario: la parte proporcional ×3, para absorber picos sin agotar el mes en pocos días
  return { monthly, daily: (monthly / 30) * 3 };
}

const UPSERT = `INSERT INTO usage (day, provider, requests, input_tokens, cost_usd) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (day, provider) DO UPDATE SET
    requests = requests + excluded.requests,
    input_tokens = input_tokens + excluded.input_tokens,
    cost_usd = cost_usd + excluded.cost_usd`;

export async function recordUsage(db: D1Database, s: Settings, meter: UsageMeter, now = Date.now()): Promise<void> {
  if (meter.empty) return;
  const today = day(now);
  const statements: D1PreparedStatement[] = [];
  if (meter.requests) statements.push(db.prepare(UPSERT).bind(today, PROVIDER, meter.requests, meter.inputTokens, costUsd(s, meter.inputTokens)));
  for (const [provider, e] of meter.others) statements.push(db.prepare(UPSERT).bind(today, provider, e.requests, 0, e.usd));
  // Agotado según el proveedor: el gasto del día queda al menos en el tope
  for (const [provider, limit] of meter.exhausted) {
    statements.push(
      db
        .prepare(
          `INSERT INTO usage (day, provider, requests, input_tokens, cost_usd) VALUES (?, ?, 0, 0, ?)
           ON CONFLICT (day, provider) DO UPDATE SET cost_usd = MAX(cost_usd, excluded.cost_usd)`,
        )
        .bind(today, provider, limit),
    );
  }
  await db.batch(statements);
}

/** Gasto de hoy de un proveedor (p. ej. OpenAlex con la clave). */
export async function spentToday(db: D1Database, provider: string, now = Date.now()): Promise<number> {
  const row = await db
    .prepare("SELECT cost_usd FROM usage WHERE day = ? AND provider = ?")
    .bind(day(now), provider)
    .first<{ cost_usd: number }>();
  return row?.cost_usd ?? 0;
}

export async function spend(db: D1Database, s: Settings, now = Date.now()): Promise<Spend> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN day = ? THEN cost_usd END), 0) AS today, COALESCE(SUM(cost_usd), 0) AS month
         FROM usage WHERE provider = ? AND day >= ?`,
    )
    .bind(day(now), PROVIDER, monthStart(now))
    .first<{ today: number; month: number }>();
  const { daily, monthly } = limits(s);
  return { today_usd: row?.today ?? 0, month_usd: row?.month ?? 0, daily_limit_usd: daily, monthly_limit_usd: monthly };
}

// La exhaustiva necesita margen: se reserva esta parte del tope diario para búsquedas rápidas
export const EXHAUSTIVE_RESERVE = 0.1;

/** null si se puede gastar; si no, la clave del mensaje para el usuario (i18n). */
export function overBudget(sp: Spend, phase: "quick" | "exhaustive" = "quick"): I18nKey | null {
  if (sp.month_usd >= sp.monthly_limit_usd) return "api.budget_month";
  if (sp.today_usd >= sp.daily_limit_usd) return "api.budget_day";
  if (phase === "exhaustive" && sp.today_usd >= sp.daily_limit_usd * (1 - EXHAUSTIVE_RESERVE)) return "api.budget_exhaustive";
  return null;
}
