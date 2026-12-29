// Interfaz: orquesta la búsqueda llamando al Worker por lotes y pinta los resultados según llegan.

import { dec, type I18nKey, type Lang, LANGS, num, pctText, t as translate, toLang } from "../core/i18n";
import { type AnalysisResult, ApiError, type AppConfig, type PaperResult } from "../core/models";
import type { GalleryRow } from "../worker/db";
import { type Api, type Progress, SearchSession, sourceLabel } from "../core/pipeline";
import type { Correction } from "../core/reliability";
import { withPublicAbstract } from "../core/excerpt";
import { looksSpanish } from "../core/language";
import { esc, label as labelIn, paperHtml, questionHtml, reviewsHtml, summaryHtml, VERDICT_DOT, verdictHtml } from "../core/marcado";
import { plainSummary } from "../core/summary";
import { MYMEMORY_URL, translateEsEn } from "../core/translate";
import { openalexSearch } from "./openalex";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

// El contador de visitas (public/index.html)
declare global {
  interface Window {
    contador?: { evento(nombre: string, dato?: string): void };
  }
}

let data: AnalysisResult | null = null;
let filter: string | null = null;
let running: AbortController | null = null;
let config: AppConfig | null = null;
let session: SearchSession | null = null;

// ---- idioma (#16): prefijo de la URL (/es/, /en/), si no el elegido antes, si no el del navegador

const LANG_STORAGE = "paperjev-lang";
function initialLang(): Lang {
  const fromPath = location.pathname.match(/^\/(es|en)(\/|$)/)?.[1];
  if (fromPath) return fromPath as Lang;
  try {
    const saved = localStorage.getItem(LANG_STORAGE);
    if (saved === "es" || saved === "en") return saved;
  } catch {
    // sin almacenamiento
  }
  return toLang(navigator.language);
}
let lang: Lang = initialLang();
const t = (key: I18nKey, params?: Record<string, string | number>) => translate(lang, key, params);
const label = (kind: string, key: string) => labelIn(lang, kind, key);

/** Textos fijos de la página (atributos data-i18n) en el idioma actual. */
function applyStaticTexts() {
  document.documentElement.lang = lang;
  document.title = t("page.title");
  $("hero-title").innerHTML = questionHtml(t("hero.title"));
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => (el.textContent = t(el.dataset.i18n as I18nKey)));
  document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((el) => (el.placeholder = t(el.dataset.i18nPlaceholder as I18nKey)));
  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => (el.title = t(el.dataset.i18nTitle as I18nKey)));
  document.querySelectorAll<HTMLElement>("[data-i18n-aria]").forEach((el) => el.setAttribute("aria-label", t(el.dataset.i18nAria as I18nKey)));
  const other = LANGS.find((l) => l !== lang)!;
  const how = lang === "es" ? "/es/como-funciona" : "/en/how-it-works";
  ($("link-how") as HTMLAnchorElement).href = how;
  ($("link-how-footer") as HTMLAnchorElement).href = how;
  ($("link-privacy") as HTMLAnchorElement).href = lang === "es" ? "/es/privacidad" : "/en/privacy";
  ($("brand") as HTMLAnchorElement).href = `/${lang}/`;
  ($("new-question") as HTMLAnchorElement).href = `/${lang}/`;
  renderExamples();
  const sw = $("lang-switch") as HTMLAnchorElement;
  sw.href = `/${other}/${location.search}`;
  sw.hreflang = other;
  sw.lang = other;
}

// Cambiar de idioma no repite la búsqueda: se vuelve a pintar lo que hay
$("lang-switch").addEventListener("click", (e) => {
  e.preventDefault();
  lang = LANGS.find((l) => l !== lang)!;
  try {
    localStorage.setItem(LANG_STORAGE, lang);
  } catch {
    // sin almacenamiento
  }
  history.replaceState(null, "", `/${lang}/${location.search}`);
  applyStaticTexts();
  renderBackendNotice();
  renderGallery();
  if (data) render();
});

// ---- clave de acceso de la versión de prueba (?key=… en la URL, se recuerda en el navegador)

const KEY_STORAGE = "paperjev-access-key";
function accessKey(): string {
  const fromUrl = new URLSearchParams(location.search).get("key");
  try {
    if (fromUrl) localStorage.setItem(KEY_STORAGE, fromUrl);
    return fromUrl ?? localStorage.getItem(KEY_STORAGE) ?? "";
  } catch {
    return fromUrl ?? "";
  }
}

