// Preguntas de ejemplo de la demo pública: se analizan en producción con la clave de acceso, para
// que cualquiera vea su resultado guardado sin clave. Lo lanza .github/workflows/ejemplos.yml.
//
//   node scripts/ejemplos.mjs analizar es|en   analiza las preguntas de scripts/ejemplos.json
//   node scripts/ejemplos.mjs aprobar slug,slug   las pone en la galería de la portada y las indexa
//   node scripts/ejemplos.mjs veredicto [slug,slug]  recalcula el veredicto guardado de las destacadas, sin
//                                                   tocar la indexación (sin slugs, todas las de /api/gallery;
//                                                   un slug que no estaba en la galería entra en ella)
//   node scripts/ejemplos.mjs uso                 gasto de Jev y recuentos (sin datos de nadie)
//
// Variables: BASE_URL, ACCESS_KEY, ADMIN_KEY y, opcionales, EXHAUSTIVA=false (solo la rápida),
// SOLO=texto|texto (solo las preguntas que lo contengan) y REFRESCAR=true (repite aunque esté guardada).

import { readFileSync } from "node:fs";
import { slugify } from "../src/core/slug.ts";

const BASE = process.env.BASE_URL ?? "https://quedicelaciencia.pages.dev";
const { ACCESS_KEY = "", ADMIN_KEY = "" } = process.env;
const EXHAUSTIVE = process.env.EXHAUSTIVA !== "false";
const ONLY = (process.env.SOLO ?? "").split("|").map((s) => s.trim()).filter(Boolean);
const REFRESH = process.env.REFRESCAR === "true";
const MINUTES = 60_000;

async function admin(path, init = {}) {
  const resp = await fetch(`${BASE}${path}`, { ...init, headers: { "Content-Type": "application/json", "x-admin-key": ADMIN_KEY, ...init.headers } });
  if (!resp.ok) throw new Error(`${path}: HTTP ${resp.status}`);
  return resp.json();
}

const idle = (page, minutes) => page.waitForFunction(() => !document.querySelector("#submit")?.disabled, null, { timeout: minutes * MINUTES });

async function analyze(lang) {
  const questions = JSON.parse(readFileSync(new URL("ejemplos.json", import.meta.url), "utf-8"))[lang].filter(
    (q) => !ONLY.length || ONLY.some((s) => q.toLowerCase().includes(s.toLowerCase())),
  );
  if (!questions.length) return console.log(`${lang}: ninguna pregunta contiene ${ONLY.join(" | ")}`);
  // Solo aquí hace falta Playwright (los otros modos corren sin npm ci)
  const { chromium } = await import("@playwright/test");
  // Con sandbox; si el sistema no lo permite (algunos runners de Linux), se avisa y se sigue sin él
  const browser = await chromium.launch({ chromiumSandbox: true }).catch((e) => {
    console.warn(`Chromium sin sandbox: ${String(e).split("\n")[0]}`);
    return chromium.launch();
  });
  const page = await browser.newPage({ locale: lang === "es" ? "es-ES" : "en-US" });
  // La clave va al almacenamiento del navegador, no a la URL: así no sale en los mensajes de error
  await page.addInitScript((key) => localStorage.setItem("paperjev-access-key", key), ACCESS_KEY);
  // Con la clave de administración las búsquedas no cuentan para los límites por IP. Solo a nuestra API
  await page.route(
    (url) => url.origin === new URL(BASE).origin && url.pathname.startsWith("/api/"),
    (route) => route.continue({ headers: { ...route.request().headers(), "x-admin-key": ADMIN_KEY } }),
  );
  const rows = [];
  for (const question of questions) {
    const started = Date.now();
    try {
      await page.goto(`${BASE}/${lang}/`);
      await page.fill("input[name=question]", question);
      await page.click("#submit");
      await idle(page, 10);
      // Si sale de la caché una búsqueda de otra pregunta (la misma en el otro idioma), se repite:
      // cada idioma necesita su propia página /q/. Con REFRESCAR, se repite siempre
      const shown = (await page.locator("#share-url").inputValue().catch(() => "")).split("/q/")[1];
      if ((REFRESH || shown !== slugify(question)) && (await page.locator("#refresh").count())) {
        await page.click("#refresh");
        await idle(page, 10);
      }
      if (EXHAUSTIVE && (await page.locator("#exhaustive").count())) {
        await page.click("#exhaustive");
        try {
          await idle(page, 15);
        } catch {
          // Lo analizado hasta aquí ya está guardado
          await page.click("#stop");
        }
      }
      const slug = (await page.locator("#share-url").inputValue().catch(() => "")).split("/q/")[1] ?? "";
      const error =
        ((await page.locator("#error").isVisible()) ? await page.locator("#error").innerText() : "") ||
        (slug === slugify(question) ? "" : `guardada con otro slug: ${slug}`);
      rows.push({
        question,
        slug,
        verdict: await page.locator("#verdict h2").innerText().catch(() => ""),
        certainty: (await page.locator("#verdict .certainty").innerText().catch(() => "")).replace(/\s+/g, " ").trim(),
        papers: await page.locator("#rows > li").count(),
        minutes: ((Date.now() - started) / MINUTES).toFixed(1),
        error,
      });
    } catch (e) {
      rows.push({ question, error: String(e).slice(0, 200), minutes: ((Date.now() - started) / MINUTES).toFixed(1) });
    }
    console.log(JSON.stringify(rows.at(-1)));
  }
  await browser.close();
  console.table(rows);
  if (rows.some((r) => r.error)) process.exitCode = 1;
}

