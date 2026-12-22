/**
 * API del Worker. Cada endpoint hace un trabajo pequeño y sin estado; la
 * orquestación de la búsqueda la hace el navegador (src/core/pipeline.ts).
 */

import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import { assess } from "../core/evidence";
import { looksSpanish } from "../core/language";
import { type AppConfig, type Classification, DEFAULT_SOURCES, type Paper, type Plan, SOURCES, type SortOrder, type SourceName, normalizeDoi } from "../core/models";
import { QueryError, extractTerms, groupClause, queriesFromGroups } from "../core/query";
import { assignTopics, buildGroups, detectField, filterRelatedTopics } from "./expand";
import { classifyPaper, modelKey } from "./classify";
import { type Env, type FetchFn, type Settings, getSettings } from "./config";
import { deleteSlug, gallerySlugs, indexedSlugs, listSlugs, saveVerdict, setSlugFlags, FEEDBACK_ANSWERS, type FeedbackAnswer, listFeedback, saveFeedback, searchForPage, cachedClassifications, createSearch, findRecentSearch, getSearchRaw, normalizeQuestion, paperKey, saveClassified } from "./db";
import { DecisionError, type DecisionModel } from "./decision/base";
import { FakeBackend } from "./decision/fake";
import { JevBackend } from "./decision/jev";
import { SearchError, searchPage as europepmcPage } from "./europepmc";
import { ANONYMOUS_NOTICE, type OpenAlexHooks, lookupDois, searchPage as openalexPage } from "./openalex";
import { RETRACTED_TYPE } from "../core/reliability";
import { referencesPage, resolveDois } from "./references";
import { searchPage as semanticScholarPage } from "./semanticscholar";
import { searchPage as arxivPage } from "./arxiv";
import { SLUG_RE, slugify } from "../core/slug";
import { robotsTxt, sitemapXml } from "./indexing";
import { INFO_PATHS, renderInfoPage } from "./info";
import { analyticsBeacon } from "./layout";
import { renderMissingPage, renderQuestionPage } from "./page";
import { edgeCached } from "./edgecache";
import { meshLookup, withNcbiKey } from "./thesaurus";
import { type I18nKey, type Lang, t, toLang } from "../core/i18n";
import { FEEDBACK_PER_HOUR, type LimitKind, clientKey, hit, limitMessage, verifyTurnstile } from "./limits";
import { PROVIDER as USAGE_PROVIDER, UsageMeter, overBudget, recordUsage, spend, spentToday } from "./usage";
import { TranslationError, translateEsEn, translateWithWorkersAI } from "./translate";

// Margen para reintentos dentro de las 50 peticiones externas por invocación del plan gratuito
const JEV_REQUEST_BUDGET = 45;
// Temas del PRF cuyos sinónimos MeSH se buscan
const MESH_TOPICS = 5;
// Ids de búsqueda: 12 caracteres base64url (ver db.newSearchId)
const SEARCH_ID = /^[A-Za-z0-9_-]{12}$/;
// Las páginas de las preguntas (#17) se sirven desde la caché del borde durante 10 minutos
const PAGE_TTL_SECONDS = 600;
// Una búsqueda guardada se reutiliza si tiene al menos estos papers clasificados
const CACHE_MIN_PAPERS = 10;
const MAX_ABSTRACT_CHARS = 20_000;

class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
  ) {
    super(message);
  }
}

// Idioma de los mensajes: el de la web (x-lang) o, si no, el del navegador
const langOf = (c: { req: { header: (n: string) => string | undefined } }): Lang =>
  toLang(c.req.header("x-lang") ?? c.req.header("accept-language"));

// Tokens de Jev de cada petición (se guardan al terminar, ver el middleware de uso)
const meters = new WeakMap<Request, UsageMeter>();

function makeBackend(s: Settings, fetchFn: FetchFn, meter?: UsageMeter): DecisionModel {
  if (s.backend === "jev") {
    return new JevBackend({
      apiKey: s.typesafeApiKey,
      url: s.typesafeUrl,
      model: s.jevModel,
      requestBudget: JEV_REQUEST_BUDGET,
      fetchFn,
      onUsage: (tokens) => meter?.add(tokens),
    });
  }
  return new FakeBackend();
}

/** Fuentes activas: Semantic Scholar solo con clave. */
function activeSources(s: Settings): SourceName[] {
  // arXiv siempre disponible (el navegador lo usa según la disciplina de la pregunta)
  return [...DEFAULT_SOURCES, ...(s.semanticScholarApiKey ? (["semanticscholar"] as const) : []), "arxiv"];
}

function backendError(s: Settings): string | null {
  return s.backend === "jev" && !s.typesafeApiKey ? "Falta TYPESAFE_API_KEY para usar el backend de Jev" : null;
}