// ---- API HTTP del Worker (los mensajes llegan en el idioma de la web)

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const resp = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-access-key": accessKey(), "x-lang": lang },
    body: JSON.stringify(body),
    signal,
  });
  const json = (await resp.json().catch(() => ({ detail: `HTTP ${resp.status}` }))) as { detail?: unknown };
  if (!resp.ok) {
    const detail = typeof json.detail === "string" ? json.detail : JSON.stringify(json.detail);
    throw new ApiError(detail, resp.status);
  }
  return json as T;
}

// Usa la señal de la tarea en curso, para que «Parar» corte también las peticiones pendientes
async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const resp = await fetch(path, { headers: { "x-access-key": accessKey(), "x-lang": lang }, signal });
  if (!resp.ok) throw new ApiError(`HTTP ${resp.status}`, resp.status);
  return (await resp.json()) as T;
}

const api: Api = {
  stored: (id) => get(`/api/searches/${encodeURIComponent(id)}`, running?.signal),
  plan: (req) => post("/api/plan", req, running?.signal),
  // OpenAlex, desde el navegador con el cupo sin clave de cada persona; si falla, el Worker
  search: (req) =>
    req.source === "openalex"
      ? openalexSearch((input, init) => fetch(input, { ...init, signal: running?.signal }), req, (r) => post("/api/search", r, running?.signal))
      : post("/api/search", req, running?.signal),
  classify: (req) => post("/api/classify", req, running?.signal),
  references: (req) => post("/api/references", req, running?.signal),
  expand: (req) => post("/api/expand", req, running?.signal),
};

// ---- utilidades de pintado

const pct = (x: number | null | undefined) => (x == null ? "–" : pctText(lang, x));

// ---- configuración inicial

function renderBackendNotice() {
  const notice = $("backend-notice");
  if (!config) return;
  if (config.backend_error) {
    notice.innerHTML = `<div class="notice error">${esc(config.backend_error)}</div>`;
  } else if (config.backend === "fake") {
    notice.innerHTML = `<div class="notice">${t("notice.fake")}</div>`;
  }
}

async function loadConfig() {
  try {
    config = (await (await fetch("/api/config")).json()) as AppConfig;
  } catch {
    return;
  }
  // La portada es estática y no pasa por el Worker: la redirección al dominio público (#28) va aquí
  if (config.canonical_host && location.hostname.endsWith(".workers.dev")) {
    location.replace(`https://${config.canonical_host}${location.pathname}${location.search}`);
    return;
  }
  if (config.web_analytics_token) loadAnalytics(config.web_analytics_token);
  renderBackendNotice();
  const limit = document.querySelector<HTMLInputElement>("input[name=limit]")!;
  // La configuración llega tarde: no pisar un valor que el usuario ya ha cambiado
  if (limit.value === limit.defaultValue) limit.value = String(config.default_limit);
  limit.max = String(config.max_limit);
  if (config.turnstile_site_key) loadTurnstile(config.turnstile_site_key);
}

// Cloudflare Web Analytics (#24): cuenta visitas sin cookies ni datos personales
function loadAnalytics(token: string) {
  const script = document.createElement("script");
  script.defer = true;
  script.src = "https://static.cloudflareinsights.com/beacon.min.js";
  script.dataset.cfBeacon = JSON.stringify({ token });
  document.head.appendChild(script);
}

// ---- galería de la portada (#18): preguntas destacadas, con enlace a su página

let gallery: GalleryRow[] = [];
async function loadGallery() {
  try {
    gallery = (await (await fetch("/api/gallery")).json()) as typeof gallery;
  } catch {
    gallery = [];
  }
  renderGallery();
}

const MAX_GALLERY = 6;
const ICON_ARROW = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"></path></svg>`;

/** «Probablemente no · certeza baja · 9 estudios responden»: la respuesta en negrita y cada dato sin partir. */
function galleryLine(g: GalleryRow) {
  if (!g.label || !g.certainty || g.n_relevant == null) return "";
  const text = t(g.n_relevant === 1 ? "gallery.line_one" : "gallery.line", { answer: "{answer}", certainty: label("certainty", g.certainty), n: num(lang, g.n_relevant) });
  return esc(text)
    .split(" · ")
    .map((part) => `<span class="nw">${part.replace("{answer}", `<b>${esc(label("headline_short", g.label!))}</b>`)}</span>`)
    .join(" · ");
}

