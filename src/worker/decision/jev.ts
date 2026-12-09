/**
 * Backend de Jev (TypeSafe System One API).
 *
 * https://docs.typesafe.ai/api.md — POST /v1/systemone con {state, model, questions}.
 */

import { type FetchFn, timing } from "../config";
import { type Answer, DecisionError, type DecisionModel, type Question } from "./base";

// 529 = "system_overloaded", que Jev devuelve en picos de tráfico
const RETRY_STATUS = new Set([429, 500, 502, 503, 504, 529]);

export interface JevOptions {
  apiKey: string;
  url?: string;
  model?: string;
  maxRetries?: number;
  // Peticiones máximas en esta invocación del Worker (el plan gratuito permite 50 externas)
  requestBudget?: number;
  fetchFn?: FetchFn;
  // Tokens de entrada de cada respuesta (control de gasto, #13)
  onUsage?: (inputTokens: number) => void;
}

export class JevBackend implements DecisionModel {
  readonly name = "jev";
  private readonly url: string;
  private readonly model: string;
  private readonly maxRetries: number;
  private readonly fetchFn: FetchFn;
  private readonly headers: Record<string, string>;
  private budget: number;
  private readonly onUsage?: (inputTokens: number) => void;

  constructor(o: JevOptions) {
    if (!o.apiKey) throw new DecisionError("Falta TYPESAFE_API_KEY para usar el backend de Jev");
    this.url = o.url ?? "https://api.typesafe.ai/v1/systemone";
    this.model = o.model ?? "jev-latest";
    this.maxRetries = o.maxRetries ?? 3;
    this.budget = o.requestBudget ?? Infinity;
    this.fetchFn = o.fetchFn ?? fetch;
    this.onUsage = o.onUsage;
    this.headers = { Authorization: `Bearer ${o.apiKey}`, "Content-Type": "application/json" };
  }

  async decide(state: string | Record<string, unknown>, questions: Record<string, Question>): Promise<Record<string, Answer>> {
    const data = await this.post({ state, model: this.model, questions });
    const answers = (data.answers ?? {}) as Record<string, Record<string, unknown>>;
    const out: Record<string, Answer> = {};
    for (const [key, q] of Object.entries(questions)) {
      const raw = answers[key];
      if (!raw) throw new DecisionError(`Respuesta de Jev inesperada: falta '${key}'`);
      out[key] = parseAnswer(q, raw);
    }
    return out;
  }

  private async post(payload: unknown): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const last = attempt === this.maxRetries;
      if (this.budget-- <= 0) throw new DecisionError("Límite de peticiones a Jev en esta invocación");
      let resp: Response | null = null;
      try {
        resp = await this.fetchFn(this.url, { method: "POST", headers: this.headers, body: JSON.stringify(payload) });
      } catch (e) {
        if (last) throw new DecisionError(`Error de red con Jev: ${e}`);
      }
      if (resp) {
        if (resp.ok) {
          const data = (await resp.json()) as Record<string, unknown>;
          this.onUsage?.(Number((data.usage as { input_tokens?: unknown } | undefined)?.input_tokens) || 0);
          return data;
        }
        if (!RETRY_STATUS.has(resp.status) || last) {
          throw new DecisionError(`Jev devolvió ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
        }
      }
      await timing.sleep(500 * 2 ** attempt);
    }
    throw new Error("unreachable");
  }
}

function num(x: unknown, what: string): number {
  const n = Number(x);
  if (x === undefined || x === null || Number.isNaN(n)) throw new DecisionError(`Respuesta de Jev inesperada: ${what}`);
  return n;
}

function parseAnswer(q: Question, raw: Record<string, unknown>): Answer {
  switch (q.type) {
    case "noul":
      return { type: "noul", p_yes: num(raw.noul, "noul") };
    case "choice":
      if (typeof raw.choice !== "string") throw new DecisionError("Respuesta de Jev inesperada: choice");
      return {
        type: "choice",
        choice: raw.choice,
        probabilities: (raw.probabilities ?? {}) as Record<string, number>,
        confidence: num(raw.confidence, "confidence"),
      };
    case "score":
      return {
        type: "score",
        score: num(raw.score, "score"),
        probabilities: (raw.probabilities ?? []) as number[],
        confidence: num(raw.confidence, "confidence"),
      };
  }
}