async function approve(slugs) {
  for (const slug of slugs) {
    const { changed } = await admin(`/api/admin/searches/${slug}`, { method: "POST", body: JSON.stringify({ gallery: 1, indexable: true }) });
    console.log(slug, changed ? "aprobada" : "NO EXISTE");
    if (!changed) process.exitCode = 1;
  }
}

async function verdicts(slugs) {
  if (!slugs.length) slugs = (await (await fetch(`${BASE}/api/gallery`)).json()).map((g) => g.slug);
  for (const slug of slugs) {
    const { changed } = await admin(`/api/admin/searches/${slug}`, { method: "POST", body: JSON.stringify({ gallery: 1 }) });
    console.log(slug, changed ? "veredicto guardado" : "NO EXISTE");
    if (!changed) process.exitCode = 1;
  }
}

async function usage() {
  const { days, ...spend } = await admin("/api/usage");
  console.log("gasto", JSON.stringify(spend));
  console.table(days.slice(0, 31));
  const slugs = await admin("/api/admin/searches");
  const feedback = await admin("/api/admin/feedback");
  console.log(JSON.stringify({
    preguntas_distintas: slugs.length,
    busquedas: slugs.reduce((n, r) => n + r.searches, 0),
    exhaustivas: slugs.filter((r) => r.best_phase === "exhaustive").length,
    papers_clasificados: slugs.reduce((n, r) => n + r.papers, 0),
    reportes_mal_clasificado: feedback.length,
    primera: slugs.length ? new Date(Math.min(...slugs.map((r) => r.updated_at))).toISOString() : null,
  }));
}

const [mode, arg = ""] = process.argv.slice(2);
if (mode === "analizar") await analyze(arg);
else if (mode === "aprobar") {
  const slugs = arg.split(",").map((s) => s.trim()).filter(Boolean);
  if (!slugs.length) throw new Error("Indica los slugs que aprobar, separados por comas");
  await approve(slugs);
}
else if (mode === "veredicto") await verdicts(arg.split(",").map((s) => s.trim()).filter(Boolean));
else if (mode === "uso") await usage();
else throw new Error("Uso: node scripts/ejemplos.mjs analizar es|en · aprobar slug,slug · veredicto [slug,slug] · uso");