function galleryRow(g: GalleryRow) {
  const line = galleryLine(g);
  const dot = g.label ? `<span class="pt ${VERDICT_DOT[g.label] ?? "inconclusive"}" aria-hidden="true"></span>` : `<span class="pt none" aria-hidden="true"></span>`;
  return `<li><a class="q-row" href="/${lang}/q/${esc(g.slug)}">${dot}<span><span class="q">${esc(g.question)}</span>${line ? `<span class="v">${line}</span>` : ""}</span>${ICON_ARROW}</a></li>`;
}

function renderGallery() {
  // Solo las preguntas escritas en el idioma de la web
  const shown = gallery.filter((g) => looksSpanish(g.question) === (lang === "es")).slice(0, MAX_GALLERY);
  $("gallery").innerHTML = shown.length ? `<h2 id="gallery-title">${esc(t("gallery.title"))}</h2><ul class="rows">${shown.map(galleryRow).join("")}</ul>` : "";
}

// Preguntas de ejemplo bajo la caja: con su etiqueta corta, rellenan la pregunta guardada y la lanzan
const EXAMPLES = ["ex.1", "ex.2", "ex.3", "ex.4"] as const;
function renderExamples() {
  $("examples").innerHTML = EXAMPLES.map((k) => `<button type="button" data-q="${esc(t(k))}">${esc(t(`${k}_short`))}</button>`).join("");
  document.querySelectorAll<HTMLButtonElement>("#examples button").forEach((b) =>
    b.addEventListener("click", () => {
      (document.querySelector("input[name=question]") as HTMLInputElement).value = b.dataset.q ?? "";
      startSearch(false);
    }),
  );
}

/**
 * Con resultados, el campo y el progreso bajan al final de la página. Se mueve el nodo (no el orden
 * con CSS) para que el foco siga al orden visual, y solo si cambia de sitio: render() llama en cada
 * actualización. Turnstile se queda en #form y no se recrea.
 */
function setMode(hasResults: boolean) {
  document.body.classList.toggle("has-results", hasResults);
  $("new-question").hidden = !hasResults;
  const box = $("ask-box");
  const to = $(hasResults ? "ask-end" : "ask-home");
  if (box.parentElement === to) return;
  const focused = box.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  to.insertBefore(box, to.firstChild);
  focused?.focus({ preventScroll: true });
}

// ---- Turnstile (#14): captcha invisible de Cloudflare; el token se pide al empezar una búsqueda nueva

interface TurnstileApi {
  render(el: HTMLElement, o: Record<string, unknown>): string;
  getResponse(id: string): string | undefined;
  reset(id: string): void;
}
let turnstileId: string | null = null;
// Turnstile avisó de un error (bloqueado, sin conexión…): no tiene sentido esperar un token
let turnstileFailed = false;
// Se resuelve cuando el widget está pintado (el script se carga aparte y puede tardar)
let turnstileReady: Promise<void> | null = null;

function loadTurnstile(siteKey: string) {
  let ready!: () => void;
  turnstileReady = new Promise<void>((resolve) => (ready = resolve));
  (window as unknown as { onTurnstileLoad: () => void }).onTurnstileLoad = () => {
    const ts = (window as unknown as { turnstile: TurnstileApi }).turnstile;
    turnstileId = ts.render($("turnstile"), {
      sitekey: siteKey,
      appearance: "interaction-only",
      action: "search",
      language: lang,
      "error-callback": () => {
        turnstileFailed = true;
      },
      "unsupported-callback": () => {
        turnstileFailed = true;
      },
      callback: () => {
        turnstileFailed = false;
      },
    });
    ready();
  };
  const script = document.createElement("script");
  script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad";
  script.async = true;
  document.head.appendChild(script);
}

// Un token vale para una sola búsqueda: se entrega y se pide otro. Si aún no está listo (se
// acaba de cargar la página o de usar el anterior), se espera unos segundos
async function turnstileToken(): Promise<string | undefined> {
  if (!turnstileReady) return undefined;
  await Promise.race([turnstileReady, new Promise((r) => setTimeout(r, 10_000))]);
  if (turnstileId === null) return undefined;
  const ts = (window as unknown as { turnstile: TurnstileApi }).turnstile;
  let token = ts.getResponse(turnstileId);
  for (let i = 0; !token && !turnstileFailed && i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    token = ts.getResponse(turnstileId);
  }
  ts.reset(turnstileId);
  return token;
}

