import { readFileSync } from "node:fs";

import { vi } from "vitest";

import { ApiError } from "../src/core/models";
import type { Api } from "../src/core/pipeline";
import { createApp } from "../src/worker/app";
import { type Env, timing } from "../src/worker/config";

export const fixture = <T = unknown>(name: string): T =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf-8")) as T;

export interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
}
type Reply = Response | Error | ((call: Call) => Response | Promise<Response>);

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * `fetch` simulado. `routes` asocia un prefijo de URL a una respuesta, una lista de
 * respuestas (una por llamada, la última se repite) o una función.
 */
export function mockFetch(routes: Record<string, Reply | Reply[]>) {
  const calls: Call[] = [];
  const counters = new Map<string, number>();
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const call: Call = { url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body };
    calls.push(call);
    const prefix = Object.keys(routes).find((p) => url.href.startsWith(p));
    if (!prefix) throw new Error(`fetch no esperado: ${url.href}`);
    const route = routes[prefix]!;
    let reply: Reply;
    if (Array.isArray(route)) {
      const n = counters.get(prefix) ?? 0;
      counters.set(prefix, n + 1);
      reply = route[Math.min(n, route.length - 1)]!;
    } else {
      reply = route;
    }
    if (reply instanceof Error) throw reply;
    const resp = typeof reply === "function" ? await reply(call) : reply;
    return resp.clone();
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

/** Evita esperar en los reintentos. */
export function noSleep() {
  return vi.spyOn(timing, "sleep").mockResolvedValue(undefined);
}

export const EPMC = "https://epmc.test/search";
export const TRANSLATOR = "https://tr.test/get";
export const JEV = "https://jev.test/v1/systemone";
export const OA = "https://oa.test/works";

export const testEnv = (extra: Env = {}): Env => ({
  PAPERJEV_BACKEND: "fake",
  EUROPEPMC_URL: EPMC,
  TRANSLATOR_URL: TRANSLATOR,
  TYPESAFE_URL: JEV,
  OPENALEX_URL: OA,
  // La ampliación con sinónimos consulta MeSH/Wikidata: se activa solo en sus tests
  EXPAND_QUERY: "false",
  ...extra,
});

/** Api que llama a las rutas del Worker en proceso (sin red). */
export function localApi(fetchFn: typeof fetch, env: Env = testEnv()): Api {
  const app = createApp({ fetchFn });
  const call = async <T>(path: string, body: unknown): Promise<T> => {
    const resp = await app.request(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-access-key": env.ACCESS_KEY ?? "" },
        body: JSON.stringify(body),
      },
      env,
    );
    const data = (await resp.json()) as { detail?: string };
    if (!resp.ok) throw new ApiError(String(data.detail), resp.status);
    return data as T;
  };
  return {
    plan: (req) => call("/api/plan", req),
    search: (req) => call("/api/search", req),
    classify: (req) => call("/api/classify", req),
    references: (req) => call("/api/references", req),
    expand: (req) => call("/api/expand", req),
  };
}