// ---- validación mínima de entrada (equivalente a los modelos Pydantic de la versión Python)

type Body = Record<string, unknown>;

function str(body: Body, key: string, { min = 0, max = 1000, required = true } = {}): string {
  const v = body[key];
  if (v === undefined || v === null) {
    if (required) throw new HttpError(422, `Falta el campo «${key}»`);
    return "";
  }
  if (typeof v !== "string") throw new HttpError(422, `«${key}» debe ser texto`);
  const t = v.trim();
  if (t.length < min || t.length > max) throw new HttpError(422, `«${key}» debe tener entre ${min} y ${max} caracteres`);
  return t;
}

function int(body: Body, key: string, def: number, min: number, max: number): number {
  const v = body[key];
  if (v === undefined || v === null) return def;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    throw new HttpError(422, `«${key}» debe ser un entero entre ${min} y ${max}`);
  }
  return v;
}

function paper(v: unknown): Paper {
  const p = v as Partial<Paper> | null;
  if (!p || typeof p.source_id !== "string" || typeof p.title !== "string" || typeof p.abstract !== "string") {
    throw new HttpError(422, "Cada paper necesita source_id, title y abstract");
  }
  return {
    ...p,
    source_id: p.source_id,
    title: p.title.slice(0, 1000),
    abstract: p.abstract.slice(0, MAX_ABSTRACT_CHARS),
    abstract_display: typeof p.abstract_display === "string" ? p.abstract_display.slice(0, MAX_ABSTRACT_CHARS) : undefined,
    publication_types: Array.isArray(p.publication_types) ? p.publication_types.map(String) : [],
  };
}

async function readBody(c: { req: { json: () => Promise<unknown> } }): Promise<Body> {
  try {
    const body = await c.req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Body;
  } catch {
    // cae al error de abajo
  }
  throw new HttpError(422, "El cuerpo debe ser un objeto JSON");
}

// ---- app