// ---- búsqueda

// Cuadraditos encendidos según la fase
const STAGE_PIPS: Record<Progress["stage"], number> = { planning: 1, searching: 2, classifying: 3, exhaustive: 4, done: 4 };
const setPips = (on: number) => document.querySelectorAll("#busy-pips i").forEach((i, k) => i.classList.toggle("on", k < on));

function showProgress(p: Progress) {
  const params = { classified: p.classified, found: p.found };
  setPips(STAGE_PIPS[p.stage]);
  $("spinner-text").textContent =
    p.stage === "planning" ? t("progress.planning")
    : p.stage === "searching" ? t("progress.searching")
    : p.stage === "classifying" ? t("progress.classifying", params)
    : p.stage === "exhaustive" ? t("progress.exhaustive", params)
    : "";
}

function setBusy(busy: boolean) {
  ($("submit") as HTMLButtonElement).disabled = busy;
  $("busy").hidden = !busy;
  if (busy) {
    setPips(0);
    $("spinner-text").textContent = t("form.busy");
  }
  renderMore();
  renderShare();
}

/** Ejecuta una fase de la búsqueda; «Parar» o una nueva búsqueda la cancelan. */
async function run(task: (signal: AbortSignal) => Promise<AnalysisResult>) {
  running?.abort();
  const controller = new AbortController();
  running = controller;
  setBusy(true);
  $("error").hidden = true;
  try {
    data = await task(controller.signal);
    render();
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      // Se conservan los resultados parciales
      if (running === controller && data) render();
      return;
    }
    setMode(false);
    $("error").textContent = (err as Error).message;
    $("error").hidden = false;
  } finally {
    if (running === controller) {
      running = null;
      setBusy(false);
    }
  }
}

const onUpdate = (controller: AbortController) => (partial: AnalysisResult) => {
  if (running !== controller) return;
  data = partial;
  render();
};

$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  // Las opciones se pliegan al buscar: la caja vuelve a ocupar una línea
  ($("options") as HTMLDetailsElement).open = false;
  window.contador?.evento("pregunta");
  startSearch(false);
});

// refresh: repetir la búsqueda aunque haya una guardada reciente («Actualizar»)
function startSearch(refresh: boolean) {
  const f = new FormData($("form") as HTMLFormElement);
  filter = null;
  data = null;
  run((signal) => {
    const controller = running!;
    session = new SearchSession(api, {
      question: String(f.get("question") ?? ""),
      query: String(f.get("query") ?? ""),
      limit: Math.min(Number(f.get("limit")) || 100, config?.max_limit ?? 200),
      titleAbsOnly: f.get("title_abs_only") === "on",
      backend: config?.backend ?? "?",
      batchSize: config?.batch_size,
      pageSize: config?.page_size,
      sources: config?.sources,
      signal,
      // MyMemory desde el navegador: usa la IP y la cuota gratuita de cada usuario
      translate: (q) => translateEsEn(fetch.bind(window), MYMEMORY_URL, q, "", 8_000),
      onProgress: showProgress,
      onUpdate: onUpdate(controller),
      refresh,
      turnstileToken,
      lang,
    });
    return session.quick();
  });
}

function exhaustive() {
  const s = session;
  if (!s) return;
  run((signal) =>
    s.exhaustive({
      max: config?.exhaustive_max ?? 1000,
      signal,
      onProgress: showProgress,
      onUpdate: onUpdate(running!),
    }),
  );
}

$("stop").addEventListener("click", () => running?.abort());
// Cerrar o abandonar la página corta la búsqueda: no se sigue gastando
addEventListener("pagehide", () => running?.abort());

