import { type Page, expect, test } from "@playwright/test";

// Para un despliegue protegido con ACCESS_KEY: E2E_ACCESS_KEY=…
const KEY = process.env.E2E_ACCESS_KEY;
// Con E2E_ADMIN_KEY, las peticiones a nuestra API no cuentan para los límites por IP (#14). Solo
// se añade a /api/ del propio despliegue: nunca a OpenAlex, MyMemory u otros terceros
const ADMIN_KEY = process.env.E2E_ADMIN_KEY;
test.beforeEach(async ({ page, baseURL }) => {
  // La clave va al almacenamiento del navegador, no a la URL: así no sale en los mensajes de error
  if (KEY) await page.addInitScript((key) => localStorage.setItem("paperjev-access-key", key), KEY);
  if (!ADMIN_KEY || !baseURL) return;
  const origin = new URL(baseURL).origin;
  await page.route(
    (url) => url.origin === origin && url.pathname.startsWith("/api/"),
    (route) => route.continue({ headers: { ...route.request().headers(), "x-admin-key": ADMIN_KEY } }),
  );
});

async function submit(page: Page, question: string, { query = "", limit = 15 } = {}) {
  await page.goto("/");
  await page.fill("input[name=question]", question);
  // Términos y nº de papers están en «Opciones», plegado por defecto (#15)
  if (!(await page.locator("#options").evaluate((d) => (d as HTMLDetailsElement).open))) await page.click("#options summary");
  await page.fill("input[name=query]", query);
  await page.fill("input[name=limit]", String(limit));
  await page.click("#submit");
  await expect(page.locator("#submit")).toBeEnabled({ timeout: 120_000 });
}

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

// Si la pregunta ya estaba guardada (caché), «Actualizar» repite la búsqueda desde cero
async function fresh(page: Page) {
  // El botón aparece al pintar el resultado guardado, un instante después de reactivarse «Analizar»
  const cached = await page
    .locator("#refresh")
    .waitFor({ state: "visible", timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (cached) {
    await page.click("#refresh");
    await expect(page.locator("#submit")).toBeEnabled({ timeout: 120_000 });
  }
}

test("a Spanish question shows the verdict and the results", async ({ page }) => {
  const errors = trackErrors(page);
  await submit(page, "¿La leche es buena para los huesos?");
  await fresh(page);
  await expect(page.locator("#rows > li")).toHaveCount(15);
  // La traducción exacta depende del traductor (Workers AI o MyMemory)
  await expect(page.locator("#notices")).toContainText(/Pregunta traducida al inglés: «Is milk good for (the |your )?bones\?»/);
  // Los sinónimos que añade la expansión (MeSH/Wikidata filtrados con Jev) pueden variar
  await expect(page.locator("#meta")).toContainText(/\(milk OR milks[^)]*\) AND \(bone OR bones[^)]*\)/);
  await expect(page.locator("#error")).toBeHidden();
  await expect(page.locator("#verdict h2")).not.toBeEmpty();
  await expect(page.locator("#verdict .certainty")).toContainText("Certeza");
  // Resumen en lenguaje llano con citas a los papers clave
  await expect(page.locator("#verdict p.plain")).toContainText("Ponderando por la calidad de cada estudio");
  await expect(page.locator("#verdict ol.refs li").first()).toBeVisible();
  // Sin revisiones la sección no sale: el resumen ya lo dice
  if (/No hay revisiones sistemáticas/.test(await page.locator("#verdict p.plain").innerText())) await expect(page.locator("#reviews")).toBeEmpty();
  else await expect(page.locator("#reviews")).toContainText("Revisiones sistemáticas");
  expect(errors).toEqual([]);
});

