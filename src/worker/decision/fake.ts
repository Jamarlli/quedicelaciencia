/**
 * Backend falso y determinista: permite usar y probar la app sin API key ni red.
 *
 * Las respuestas se derivan de un hash del estado, así que son estables pero
 * no significan nada.
 */

import type { Answer, DecisionModel, Question } from "./base";

async function unit(...parts: string[]): Promise<number> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts.join("|"))));
  const view = new DataView(digest.buffer);
  return (view.getUint32(0) * 2 ** 32 + view.getUint32(4)) / 2 ** 64;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** JSON con claves ordenadas, para que el hash no dependa del orden de inserción. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function distribution(state: string, key: string, options: string[]) {
  const weights = await Promise.all(options.map(async (o) => (await unit(state, key, o)) ** 3));
  const total = weights.reduce((a, b) => a + b, 0);
  const probs = Object.fromEntries(options.map((o, i) => [o, round3(weights[i]! / total)]));
  return { probs, confidence: round3(await unit(state, key, "confidence")) };
}

export class FakeBackend implements DecisionModel {
  readonly name = "fake";

  async decide(state: string | Record<string, unknown>, questions: Record<string, Question>): Promise<Record<string, Answer>> {
    const s = typeof state === "string" ? state : stableStringify(state);
    const out: Record<string, Answer> = {};
    for (const [key, q] of Object.entries(questions)) out[key] = await this.answer(s, key, q);
    return out;
  }

  private async answer(state: string, key: string, q: Question): Promise<Answer> {
    switch (q.type) {
      case "noul":
        return { type: "noul", p_yes: round3(await unit(state, key)) };
      case "choice": {
        const { probs, confidence } = await distribution(state, key, Object.keys(q.criteria));
        const choice = Object.entries(probs).reduce((best, cur) => (cur[1] > best[1] ? cur : best))[0];
        return { type: "choice", choice, probabilities: probs, confidence };
      }
      case "score": {
        const { probs, confidence } = await distribution(state, key, q.criteria.map((_, i) => String(i)));
        const values = Object.values(probs);
        return { type: "score", score: values.reduce((a, p, i) => a + i * p, 0), probabilities: values, confidence };
      }
    }
  }
}