function renderMore() {
  const more = $("more");
  const n = data?.results.length ?? 0;
  if (!session || !data || !n || running) {
    more.innerHTML = "";
    return;
  }
  const max = config?.exhaustive_max ?? 1000;
  // Sin la clave de la versión de prueba solo se ve lo guardado: nada que cueste
  const canSpend = !config?.access_required || !!accessKey();
  const texts: string[] = [];
  const buttons: string[] = [];
  if (data.exhaustive_done) texts.push(t("more.done", { n }));
  else if (data.limit_reached || n >= max) texts.push(t("more.max", { n }));
  else if (session.remaining > 0 && canSpend) {
    texts.push(t("more.next", { next: num(lang, Math.min(session.remaining, max - n)), total: num(lang, data.total_found) }));
    buttons.push(`<button type="button" id="exhaustive" class="btn primary">${esc(t("more.continue"))}</button>`);
  } else if (data.cached) texts.push(t("more.cached_done", { n }));
  // Resultado de la caché: se puede repetir la búsqueda desde cero
  if (data.cached && canSpend) {
    texts.push(t("more.refresh_help"));
    buttons.push(`<button type="button" id="refresh" class="btn">${esc(t("more.refresh"))}</button>`);
  }
  more.innerHTML =
    texts.map((x) => `<p class="more-papers">${esc(x)}</p>`).join("") + (buttons.length ? `<div class="buttons">${buttons.join("")}</div>` : "");
  document.getElementById("exhaustive")?.addEventListener("click", exhaustive);
  document.getElementById("refresh")?.addEventListener("click", () => startSearch(true));
}

function explanation() {
  const v = data!.verdict!;
  if (v.label === "insufficient") return t("explanation.insufficient", { n: v.n_relevant });
  return t("explanation.main", {
    n: v.n_relevant,
    strong: v.n_strong ?? "?",
    support: pctText(lang, v.shares.support),
    against: pctText(lang, v.shares.against),
    neutral: pctText(lang, v.shares.neutral),
  });
}

const ICON_LINK = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"></path><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"></path></svg>`;
const ICON_SHARE = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"></path></svg>`;
const ICON_CHECK = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"></path></svg>`;

function renderVerdict() {
  const v = data!.verdict;
  if (!v) {
    $("verdict").innerHTML = "";
    return;
  }
  const score = `${v.score >= 0 ? "+" : ""}${dec(lang, v.score)}`;
  const summary = plainSummary(v, data!.results, lang, data!.human_focus ?? true);
  $("verdict").innerHTML = `<section class="verdict" aria-labelledby="answer">
    ${verdictHtml(lang, v)}
    ${summaryHtml(lang, summary, data!.results, { health: data!.human_focus !== false, newTab: true, fallback: explanation() })}
    <div class="actions">
      <span id="share"></span>
      <details><summary>${esc(t("verdict.how"))}</summary>
        <div class="how">
          <p>${esc(explanation())}</p>
          <ul>
            <li>${esc(t("how.weights"))}</li>
            <li>${esc(t("how.headline", { score }))}</li>
            <li>${esc(t("how.corrections"))}</li>
            <li>${esc(t("how.certainty"))}</li>
            <li>${esc(t("how.disclaimer"))}</li>
          </ul>
        </div>
      </details>
    </div>
  </section>`;
}

/** Texto de una corrección de fiabilidad en el idioma actual (con sus datos, si los trae). */
function correctionText(k: Correction): string {
  const p = k.params;
  if (!p) return k.text;
  if (k.kind === "retracted") return Number(p.n) === 1 ? t("corr.retracted_one") : t("corr.retracted_many", p);
  if (k.kind === "author_group") return t("corr.author_group", p);
  return t("corr.tiebreak", p);
}

// Correcciones de fiabilidad aplicadas al veredicto (retractados, grupos de autores, revisiones)
function renderCorrections() {
  const cs = data!.verdict?.corrections ?? [];
  if (!cs.length) {
    $("corrections").innerHTML = "";
    return;
  }
  const items = cs.filter((k) => k.kind !== "author_group").map((k) => `<li>${esc(correctionText(k))}</li>`);
  // Los grupos de autores pueden ser muchos: una línea y el detalle desplegable, del mayor al menor
  const groups = cs.filter((k) => k.kind === "author_group").sort((a, b) => b.papers.length - a.papers.length);
  if (groups.length) {
    const n = groups.reduce((a, k) => a + k.papers.length, 0);
    const head = groups.length === 1 ? t("corr.groups_one", { n }) : t("corr.groups", { n, groups: groups.length });
    items.push(`<li><details><summary>${esc(head)}</summary>
      <ul>${groups.map((k) => `<li>${esc(correctionText(k))}</li>`).join("")}</ul></details></li>`);
  }
  $("corrections").innerHTML = `<section class="proof small" aria-labelledby="corr"><h2 id="corr">${esc(t("corr.title"))} <span class="count">${cs.length}</span></h2>
    <ul>${items.join("")}</ul></section>`;
}