test("filtering by answer and downloading the JSON", async ({ page }) => {
  await submit(page, "Does coffee cause heart disease?");
  const buttons = page.locator("#legend button[aria-pressed]");
  const counts = await buttons.locator("b").allInnerTexts();
  const i = counts.findIndex((c) => Number(c) > 0);
  await buttons.nth(i).click();
  await expect(buttons.nth(i)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#rows > li")).toHaveCount(Number(counts[i]));
  const download = page.waitForEvent("download");
  await page.click("#download");
  expect((await download).suggestedFilename()).toMatch(/\.json$/);
});

test("an error is shown and the previous results are hidden", async ({ page }) => {
  await submit(page, "¿La leche es buena para los huesos?", { limit: 5 });
  await expect(page.locator("#results")).toBeVisible();
  await page.fill("input[name=question]", "¿Es bueno?");
  await page.click("#submit");
  await expect(page.locator("#error")).toContainText("términos de búsqueda", { timeout: 30_000 }); // con Turnstile, el token de la 2.ª búsqueda tarda
  await expect(page.locator("#results")).toBeHidden();
});

test("the mobile layout has no horizontal scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await submit(page, "¿El café es malo para el corazón?", { limit: 10 });
  expect(await page.locator("#rows > li").count()).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test("the exhaustive search continues after the quick one", async ({ page }) => {
  // La exhaustiva depende de lo rápido que respondan las fuentes: hoy tarda más de 2 minutos
  test.setTimeout(360_000);
  const errors = trackErrors(page);
  await submit(page, "Does sugar cause hyperactivity in children?", { limit: 15 });
  await fresh(page);
  await expect(page.locator("#rows > li")).toHaveCount(15);
  await expect(page.locator("#more")).toContainText("Continuar con búsqueda exhaustiva");
  await page.click("#exhaustive");
  await expect(page.locator("#stop")).toBeVisible();
  await expect(page.locator("#submit")).toBeEnabled({ timeout: 300_000 });
  expect(await page.locator("#rows > li").count()).toBeGreaterThan(15);
  await expect(page.locator("#more")).toContainText(/completa|máximo/);
  expect(errors).toEqual([]);
});

test("a search can be stopped", async ({ page }) => {
  await submit(page, "Does sugar cause hyperactivity in children?", { limit: 15 });
  await fresh(page);
  await page.click("#exhaustive");
  await page.click("#stop");
  await expect(page.locator("#submit")).toBeEnabled();
  await expect(page.locator("#stop")).toBeHidden();
  expect(await page.locator("#rows > li").count()).toBeGreaterThanOrEqual(15);
});

test("the search options reach the request although they live outside the form", async ({ page }) => {
  // Repite la búsqueda desde cero: contra un despliegue (E2E_BASE_URL, ver playwright.config.ts) gastaría en cada uno
  test.skip(!!process.env.E2E_BASE_URL, "Búsqueda nueva de pago: solo en local");
  const searches: { title_abs_only?: boolean }[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/search") && r.method() === "POST") searches.push(r.postDataJSON() as { title_abs_only?: boolean });
  });
  await submit(page, "¿La leche es buena para los huesos?", { limit: 15 });
  await fresh(page);
  expect(searches.length).toBeGreaterThan(0);
  expect(searches.every((s) => s.title_abs_only === true)).toBe(true);
  await expect(page.locator("#rows > li")).toHaveCount(15);
});

test("a new search carries a Turnstile token when the captcha is configured", async ({ page, request }) => {
  const config = (await (await request.get("/api/config")).json()) as { turnstile_site_key: string | null };
  test.skip(!config.turnstile_site_key, "Turnstile no configurado en este despliegue");
  // Con la clave real, Cloudflare no da token a un navegador automático (es su trabajo): esta prueba
  // solo tiene sentido con las claves de prueba (local); en producción se comprueba el widget
  test.skip(!(config.turnstile_site_key ?? "").startsWith("1x0000"), "Clave real de Turnstile: se prueba a mano");
  const tokens: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/plan")) tokens.push(String((r.postDataJSON() as { turnstile_token?: string }).turnstile_token ?? ""));
  });
  await submit(page, "¿El té verde baja el colesterol?", { limit: 5 });
  await expect(page.locator("#error")).toBeHidden();
  expect(tokens.length).toBeGreaterThan(0);
  expect(tokens.every((t) => t.length > 0)).toBe(true);
});