export function createApp(deps: { fetchFn?: FetchFn } = {}) {
  const fetchFn: FetchFn = deps.fetchFn ?? ((input, init) => fetch(input, init));
  const app = new Hono<{ Bindings: Env }>();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ detail: err.message }, err.status);
    console.error(err);
    return c.json({ detail: "Error interno" }, 500);
  });

  // Dominio público (#28): las páginas pedidas a *.workers.dev se redirigen a él. La API sigue
  // respondiendo en ambos (comprobación del despliegue); la portada estática la redirige el cliente
  app.use("*", async (c, next) => {
    const url = new URL(c.req.url);
    const canonical = getSettings(c.env ?? {}).canonicalHost;
    if (canonical && url.hostname.endsWith(".workers.dev") && !url.pathname.startsWith("/api/")) {
      return c.redirect(`https://${canonical}${url.pathname}${url.search}`, 301);
    }
    await next();
  });

  // Cloudflare Web Analytics (#24): las páginas que renderiza el Worker llevan el contador (sin
  // cookies); la portada estática lo carga desde el cliente
  app.use("*", async (c, next) => {
    await next();
    const token = getSettings(c.env ?? {}).webAnalyticsToken;
    if (!token || !c.res.headers.get("content-type")?.startsWith("text/html")) return;
    const html = await c.res.text();
    const headers = new Headers(c.res.headers);
    headers.delete("content-length");
    const res = new Response(html.replace("</body>", `${analyticsBeacon(token)}
</body>`), { status: c.res.status, headers });
    c.res = undefined;
    c.res = res;
  });

  app.get("/api/config", (c) => {
    const s = getSettings(c.env ?? {});
    const config: AppConfig = {
      backend: s.backend,
      backend_error: backendError(s),
      default_limit: s.defaultLimit,
      max_limit: s.maxLimit,
      exhaustive_max: s.exhaustiveMax,
      batch_size: s.batchSize,
      page_size: s.pageSize,
      access_required: !!s.accessKey,
      sources: activeSources(s),
      turnstile_site_key: s.turnstileSiteKey || null,
      canonical_host: s.canonicalHost || null,
      web_analytics_token: s.webAnalyticsToken || null,
    };
    return c.json(config);
  });

  // Una clave opcional protege el gasto en Jev. /api/plan la mira él mismo: sin clave se puede ver
  // lo ya guardado (la demo pública), pero no lanzar una búsqueda nueva. Los reportes de «¿Mal
  // clasificado?» no cuestan y tienen su propio límite por IP
  // La de administración también vale: sin ella, el panel no podía aprobar preguntas (#18)
  const hasAccess = (c: { req: { header: (n: string) => string | undefined } }, s: Settings) =>
    !s.accessKey || c.req.header("x-access-key") === s.accessKey || (!!s.adminKey && c.req.header("x-admin-key") === s.adminKey);
  app.use("/api/*", async (c, next) => {
    const s = getSettings(c.env ?? {});
    if (c.req.method === "POST" && c.req.path !== "/api/plan" && c.req.path !== "/api/feedback" && !hasAccess(c, s)) {
      throw new HttpError(401, t(langOf(c), "api.access"));
    }
    await next();
  });

  // Control de gasto (#13): lo que gaste en Jev cada petición se suma a `usage` al terminar,
  // también si falla a medias
  app.use("/api/*", async (c, next) => {
    const meter = new UsageMeter();
    meters.set(c.req.raw, meter);
    try {
      await next();
    } finally {
      if (c.env?.DB && !meter.empty) {
        try {
          await recordUsage(c.env.DB, getSettings(c.env), meter);
        } catch (e) {
          console.warn(`no se pudo registrar el uso: ${e}`);
        }
      }
    }
  });

  const meterOf = (c: { req: { raw: Request } }) => meters.get(c.req.raw);

  /**
   * Cómo llamar a OpenAlex: con la clave mientras su gasto de hoy no llegue al tope; después, sin
   * ella (acceso anónimo oficial) y con aviso. El coste de cada llamada se suma a `usage`.
   */
  const openalexAccess = async (env: Env | undefined, s: Settings, meter?: UsageMeter, lang: Lang = "es") => {
    let apiKey = s.openalexApiKey;
    let notice: string | undefined;
    if (apiKey && env?.DB) {
      try {
        if ((await spentToday(env.DB, "openalex")) >= s.openalexDailyUsd) {
          apiKey = "";
          notice = t(lang, "api.openalex_anonymous");
        }
      } catch (e) {
        console.warn(`no se pudo leer el gasto de OpenAlex: ${e}`);
      }
    }
    const hooks: OpenAlexHooks = {
      onCall: (usd, anonymous) => meter?.addCost(anonymous ? "openalex-anon" : "openalex", usd),
      onKeyExhausted: () => meter?.markExhausted("openalex", s.openalexDailyUsd),
    };
    return { apiKey, notice, hooks };
  };

  // Antes de gastar en Jev: con el tope alcanzado, 429 y un mensaje claro (lo guardado sigue
  // disponible). Sin base de datos o con el backend fake no hay control
  const guardBudget = async (env: Env | undefined, s: Settings, phase: "quick" | "exhaustive" = "quick", lang: Lang = "es") => {
    if (!env?.DB || s.backend !== "jev") return;
    let problem: I18nKey | null = null;
    try {
      problem = overBudget(await spend(env.DB, s), phase);
    } catch (e) {
      console.warn(`no se pudo comprobar el gasto: ${e}`);
    }
    if (problem) throw new HttpError(429, t(lang, problem));
  };

  // Límites por IP (#14). Sin base de datos o con el backend fake (no cuesta) no se aplican
  const guardRate = async (c: { env?: Env; req: { header: (n: string) => string | undefined } }, s: Settings, kind: LimitKind, amount: number) => {
    if (!c.env?.DB || s.backend !== "jev" || amount <= 0) return;
    // Las evaluaciones del proyecto (con ADMIN_KEY) no cuentan; el tope de gasto sí les aplica
    if (s.adminKey && c.req.header("x-admin-key") === s.adminKey) return;
    let over: number | null = null;
    try {
      const limit = kind === "search" ? s.limitSearchesPerHour : kind === "feedback" ? FEEDBACK_PER_HOUR : s.limitPapersPerHour;
      over = await hit(c.env.DB, await clientKey(c.req.header("cf-connecting-ip"), s.rateSalt), kind, amount, limit);
    } catch (e) {
      console.warn(`no se pudo aplicar el límite: ${e}`);
    }
    if (over !== null) throw new HttpError(429, limitMessage(kind, s, langOf(c)));
  };

  // Panel interno de gasto, protegido por ADMIN_KEY
  app.get("/api/usage", async (c) => {
    const s = getSettings(c.env ?? {});
    if (!s.adminKey || c.req.header("x-admin-key") !== s.adminKey) throw new HttpError(404, "No encontrado");
    if (!c.env?.DB) throw new HttpError(503, "Sin base de datos");
    const { results: days } = await c.env.DB.prepare(
      "SELECT day, requests, input_tokens, cost_usd FROM usage WHERE provider = ? ORDER BY day DESC LIMIT 62",
    )
      .bind(USAGE_PROVIDER)
      .all();
    return c.json({ ...(await spend(c.env.DB, s)), days });
  });

  app.post("/api/plan", async (c) => {
    const s = getSettings(c.env ?? {});
    const lang = langOf(c);
    const body = await readBody(c);
    const question = str(body, "question", { min: 3, max: 500 });
    const query = str(body, "query", { max: 1000, required: false });
    const browserEn = str(body, "question_en", { max: 500, required: false });
    const open = hasAccess(c, s);
    if (!open && (query || body.refresh === true)) throw new HttpError(401, t(lang, "api.access"));

    const notices: string[] = [];
    let questionEn: string | null = null;
    let translator: Plan["translator"] = null;
    // Sin clave el Worker no traduce (Workers AI y MyMemory tienen cupo): solo vale la del navegador
    if (s.translate && looksSpanish(question) && (open || browserEn)) {
      const ai = c.env?.AI;
      // 1. Traducción del navegador (MyMemory con la IP del usuario), si la hay
      // 2. Workers AI; 3. MyMemory desde el Worker (desde Cloudflare suele dar 429)
      const translators = [
        ...(browserEn ? [{ name: "mymemory-browser" as const, run: async () => browserEn }] : []),
        ...(ai ? [{ name: "workers-ai" as const, run: () => translateWithWorkersAI(ai, question) }] : []),
        { name: "mymemory" as const, run: () => translateEsEn(fetchFn, s.translatorUrl, question, s.mymemoryEmail) },
      ];
      let lastError: TranslationError | null = null;
      for (const t of translators) {
        try {
          questionEn = await t.run();
          translator = t.name;
          break;
        } catch (e) {
          if (!(e instanceof TranslationError)) throw e;
          console.warn(`traductor ${t.name} falló: ${e.message}`);
          lastError = e;
        }
      }
      notices.push(
        questionEn ? t(lang, "api.translated", { question: questionEn }) : t(lang, "api.translate_failed", { error: lastError?.message ?? "" }),
      );
    }

    // Caché (#12): una búsqueda reciente de la misma pregunta se reutiliza tal cual, antes de
    // gastar en la ampliación de la consulta y en Jev. Sin clave sirve cualquiera guardada, por antigua que sea
    if (c.env?.DB && !query && body.refresh !== true) {
      try {
        const recent = await findRecentSearch(c.env.DB, normalizeQuestion(question, questionEn), {
          model: s.jevModel,
          ttlMs: open ? s.cacheTtlDays * 86_400_000 : Number.MAX_SAFE_INTEGER,
          minPapers: CACHE_MIN_PAPERS,
          sameText: { slug: slugify(question), question },
        });
        if (recent) {
          return c.json({
            ...recent.plan,
            question,
            search_id: recent.id,
            cached: { phase: recent.phase, n: recent.n, created_at: recent.created_at },
          } satisfies Plan);
        }
      } catch (e) {
        console.warn(`caché de búsquedas no disponible: ${e}`);
      }
    }

    if (!open) throw new HttpError(401, t(lang, "api.access"));
    // Disciplina (para no penalizar estudios "no en humanos" fuera de salud), en paralelo
    await guardBudget(c.env, s, "quick", lang);
    // Búsqueda nueva (no sale de la caché): captcha y límite por IP
    // Las pruebas del proyecto (con ADMIN_KEY) no pasan el captcha: son un navegador automático
    const isAdmin = !!s.adminKey && c.req.header("x-admin-key") === s.adminKey;
    if (!isAdmin && !(await verifyTurnstile(fetchFn, s.turnstileSecret, body.turnstile_token, c.req.header("cf-connecting-ip")))) {
      throw new HttpError(403, t(lang, "api.robot"));
    }
    await guardRate(c, s, "search", 1);
    const planModel = backendError(s) ? null : makeBackend(s, fetchFn, meterOf(c));
    const ncbiFetch = withNcbiKey(fetchFn, s.eutilsUrl, s.ncbiApiKey);
    const fieldPromise = detectField(planModel, questionEn ?? question);
    let queries: string[];
    let groups: string[] = [];
    if (query) {
      queries = [query];
    } else {
      const terms = extractTerms(questionEn ?? question);
      if (!terms.length) {
        throw new HttpError(422, t(lang, "api.no_terms"));
      }
      // Sinónimos de MeSH y Wikidata filtrados con Jev (si hay backend disponible)
      const conceptGroups = await buildGroups(ncbiFetch, s, planModel, questionEn ?? question, terms);
      try {
        queries = queriesFromGroups(conceptGroups);
      } catch (e) {
        if (e instanceof QueryError) throw new HttpError(422, t(lang, "api.no_terms"));
        throw e;
      }
      groups = conceptGroups.map(groupClause);
      const added = conceptGroups.filter((g) => g.synonyms.length);
      if (added.length) {
        notices.push(t(lang, "api.synonyms", { list: added.map((g) => `${g.concept.replace(/"/g, "")} → ${g.synonyms.join(", ")}`).join(" · ") }));
      }
      notices.push(t(lang, "api.query", { query: queries[0]! }));
    }
    const field = await fieldPromise;
    const plan: Plan = {
      question,
      question_en: questionEn,
      translator,
      queries,
      groups,
      field,
      // Sin disciplina detectada se asume salud (el caso más habitual y el más prudente)
      human_focus: field === null || field === "health",
      notices,
    };
    // Se guarda la búsqueda (sin base de datos, o si falla, la búsqueda sigue sin guardarse)
    if (c.env?.DB) {
      try {
        plan.search_id = await createSearch(c.env.DB, plan);
        plan.slug = slugify(plan.question);
      } catch (e) {
        console.warn(`no se pudo guardar la búsqueda: ${e}`);
      }
    }
    return c.json(plan);
  });

  app.post("/api/search", async (c) => {
    const s = getSettings(c.env ?? {});
    const body = await readBody(c);
    const query = str(body, "query", { min: 1, max: 2000 });
    const sort = (body.sort ?? "default") as SortOrder;
    if (sort !== "default" && sort !== "cited") throw new HttpError(422, "«sort» debe ser default o cited");
    const source = (body.source ?? "europepmc") as SourceName;
    if (!SOURCES.includes(source)) throw new HttpError(422, `«source» debe ser ${SOURCES.join(", ")}`);
    if (!activeSources(s).includes(source)) throw new HttpError(422, `La fuente ${source} no está activada`);
    const cursor = str(body, "cursor", { max: 500, required: false }) || undefined;
    // Las páginas de OpenAlex pesan más (abstracts como índice invertido): tope de 15 por CPU
    // (medido: 20 trabajos ordenados por citas ≈ 207 KB y 7-9 ms de CPU al parsear)
    // Semantic Scholar: páginas grandes (texto plano, poca CPU) para hacer pocas llamadas, por su
    // límite de 1 petición/s
    // arXiv: 50 entradas medidas en 10 ms de CPU (el límite); 25, la mitad
    const maxPage = { europepmc: 100, openalex: 15, semanticscholar: 50, arxiv: 25 }[source];
    const pageSize = Math.min(source === "semanticscholar" ? 50 : int(body, "page_size", s.pageSize, 1, 100), maxPage);
    const titleAbsOnly = body.title_abs_only !== false;
    try {
      const req = { query, sort, cursor, pageSize, titleAbsOnly };
      const cacheKey = `search/${source}?${new URLSearchParams({ q: query, sort, cursor: cursor ?? "", size: String(pageSize), ta: String(titleAbsOnly) })}`;
      const page = await edgeCached(cacheKey, async () => {
        if (source === "openalex") {
          const oa = await openalexAccess(c.env, s, meterOf(c), langOf(c));
          const p = await openalexPage(fetchFn, s.openalexUrl, oa.apiKey, req, undefined, oa.hooks);
          if (p.notice === ANONYMOUS_NOTICE) p.notice = t(langOf(c), "api.openalex_anonymous");
          return oa.notice && !p.notice ? { ...p, notice: oa.notice } : p;
        }
        if (source === "arxiv") return arxivPage(fetchFn, s.arxivUrl, req);
        return source === "semanticscholar"
          ? semanticScholarPage(fetchFn, s.semanticScholarUrl, s.semanticScholarApiKey, req)
          : europepmcPage(fetchFn, s.europepmcUrl, req);
      });
      return c.json(page);
    } catch (e) {
      if (e instanceof SearchError) throw new HttpError(502, e.message);
      throw e;
    }
  });

  app.post("/api/expand", async (c) => {
    const s = getSettings(c.env ?? {});
    const body = await readBody(c);
    const question = str(body, "question", { min: 3, max: 500 });
    const questionEn = str(body, "question_en", { max: 500, required: false });
    const topics = body.topics;
    if (!Array.isArray(topics) || topics.length > 24 || !topics.every((t) => typeof t === "string" && t.length <= 100)) {
      throw new HttpError(422, "«topics» debe ser una lista de hasta 24 textos");
    }
    const groups = body.groups ?? [];
    if (!Array.isArray(groups) || groups.length > 8 || !groups.every((g) => typeof g === "string" && g.length <= 1500)) {
      throw new HttpError(422, "«groups» debe ser una lista de hasta 8 cláusulas");
    }
    if (!topics.length || backendError(s)) return c.json({ accepted: [], assigned: [] });
    await guardBudget(c.env, s, "exhaustive", langOf(c));
    const model = makeBackend(s, fetchFn, meterOf(c));
    // Con los grupos de la consulta, cada tema se asigna a su concepto; sin ellos, versión anterior
    if (groups.length) {
      const assigned = await assignTopics(model, questionEn || question, topics as string[], groups as string[]);
      // Los términos de entrada MeSH de cada tema aceptado son el mismo concepto: entran sin pasar
      // por Jev ("attention deficit disorder" para ADHD). Pocos temas: NCBI limita a 3 peticiones/s
      const withSynonyms = await Promise.all(
        assigned.map(async (a, i) =>
          i < MESH_TOPICS ? { ...a, synonyms: (await meshLookup(withNcbiKey(fetchFn, s.eutilsUrl, s.ncbiApiKey), s.eutilsUrl, a.topic, { broader: false })).synonyms.map((x) => x.toLowerCase()) } : a,
        ),
      );
      return c.json({ accepted: assigned.map((a) => a.topic), assigned: withSynonyms });
    }
    const accepted = await filterRelatedTopics(model, questionEn || question, topics as string[]);
    return c.json({ accepted });
  });

  app.post("/api/references", async (c) => {
    const s = getSettings(c.env ?? {});
    const body = await readBody(c);
    const list = (key: string, re: RegExp): string[] => {
      const v = body[key];
      if (v === undefined || v === null) return [];
      if (!Array.isArray(v) || v.length > 5 || !v.every((x) => typeof x === "string" && re.test(x))) {
        throw new HttpError(422, `«${key}» debe ser una lista de hasta 5 identificadores válidos`);
      }
      return v as string[];
    };
    let ids = list("openalex_ids", /^W\d+$/);
    const dois = list("dois", /^10\.\S+\/\S+$/);
    const cursor = str(body, "cursor", { max: 500, required: false }) || undefined;
    if (!ids.length && !dois.length) throw new HttpError(422, "Indica «openalex_ids» o «dois»");
    try {
      const oa = await openalexAccess(c.env, s, meterOf(c), langOf(c));
      if (dois.length) ids = [...new Set([...ids, ...(await resolveDois(fetchFn, s.openalexUrl, oa.apiKey, dois))])];
      const refKey = `references?${new URLSearchParams({ ids: ids.join(","), cursor: cursor ?? "" })}`;
      const page = await edgeCached(refKey, async () => {
        const p = await referencesPage(fetchFn, s.openalexUrl, oa.apiKey, ids, cursor, 15, undefined, oa.hooks);
        return oa.notice && !p.notice ? { ...p, notice: oa.notice } : p;
      });
      return c.json({ ...page, openalex_ids: ids });
    } catch (e) {
      if (e instanceof SearchError) throw new HttpError(502, e.message);
      throw e;
    }
  });

  app.post("/api/classify", async (c) => {
    const s = getSettings(c.env ?? {});
    const error = backendError(s);
    if (error) throw new HttpError(503, error);
    const body = await readBody(c);
    const question = str(body, "question", { min: 3, max: 500 });
    const questionEn = str(body, "question_en", { max: 500, required: false }) || null;
    if (!Array.isArray(body.papers) || !body.papers.length || body.papers.length > s.batchSize) {
      throw new HttpError(422, `«papers» debe tener entre 1 y ${s.batchSize} elementos`);
    }
    const papers = body.papers.map(paper);
    let model: DecisionModel;
    try {
      model = makeBackend(s, fetchFn, meterOf(c));
    } catch (e) {
      if (e instanceof DecisionError) throw new HttpError(503, e.message);
      throw e;
    }
    const humanFocus = body.human_focus !== false;
    const field = typeof body.field === "string" ? body.field : null;
    const model_ = modelKey(s.jevModel, field);
    // Acceso abierto y retractaciones (#56) de los papers que no vienen de OpenAlex: una llamada
    // barata por lote (1 crédito); si falla, se sigue sin esos datos
    const toLookUp = papers.filter((p) => p.doi && !(p.sources ?? [p.source]).includes("openalex"));
    if (toLookUp.length && s.openalexApiKey) {
      try {
        const oa = await openalexAccess(c.env, s, meterOf(c), langOf(c));
        const info = await lookupDois(fetchFn, s.openalexUrl, oa.apiKey, toLookUp.map((p) => p.doi!), oa.hooks);
        for (const p of toLookUp) {
          const i = info.get(normalizeDoi(p.doi) ?? "");
          if (!i) continue;
          p.oa_url ??= i.oa_url;
          if (i.retracted && !p.publication_types.includes(RETRACTED_TYPE)) p.publication_types = [...p.publication_types, RETRACTED_TYPE];
        }
      } catch (e) {
        console.warn(`OpenAlex (DOIs) no disponible: ${e}`);
      }
    }
    // Caché de clasificaciones (#12): lo ya clasificado para esta pregunta no se vuelve a pagar
    let cache = new Map<string, Classification>();
    if (c.env?.DB) {
      try {
        cache = await cachedClassifications(c.env.DB, papers.map(paperKey), normalizeQuestion(question, questionEn), { model: model_, humanFocus });
      } catch (e) {
        console.warn(`caché de clasificaciones no disponible: ${e}`);
      }
    }
    // Solo se comprueba el gasto si hay algo que pagar
    const toPay = papers.filter((p) => !cache.has(paperKey(p))).length;
    if (toPay) {
      await guardBudget(c.env, s, body.phase === "exhaustive" ? "exhaustive" : "quick", langOf(c));
      await guardRate(c, s, "papers", toPay);
    }
    const results = await Promise.all(
      papers.map((p) => {
        const hit = cache.get(paperKey(p));
        return hit ? { paper: p, classification: hit, error: null } : classifyPaper(p, question, model, questionEn, humanFocus, field);
      }),
    );
    const searchId = body.search_id;
    if (c.env?.DB && typeof searchId === "string" && SEARCH_ID.test(searchId)) {
      try {
        await saveClassified(c.env.DB, searchId, results, { model: model_, humanFocus, phase: body.phase === "exhaustive" ? "exhaustive" : "quick" });
      } catch (e) {
        console.warn(`no se pudieron guardar las clasificaciones: ${e}`);
      }
    }
    return c.json({ results, cached: results.filter((r) => cache.has(paperKey(r.paper))).length });
  });

  // Una búsqueda guardada. Se devuelve el JSON tal cual está en D1, sin parsearlo: con 1.000
  // papers, parsear y volver a serializar se comería el límite de CPU del Worker
  app.get("/api/searches/:id", async (c) => {
    const id = c.req.param("id");
    if (!SEARCH_ID.test(id)) throw new HttpError(404, t(langOf(c), "api.not_found"));
    if (!c.env?.DB) throw new HttpError(503, "Sin base de datos");
    const s = getSettings(c.env);
    const raw = await getSearchRaw(c.env.DB, id, s.jevModel);
    if (raw === null) throw new HttpError(404, t(langOf(c), "api.not_found"));
    return c.body(raw, 200, { "Content-Type": "application/json; charset=utf-8" });
  });

  // ---- administración (#18): panel en /admin/, todo con la cabecera x-admin-key
  const requireAdmin = (c: { env?: Env; req: { header: (n: string) => string | undefined } }) => {
    const s = getSettings(c.env ?? {});
    if (!s.adminKey || c.req.header("x-admin-key") !== s.adminKey) throw new HttpError(404, "No encontrado");
    if (!c.env?.DB) throw new HttpError(503, "Sin base de datos");
    return c.env.DB;
  };
  app.get("/api/admin/searches", async (c) => c.json(await listSlugs(requireAdmin(c))));
  app.post("/api/admin/searches/:slug", async (c) => {
    const db = requireAdmin(c);
    const slug = c.req.param("slug");
    if (!SLUG_RE.test(slug)) throw new HttpError(422, "Slug no válido");
    const body = await readBody(c);
    const gallery = body.gallery;
    if (gallery !== undefined && gallery !== -1 && gallery !== 0 && gallery !== 1) throw new HttpError(422, "«gallery» debe ser -1, 0 o 1");
    if (body.indexable !== undefined && typeof body.indexable !== "boolean") throw new HttpError(422, "«indexable» debe ser true o false");
    const changed = await setSlugFlags(db, slug, { indexable: body.indexable as boolean | undefined, gallery: gallery as -1 | 0 | 1 | undefined });
    // Veredicto para la galería, una vez por aprobación
    if (gallery === 1) {
      const search = await searchForPage(db, slug, getSettings(c.env ?? {}).jevModel);
      if (search) {
        const v = assess(search.results);
        await saveVerdict(db, slug, { label: v.label, certainty: v.certainty, relevant: search.n_relevant });
      }
    }
    return c.json({ changed });
  });
  app.delete("/api/admin/searches/:slug", async (c) => {
    const db = requireAdmin(c);
    const slug = c.req.param("slug");
    if (!SLUG_RE.test(slug)) throw new HttpError(422, "Slug no válido");
    return c.json({ deleted: await deleteSlug(db, slug) });
  });

  // Galería de la portada: preguntas aprobadas (pública)
  app.get("/api/gallery", async (c) => {
    if (!c.env?.DB) return c.json([]);
    return c.json(await gallerySlugs(c.env.DB), 200, { "Cache-Control": "public, max-age=300" });
  });

  // Para buscadores: solo las preguntas indexables
  app.get("/sitemap.xml", async (c) => {
    const origin = new URL(c.req.url).origin;
    const pages = c.env?.DB ? await indexedSlugs(c.env.DB) : [];
    return c.body(sitemapXml(origin, pages), 200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" });
  });
  app.get("/robots.txt", (c) => c.text(robotsTxt(new URL(c.req.url).origin)));

  // Cómo funciona, privacidad y aviso legal (#20)
  for (const page of ["how", "privacy"] as const) {
    for (const lang of ["es", "en"] as const) {
      app.get(INFO_PATHS[page][lang], (c) =>
        c.html(renderInfoPage(page, lang, new URL(c.req.url).origin, getSettings(c.env ?? {}).contactEmail, !!getSettings(c.env ?? {}).webAnalyticsToken), 200, { "Cache-Control": "public, max-age=3600" }),
      );
    }
  }

  // «Esta clasificación está mal» (#19): se guarda con la clasificación original leída de D1
  app.post("/api/feedback", async (c) => {
    const s = getSettings(c.env ?? {});
    const lang = langOf(c);
    const body = await readBody(c);
    const searchId = str(body, "search_id", { max: 20 });
    if (!SEARCH_ID.test(searchId)) throw new HttpError(404, t(lang, "api.not_found"));
    const suggested = body.suggested as FeedbackAnswer;
    if (!FEEDBACK_ANSWERS.includes(suggested)) throw new HttpError(422, `«suggested» debe ser ${FEEDBACK_ANSWERS.join(", ")}`);
    const comment = str(body, "comment", { max: 500, required: false }) || null;
    const p = paper(body.paper);
    if (!c.env?.DB) throw new HttpError(503, "Sin base de datos");
    // El límite por IP aplica siempre aquí (no cuesta Jev, pero sí escrituras)
    if (!(s.adminKey && c.req.header("x-admin-key") === s.adminKey)) {
      const over = await hit(c.env.DB, await clientKey(c.req.header("cf-connecting-ip"), s.rateSalt), "feedback", 1, FEEDBACK_PER_HOUR);
      if (over !== null) throw new HttpError(429, limitMessage("feedback", s, lang));
    }
    const id = await saveFeedback(c.env.DB, { searchId, paperKey: paperKey(p), suggested, comment, model: s.jevModel });
    if (id === null) throw new HttpError(404, t(lang, "api.not_found"));
    return c.json({ id });
  });

  // Exportación de los reportes (panel interno, #18/#19)
  app.get("/api/admin/feedback", async (c) => {
    const s = getSettings(c.env ?? {});
    if (!s.adminKey || c.req.header("x-admin-key") !== s.adminKey) throw new HttpError(404, "No encontrado");
    if (!c.env?.DB) throw new HttpError(503, "Sin base de datos");
    return c.body(await listFeedback(c.env.DB), 200, { "Content-Type": "application/json; charset=utf-8" });
  });

  // Página propia de una pregunta (#17): HTML del Worker, legible sin JavaScript y con
  // metadatos para compartir. En caché del borde 10 minutos (ver edgeCached)
  app.get("/:lang{es|en}/q/:slug", async (c) => {
    const lang = c.req.param("lang") as Lang;
    const slug = c.req.param("slug");
    const origin = new URL(c.req.url).origin;
    if (!SLUG_RE.test(slug) || slug.length > 120) return c.html(renderMissingPage(lang, origin, "pregunta"), 404);
    const s = getSettings(c.env ?? {});
    const html = c.env?.DB
      ? await edgeCached(`page/${lang}/${slug}`, async () => {
          const db = c.env!.DB!;
          const search = await searchForPage(db, slug, s.jevModel);
          if (!search) return { html: null, notice: "missing" };
          const v = assess(search.results);
          // Si el veredicto de una pregunta de la galería ha cambiado, se guarda el nuevo (sin retrasar la página)
          if (search.gallery === 1 && search.stored_verdict !== `${v.label}|${v.certainty}|${search.n_relevant}`) {
            const p = saveVerdict(db, slug, { label: v.label, certainty: v.certainty, relevant: search.n_relevant }).catch((e) => console.error("saveVerdict", e));
            try {
              c.executionCtx.waitUntil(p);
            } catch {
              await p;
            }
          }
          return { html: renderQuestionPage(search, lang, origin, slug, s.autoIndex, v) };
        }, PAGE_TTL_SECONDS)
      : { html: null };
    if (!html.html) return c.html(renderMissingPage(lang, origin, slug), 404);
    return c.html(html.html, 200, { "Cache-Control": `public, max-age=${PAGE_TTL_SECONDS}` });
  });

  return app;
}