// Factor de fiabilidad de cada paper (1 si no hay corrección)
function reliabilityFactor(id: string) {
  let f = 1;
  for (const k of data?.verdict?.corrections ?? []) if (k.kind !== "reviews_tiebreak" && k.papers.includes(id)) f *= k.factor;
  return f;
}

function render() {
  if (!data) return;
  $("asked").innerHTML = questionHtml(data.question);
  const en = $("asked-en");
  en.hidden = !data.question_en || data.question_en === data.question;
  en.textContent = t("qpage.searched_en", { q: data.question_en ?? "" });
  renderVerdict();
  $("reviews").innerHTML = data.verdict ? reviewsHtml(lang, data.results, { newTab: true }) : "";
  if (data.verdict) renderCorrections();
  else $("corrections").innerHTML = "";
  $("notices").innerHTML = data.notices.map((n) => `<div>${esc(n)}</div>`).join("");
  const n = data.results.length;
  const errors = data.results.filter((r) => r.error).length;
  $("meta-short").textContent = t("meta.analyzed", { n, total: num(lang, data.total_found) });
  $("meta").innerHTML =
    `${esc(t("meta.analyzed", { n, total: num(lang, data.total_found) }))} · ` +
    `${esc(t("meta.query"))}: <code>${esc(data.query)}</code>` +
    (data.backend !== "jev" ? ` · backend: <b>${esc(data.backend)}</b>` : "") +
    (errors ? ` · <b>${esc(t("meta.errors", { n: errors }))}</b>` : "");

  $("papers-count").textContent = String(n);
  const counts = Object.entries(data.summary).filter(([, c]) => c > 0);
  $("legend").innerHTML = counts
    .map(
      ([k, c]) =>
        `<button type="button" class="btn${filter === k ? " primary" : ""}" data-k="${k}" aria-pressed="${filter === k}"><span class="pt ${k}"></span>${esc(label("answer", k))} <b>${c}</b></button>`,
    )
    .join("");
  document.querySelectorAll<HTMLElement>("#legend button").forEach((el) =>
    el.addEventListener("click", () => {
      filter = filter === el.dataset.k ? null : (el.dataset.k ?? null);
      render();
    }),
  );

  $("rows").innerHTML = data.results
    .filter((r) => !filter || r.classification?.answer === filter)
    .map(row)
    .join("");
  document.querySelectorAll<HTMLButtonElement>("#rows button.report").forEach((b) => b.addEventListener("click", () => openReport(b)));
  renderMore();
  renderShare();
  setMode(true);
}

// Enlace a la página propia de la pregunta (#17): copiar o compartir (Web Share API en móvil)
function renderShare() {
  const box = document.getElementById("share");
  if (!box) return;
  if (!data?.slug || running) {
    box.innerHTML = "";
    return;
  }
  const url = `${location.origin}/${lang}/q/${data.slug}`;
  const native = typeof navigator.share === "function";
  box.innerHTML = `<input id="share-url" readonly value="${esc(url)}" aria-label="${esc(t("share.link"))}" tabindex="-1">
    <button type="button" class="btn" id="share-copy">${ICON_LINK}<span>${esc(t("share.copy"))}</span></button>
    ${native ? `<button type="button" class="btn" id="share-native">${ICON_SHARE}<span>${esc(t("share.native"))}</span></button>` : ""}`;
  $("share-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      ($("share-url") as HTMLInputElement).select();
      document.execCommand("copy");
    }
    $("share-copy").innerHTML = `${ICON_CHECK}<span>${esc(t("share.copied"))}</span>`;
  });
  if (native) {
    $("share-native").addEventListener("click", () => {
      navigator.share({ title: data!.question, url }).catch(() => undefined);
    });
  }
}

const REPORT_OPTIONS = ["yes", "partial", "no_effect", "no", "inconclusive"] as const;