test("OpenAlex is queried from the browser with the visitor's own quota", async ({ page, request }) => {
  const config = (await (await request.get("/api/config")).json()) as { sources: string[] };
  test.skip(!config.sources.includes("openalex"), "OpenAlex no está activado en este despliegue");
  const statuses: number[] = [];
  page.on("response", (r) => {
    if (r.url().startsWith("https://api.openalex.org/works")) statuses.push(r.status());
  });
  await submit(page, "Does raising the minimum wage reduce employment?", { limit: 10 });
  await fresh(page);
  expect(statuses.length).toBeGreaterThan(0);
  // Sin clave, OpenAlex da un cupo diario por IP: en IPs compartidas (GitHub Actions) puede estar agotado
  test.skip(statuses.includes(429), "Cupo anónimo de OpenAlex agotado en esta IP");
  expect(statuses.every((s) => s === 200)).toBe(true);
  await expect(page.locator("#notices")).not.toContainText("No se pudo consultar OpenAlex");
});

test("switching language keeps the current search and redraws it (#16)", async ({ page }) => {
  let plans = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/plan")) plans++;
  });
  await submit(page, "¿La leche es buena para los huesos?", { limit: 15 });
  const rows = await page.locator("#rows > li").count();
  const before = plans;
  await page.click("#lang-switch");
  await expect(page).toHaveURL(/\/en\//);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("#submit")).toHaveText("Ask");
  await expect(page.locator("#verdict h2 .sr-only")).toHaveText("Verdict: ");
  await expect(page.locator("#verdict .certainty")).toContainText("Certainty");
  await expect(page.locator("#rows > li")).toHaveCount(rows);
  expect(plans).toBe(before);
});

test("/en/ opens the page in English", async ({ page }) => {
  await page.goto("/en/");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("label", { hasText: "Question" }).first()).toBeVisible();
  await expect(page.locator("#lang-switch .hide-sm")).toHaveText("Español");
  await expect(page.locator("#lang-switch .show-sm")).toHaveText("ES");
  await expect(page.locator("#lang-switch")).toHaveAttribute("aria-label", "Español");
});

test("after a search there is a link to the question's page, which works without JavaScript (#17)", async ({ page, browser }) => {
  await submit(page, "¿La leche es buena para los huesos?", { limit: 15 });
  const url = await page.locator("#share-url").inputValue();
  expect(url).toMatch(/\/es\/q\/la-leche-es-buena-para-los-huesos$/);
  const noJs = await browser.newContext({ javaScriptEnabled: false });
  const p = await noJs.newPage();
  await p.goto(url);
  await expect(p.locator("h1")).toHaveText("¿La leche es buena para los huesos?");
  await expect(p.locator(".verdict h2")).not.toBeEmpty();
  await expect(p.locator('meta[property="og:image"]')).toHaveAttribute("content", /\/og\/es-[a-z_]+\.png$/);
  await noJs.close();
});

test("each paper can be reported as wrongly classified (#19)", async ({ page }) => {
  await submit(page, "¿La leche es buena para los huesos?", { limit: 15 });
  const first = page.locator("#rows button.report").first();
  await first.click();
  const form = page.locator("#rows form.report-form");
  await expect(form.locator("select[name=suggested] option")).toHaveCount(5);
  await expect(form.locator("select[name=suggested]")).toContainText("No responde a la pregunta");
  // Sin enviar: las pruebas no deben llenar de reportes falsos la base de datos de producción
  await form.locator("button.cancel").click();
  await expect(form).toHaveCount(0);
  await expect(first).toBeVisible();
});

test("the admin panel lists the questions with the admin key (#18)", async ({ page }) => {
  test.skip(!ADMIN_KEY, "Sin E2E_ADMIN_KEY");
  await page.goto("/admin/");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await page.fill("#key", ADMIN_KEY!);
  await page.click("#key-form button");
  await expect(page.locator("#status")).toContainText("preguntas");
  expect(await page.locator("#rows tr").count()).toBeGreaterThan(0);
  await expect(page.locator("#rows tr").first().locator("select[data-action=gallery]")).toBeVisible();
});