/** Formulario en línea para reportar una clasificación (#19). */
function openReport(button: HTMLButtonElement) {
  const r = data?.results.find((x) => x.paper.source_id === button.dataset.id);
  if (!r || !data?.search_id) return;
  const body = button.closest(".paper")!.querySelector(".body")!;
  const options = [...REPORT_OPTIONS.filter((k) => k !== r.classification?.answer).map((k) => [k, label("answer", k)]), ["not_relevant", t("fb.not_relevant")]];
  const form = document.createElement("form");
  form.className = "report-form";
  form.innerHTML = `<label>${esc(t("fb.question"))}<select name="suggested">${options.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select></label>
    <label>${esc(t("fb.comment"))}<textarea name="comment" maxlength="500" rows="2"></textarea></label>
    <div class="row"><button type="button" class="btn cancel">${esc(t("fb.cancel"))}</button> <button type="submit" class="btn primary">${esc(t("fb.send"))}</button></div>`;
  button.hidden = true;
  body.appendChild(form);
  form.querySelector(".cancel")!.addEventListener("click", () => {
    form.remove();
    button.hidden = false;
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    try {
      await post("/api/feedback", {
        search_id: data!.search_id,
        suggested: f.get("suggested"),
        comment: String(f.get("comment") ?? "").trim() || undefined,
        paper: r.paper,
      });
      form.outerHTML = `<p class="src"><span class="pt yes"></span> ${esc(t("fb.thanks"))}</p>`;
    } catch (err) {
      form.insertAdjacentHTML("beforeend", `<p class="src"><span class="pt no"></span> ${esc((err as Error).message)}</p>`);
    }
  });
}

const note = (text: string, title = "") => `<span class="note"${title ? ` title="${esc(title)}"` : ""}>${esc(text)}</span>`;

/** Fila de un paper: el marcado común más lo que solo tiene la portada (cifras, fuentes, abstract y reporte). */
function row(r: PaperResult) {
  const p = r.paper;
  const c = r.classification;
  // Abstract completo solo con licencia abierta; si no, el extracto y el enlace al original (#21)
  const shown = withPublicAbstract(p);
  const where = (p.sources?.length ? p.sources : p.source ? [p.source] : []).map(sourceLabel).join(" + ");
  const srcExtra = [where, p.via, shown.abstract_is_excerpt ? t("row.excerpt_note") : ""]
    .filter(Boolean)
    .map((x) => `<span class="nw">${esc(x)}</span>`)
    .join(" · ");
  if (!c) return paperHtml(lang, r, { srcExtra, newTab: true });
  const raw = c.answer !== c.raw_answer ? t("row.model_said", { answer: label("answer", c.raw_answer) }).trim() : "";
  const f = reliabilityFactor(p.source_id);
  const metaExtra = [
    c.uncertain ? note(t("row.uncertain"), raw) : raw ? note(raw) : "",
    c.humans < 0.5 ? note(t("row.non_human").replace(" · ", "")) : "",
    f === 0 ? note(t("row.retracted"), t("row.retracted_title")) : f !== 1 ? note(t("row.group", { f: dec(lang, f) }), t("row.group_title", { f: dec(lang, f) })) : "",
  ].join("");
  // Las cifras de la clasificación, en una sola línea pequeña al final de la fila
  const nums = [
    note(`${t("th.relevance")} ${pct(c.relevance)}`),
    note(`${t("th.confidence")} ${pct(c.answer_confidence)}`),
    c.weight > 0 ? note(`${t("th.weight")} ${dec(lang, c.weight)}`, t("th.weight_title")) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const abstractHtml = shown.abstract_is_excerpt || !p.abstract ? "" : `<details><summary class="chev">${esc(t("row.abstract"))}</summary><p>${esc(p.abstract_display || p.abstract)}</p></details>`;
  // «¿Mal clasificado?» (#19): solo si la búsqueda está guardada
  const report = data?.search_id ? `<button type="button" class="link-btn report" data-id="${esc(p.source_id)}">${esc(t("fb.open"))}</button>` : "";
  const actsExtra = `${report}<span class="nums">${nums}</span>`;
  return paperHtml(lang, r, { metaExtra, srcExtra, abstractHtml, actsExtra, newTab: true });
}

$("download").addEventListener("click", () => {
  // La descarga tampoco lleva abstracts completos con licencia no abierta (#21)
  const exported = data && { ...data, results: data.results.map((r) => ({ ...r, paper: withPublicAbstract(r.paper) })) };
  const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "quedicelaciencia-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".json";
  a.click();
  URL.revokeObjectURL(a.href);
});

applyStaticTexts();
loadGallery();
// ?q=… (desde la página de una pregunta): se rellena y se lanza; si está guardada, sale de la caché
const initialQuestion = new URLSearchParams(location.search).get("q");
loadConfig().then(() => {
  if (!initialQuestion) return;
  (document.querySelector("input[name=question]") as HTMLInputElement).value = initialQuestion;
  startSearch(false);
});
