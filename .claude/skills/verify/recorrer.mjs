// Recorre la web como un visitante y guarda la prueba (capturas y resultado.json).
//   node .claude/skills/verify/recorrer.mjs <carpeta-de-prueba>
// Variables: BASE_URL (por defecto http://127.0.0.1:8790), ACCESS_KEY y ADMIN_KEY de la copia arrancada.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { build } from "esbuild";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8790";
const { ACCESS_KEY = "prueba", ADMIN_KEY = "admin" } = process.env;
const OUT = process.argv[2] ?? `.verify/${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const QUESTION = "¿La leche es buena para los huesos?";
const QUESTION_EN = "Is milk good for your bones?";
const NEW_QUESTION = "¿El té verde mejora la memoria?";
const LIMIT = 15;
mkdirSync(OUT, { recursive: true });

// Textos y marcado de la web, los mismos que usa scripts/og.mjs
const tmp = join(tmpdir(), `recorrer-${process.pid}.mjs`);
await build({
  stdin: {
    contents: 'export { VERDICT_DOT, answerHtml } from "./src/core/marcado.ts"; export { t } from "./src/core/i18n.ts"; export { slugify } from "./src/core/slug.ts";',
    resolveDir: ROOT,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  outfile: tmp,
  logLevel: "error",
});
const { VERDICT_DOT, answerHtml, slugify, t } = await import(pathToFileURL(tmp).href);
rmSync(tmp);
const EXAMPLES = JSON.parse(readFileSync(join(ROOT, "scripts/ejemplos.json"), "utf-8"));

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "OK " : "MAL"} ${name}${detail ? ` · ${detail}` : ""}`);
};
const idle = (page, minutes = 5) => page.waitForFunction(() => !document.querySelector("#submit")?.disabled, null, { timeout: minutes * 60_000 });
const approve = (slug) =>
  fetch(`${BASE}/api/admin/searches/${slug}`, { method: "POST", headers: { "Content-Type": "application/json", "x-admin-key": ADMIN_KEY }, body: JSON.stringify({ gallery: 1 }) });

const DESKTOP = { viewport: { width: 1366, height: 900 } };
const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const WIDTHS = [320, 360, 390, 1366];

// Medidas dentro de la página
/** Elementos visibles de `sels` que no caben en su caja o se salen de la pantalla. */
function misfits(sels) {
  const out = [];
  for (const sel of sels) {
    const els = [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length);
    if (!els.length) out.push(`${sel}: no hay ninguno`);
    for (const e of els) {
      const r = e.getBoundingClientRect();
      if (e.scrollWidth > e.clientWidth || r.left < -0.5 || r.right > innerWidth + 0.5)
        out.push(`${sel} «${e.textContent.trim().slice(0, 40)}» ${e.scrollWidth}/${e.clientWidth} px`);
    }
  }
  return out;
}
/** Respuestas cuyo punto se separa de la última palabra, o con alguna palabra partida. */
function brokenAnswers() {
  const out = [];
  const answers = [...document.querySelectorAll(".answer")].filter((e) => e.getClientRects().length);
  if (!answers.length) out.push("no hay .answer");
  for (const h of answers) {
    const nw = h.querySelector(".nw");
    if (!nw || nw.getClientRects().length !== 1) out.push(`«${h.textContent.trim()}»: el punto no va con la última palabra`);
    const walker = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode()); ) {
      for (const m of n.data.matchAll(/\S+/g)) {
        const r = document.createRange();
        r.setStart(n, m.index);
        r.setEnd(n, m.index + m[0].length);
        if (r.getClientRects().length > 1) out.push(`«${m[0]}» partida`);
      }
    }
    if (h.scrollWidth > h.clientWidth || h.getBoundingClientRect().right > innerWidth + 0.5) out.push(`«${h.textContent.trim()}» se desborda`);
  }
  return out;
}
/** Captura de página entera sin el aviso del modo fake, que en producción no sale. */
async function shot(page, file) {
  await page.addStyleTag({ content: "#backend-notice { display: none; }" });
  await page.screenshot({ path: `${OUT}/${file}`, fullPage: true });
}
const frame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

const config = await (await fetch(`${BASE}/api/config`)).json();
check("diagnóstico: backend fake y clave exigida", config.backend === "fake" && config.access_required, JSON.stringify({ backend: config.backend, access_required: config.access_required }));

const browser = await chromium.launch({ chromiumSandbox: true });
const newPage = async (o = {}) => (await browser.newContext({ locale: "es-ES", ...o })).newPage();
/** Abre la portada, pulsa el ejemplo de la leche y espera al resultado. */
async function askExample(o = {}) {
  const page = await newPage(o);
  await page.goto(`${BASE}/es/`);
  await page.click(`#examples button[data-q="${QUESTION}"]`);
  await idle(page);
  await page.locator("#verdict h2").waitFor();
  return page;
}
try {
  // 1. Con clave: búsqueda nueva (15 papers para ir rápido), lanzada con Enter desde el campo
  const owner = await browser.newPage({ locale: "es-ES" });
  const searches = [];
  owner.on("request", (r) => {
    if (r.url().endsWith("/api/search") && r.method() === "POST") searches.push(r.postDataJSON());
  });
  // Los lotes se clasifican a la vez: el segundo tarda 4 s más, para teclear entre una actualización y otra
  let batches = 0;
  await owner.route(`${BASE}/api/classify`, (r) => setTimeout(() => r.continue(), batches++ ? 4_000 : 0));
  await owner.goto(`${BASE}/es/?key=${ACCESS_KEY}`);
  await owner.fill("input[name=question]", QUESTION);
  await owner.click("#options summary");
  await owner.fill("input[name=limit]", String(LIMIT));
  await owner.focus("input[name=question]");
  await owner.keyboard.press("Enter");
  // Con los primeros resultados el campo baja al final: el foco tiene que seguir en él
  await owner.waitForFunction(() => document.body.classList.contains("has-results"), null, { timeout: 5 * 60_000 });
  const focusMoved = await owner.evaluate(() => document.activeElement?.id);
  const typedWhileBusy = await owner.locator("#submit").isDisabled();
  await owner.keyboard.press("End");
  await owner.keyboard.type("x");
  await idle(owner);
  const focusEnd = await owner.evaluate(() => ({ id: document.activeElement?.id, value: document.querySelector("#question").value }));
  check(
    "foco: sigue en el campo tras Enter, al bajar el campo y al teclear mientras se actualiza",
    ["question", "submit"].includes(focusMoved) && focusEnd.id === "question" && focusEnd.value === `${QUESTION}x` && typedWhileBusy,
    `al pasar a resultados: #${focusMoved}; al acabar: #${focusEnd.id}; tecleado durante la búsqueda: ${typedWhileBusy}`,
  );
  await owner.keyboard.press("Backspace");
  const slug = (await owner.locator("#share-url").inputValue()).split("/q/")[1];
  check("con clave: veredicto de una pregunta nueva", await owner.locator("#verdict h2").innerText(), `slug ${slug}`);
  const ownerRows = await owner.locator("#rows > li").count();
  check(
    "opciones: /api/search con title_abs_only y el límite elegido",
    searches.length > 0 && searches.every((s) => s.title_abs_only === true) && ownerRows === LIMIT,
    `${searches.length} peticiones, title_abs_only ${[...new Set(searches.map((s) => s.title_abs_only))].join("/")}; ${ownerRows} papers con límite ${LIMIT}`,
  );
  await owner.screenshot({ path: `${OUT}/01-con-clave.png`, fullPage: true });

  // 2. Sin clave: el ejemplo de la portada carga lo guardado, sin botones que cuesten
  const visitor = await browser.newContext({ locale: "es-ES" });
  const page = await visitor.newPage();
  await page.goto(`${BASE}/es/`);
  await page.click(`#examples button[data-q="${QUESTION}"]`);
  await idle(page);
  check("sin clave: el ejemplo muestra el veredicto guardado", (await page.locator("#verdict h2").innerText()) && !(await page.locator("#error").isVisible()));
  check("sin clave: ni «Actualizar» ni «Continuar con búsqueda exhaustiva»", !(await page.locator("#refresh").count()) && !(await page.locator("#exhaustive").count()));
  check("sin clave: lista de papers", (await page.locator("#rows > li").count()) > 0, `${await page.locator("#rows > li").count()} filas`);
  await page.screenshot({ path: `${OUT}/02-ejemplo-sin-clave.png`, fullPage: true });

  // «¿Mal clasificado?» también sin clave (no cuesta; tiene su límite por IP)
  await page.locator("#rows button.report").first().click();
  const sent = page.waitForResponse((r) => r.url().endsWith("/api/feedback"));
  await page.locator("form.report-form button[type=submit]").click();
  const fb = await sent;
  check("sin clave: «¿Mal clasificado?» se envía", fb.status() === 200, `HTTP ${fb.status()}`);

  // 3. Sin clave: una pregunta nueva se rechaza con un mensaje que manda a los ejemplos
  await page.fill("input[name=question]", NEW_QUESTION);
  await page.click("#submit");
  await idle(page);
  const error = (await page.locator("#error").isVisible()) ? await page.locator("#error").innerText() : "";
  check("sin clave: pregunta nueva rechazada", /clave de acceso/.test(error), error);
  await page.screenshot({ path: `${OUT}/03-pregunta-nueva-sin-clave.png`, fullPage: true });

  // 4. Página pública de la pregunta, sin JavaScript
  const noJs = await browser.newContext({ javaScriptEnabled: false, locale: "es-ES" });
  const pub = await noJs.newPage();
  const resp = await pub.goto(`${BASE}/es/q/${slug}`);
  check("página pública sin JS", resp?.status() === 200 && (await pub.locator(".verdict h2").innerText()), `HTTP ${resp?.status()}`);
  await pub.screenshot({ path: `${OUT}/04-pagina-publica.png`, fullPage: true });

  // 5. Galería: aprobada por el administrador, sale en /es/ y no en /en/ (otro idioma)
  const approved = await approve(slug);
  // Navegador nuevo: /api/gallery se guarda 5 minutos en la caché del navegador
  const later = await (await browser.newContext({ locale: "es-ES" })).newPage();
  await later.goto(`${BASE}/es/`);
  await later.locator("#gallery a").first().waitFor({ timeout: 10_000 }).catch(() => {});
  check("galería en /es/", approved.ok && (await later.locator(`#gallery a[href="/es/q/${slug}"]`).count()) === 1, `aprobar: HTTP ${approved.status}`);
  await later.screenshot({ path: `${OUT}/05-galeria-es.png`, fullPage: true });
  // Otro navegador nuevo, para esperar a la respuesta real de /api/gallery y no a la caché
  const en = await (await browser.newContext({ locale: "en-US" })).newPage();
  const galleryEn = en.waitForResponse((r) => r.url().endsWith("/api/gallery"));
  await en.goto(`${BASE}/en/`);
  const listed = await (await galleryEn).json();
  check("galería en /en/ sin la pregunta en español", listed.some((g) => g.slug === slug) && (await en.locator(`#gallery a[href*="${slug}"]`).count()) === 0, "la API la lista; la portada en inglés no la enseña");

  // 6. La misma pregunta en inglés, aprobada, para que /en/ tenga destacadas. La caché puede
  // devolver la española (misma traducción): entonces «Actualizar», como scripts/ejemplos.mjs
  const ownerEn = await browser.newPage({ locale: "en-US" });
  await ownerEn.goto(`${BASE}/en/?key=${ACCESS_KEY}`);
  await ownerEn.fill("input[name=question]", QUESTION_EN);
  await ownerEn.click("#options summary");
  await ownerEn.fill("input[name=limit]", String(LIMIT));
  await ownerEn.click("#submit");
  await idle(ownerEn);
  const slugOf = async () => (await ownerEn.locator("#share-url").inputValue().catch(() => "")).split("/q/")[1];
  if ((await slugOf()) !== slugify(QUESTION_EN) && (await ownerEn.locator("#refresh").count())) {
    await ownerEn.click("#refresh");
    await idle(ownerEn);
  }
  const slugEn = await slugOf();
  const approvedEn = await approve(slugEn);
  check("con clave: pregunta en inglés con su página, aprobada", slugEn === slugify(QUESTION_EN) && approvedEn.ok, `slug ${slugEn}; aprobar: HTTP ${approvedEn.status}`);

  // 7. Portadas a 1366, en claro: título, ejemplos y destacadas con su veredicto
  const LINE = {
    es: /^.+ · certeza (alta|moderada|baja|muy baja) · \d+ estudios? responden?$/,
    en: /^.+ · (high|moderate|low|very low) certainty · \d+ stud(y|ies) answers?$/,
  };
  const home = {};
  for (const [lang, n] of [["es", "06"], ["en", "07"]]) {
    const p = await newPage({ ...DESKTOP, locale: lang === "es" ? "es-ES" : "en-US" });
    home[lang] = p;
    await p.goto(`${BASE}/${lang}/`);
    await p.locator("#gallery a.q-row").first().waitFor({ timeout: 10_000 }).catch(() => {});
    const h1 = await p.evaluate(() => ({
      marks: document.querySelectorAll("#hero-title svg.q-mark").length,
      hidden: document.querySelector("#hero-title .sr-only")?.textContent ?? "",
    }));
    check(
      `portada ${lang}: el matraz solo en castellano`,
      lang === "es" ? h1.marks === 1 && h1.hidden === "¿" : h1.marks === 0,
      `${h1.marks} matraces, texto oculto «${h1.hidden}»`,
    );
    const examples = await p.locator("#examples button").evaluateAll((bs) => bs.map((b) => ({ q: b.dataset.q, text: b.textContent })));
    const exOk = examples.length === 4 && examples.every((e, i) => EXAMPLES[lang].includes(e.q) && e.q === t(lang, `ex.${i + 1}`) && e.text === t(lang, `ex.${i + 1}_short`));
    check(`portada ${lang}: 4 ejemplos guardados con su etiqueta corta`, exOk, examples.map((e) => e.text).join(" · "));
    const rows = await p.evaluate(() =>
      [...document.querySelectorAll("#gallery a.q-row")].map((a) => {
        const pt = a.querySelector(".pt");
        return { dot: pt?.className ?? "", bg: pt ? getComputedStyle(pt).backgroundColor : "", v: a.querySelector(".v")?.textContent ?? "", svg: !!a.querySelector("svg") };
      }),
    );
    const border = await p.evaluate(() => {
      const ul = document.querySelector("#gallery ul.rows");
      return ul ? `${getComputedStyle(ul).borderTopWidth} ${getComputedStyle(ul).borderTopStyle}` : "";
    });
    check(
      `portada ${lang}: destacadas con punto, veredicto y flecha`,
      rows.length > 0 &&
        rows.every((r) => /^pt (yes|no|partial|inconclusive)$/.test(r.dot) && !/rgba\(0, 0, 0, 0\)/.test(r.bg) && LINE[lang].test(r.v) && r.svg) &&
        /^[\d.]+px solid$/.test(border) && !border.startsWith("0px"),
      `${rows.length} filas: ${rows.map((r) => r.v).join(" | ")}; filete ${border}`,
    );
    const gap = await p.evaluate(() => document.querySelector("#ask-end").getBoundingClientRect().height);
    check(`portada ${lang}: sin hueco por el campo vacío del final`, gap === 0, `#ask-end mide ${gap} px`);
    await shot(p, `${n}-portada-${lang}.png`);
  }

  // Foco visible y fuente, en la portada en castellano
  const hp = home.es;
  for (let i = 0; i < 20 && (await hp.evaluate(() => document.activeElement?.id)) !== "question"; i++) await hp.keyboard.press("Tab");
  // El borde cambia con una transición de 150 ms
  await hp.waitForFunction(() => getComputedStyle(document.querySelector("#ask-home .field")).borderTopColor === getComputedStyle(document.body).color, null, { timeout: 2_000 }).catch(() => {});
  const fieldFocus = await hp.evaluate(() => ({
    id: document.activeElement?.id,
    border: getComputedStyle(document.querySelector("#ask-home .field")).borderTopColor,
    ink: getComputedStyle(document.body).color,
  }));
  await hp.keyboard.press("Tab");
  const submitFocus = await hp.evaluate(() => ({ id: document.activeElement?.id, outline: `${getComputedStyle(document.activeElement).outlineWidth} ${getComputedStyle(document.activeElement).outlineStyle}` }));
  check(
    "foco visible: el campo con borde de tinta y «Preguntar» con contorno de 2 px",
    fieldFocus.id === "question" && fieldFocus.border === fieldFocus.ink && submitFocus.id === "submit" && submitFocus.outline === "2px solid",
    `campo ${fieldFocus.border} (tinta ${fieldFocus.ink}); #${submitFocus.id} ${submitFocus.outline}`,
  );
  const font = await hp.evaluate(async () => {
    await document.fonts.ready;
    const width = (weight) => {
      const s = document.createElement("span");
      s.textContent = "Probablemente";
      s.style.cssText = `position: absolute; white-space: nowrap; font: ${weight} 48px Geist`;
      document.body.append(s);
      const w = s.getBoundingClientRect().width;
      s.remove();
      return w;
    };
    return {
      w600: width(600),
      w650: width(650),
      check: document.fonts.check("650 16px Geist"),
      loaded: [...document.fonts].some((f) => f.family.replace(/"/g, "") === "Geist" && f.status === "loaded"),
      family: getComputedStyle(document.querySelector("h1")).fontFamily,
    };
  });
  check(
    "fuente: Geist cargada y con el eje de peso variable",
    font.check && font.loaded && /^"?Geist"?,/.test(font.family) && font.w650 !== font.w600,
    `«Probablemente» a 600: ${font.w600.toFixed(1)} px, a 650: ${font.w650.toFixed(1)} px; h1 ${font.family.split(",")[0]}`,
  );

  // 8. Resultado del ejemplo en el cliente y página pública, a 1366 y 390, en claro y oscuro
  const darkLook = (p) =>
    p.evaluate(() => {
      const visible = (s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length);
      const mark = visible(".q-mark");
      return {
        bg: getComputedStyle(document.body).backgroundColor,
        logo: visible(".brand img")?.currentSrc ?? "",
        flask: mark ? getComputedStyle(mark.querySelector(".flask")).fill : "",
        dot: mark ? getComputedStyle(mark.querySelector(".dot")).fill : "",
      };
    });
  const checkDark = async (p, what) => {
    const d = await darkLook(p);
    check(
      `oscuro: ${what}`,
      d.bg === "rgb(17, 19, 18)" && d.logo.endsWith("/brand/logo-dark.svg") && d.flask === "rgb(240, 241, 240)" && d.dot === "rgb(16, 163, 127)",
      `fondo ${d.bg}, logo ${d.logo.split("/").pop()}, matraz ${d.flask}, punto ${d.dot}`,
    );
  };
  let n = 8;
  for (const kind of ["resultado", "publica"]) {
    for (const [size, o] of [["1366", DESKTOP], ["390", MOBILE]]) {
      for (const scheme of ["light", "dark"]) {
        let p;
        if (kind === "resultado") p = await askExample({ ...o, colorScheme: scheme });
        else {
          p = await newPage({ ...o, colorScheme: scheme });
          await p.goto(`${BASE}/es/q/${slug}`);
        }
        const name = `${kind}-${size}-${scheme === "light" ? "claro" : "oscuro"}`;
        if (scheme === "dark") await checkDark(p, name);
        if (kind === "publica" && size === "390" && scheme === "light") {
          const bottom = await p.evaluate(() => document.querySelector(".vbar")?.getBoundingClientRect().bottom ?? Infinity);
          check("móvil: pregunta, respuesta, certeza y barra en la primera pantalla de /es/q/", bottom <= 844, `la barra acaba a ${Math.round(bottom)} px de 844`);
        }
        if (kind === "publica" && size === "1366" && scheme === "light") {
          const counter = await p.evaluate(() => {
            const s = document.querySelector("#top")?.closest("section");
            return { count: Number(s?.querySelector("h2 .count")?.textContent ?? -1), rows: s?.querySelectorAll("ol.papers > li").length ?? 0 };
          });
          check("página pública: el número de «Estudios con más peso» es el de filas", counter.rows > 0 && counter.count === counter.rows, `${counter.count} en el título, ${counter.rows} filas`);
        }
        await shot(p, `${String(n++).padStart(2, "0")}-${name}.png`);
      }
    }
  }

  // 9. Portada en el móvil, en claro y oscuro
  for (const scheme of ["light", "dark"]) {
    const p = await newPage({ ...MOBILE, colorScheme: scheme });
    await p.goto(`${BASE}/es/`);
    await p.locator("#gallery a.q-row").first().waitFor({ timeout: 10_000 }).catch(() => {});
    if (scheme === "dark") await checkDark(p, "portada-390");
    await shot(p, `${String(n++).padStart(2, "0")}-portada-390-${scheme === "light" ? "claro" : "oscuro"}.png`);
  }

  // 10. Anchos: sin scroll horizontal a 320, 360, 390 y 1366; a 360 nada se sale de su caja; a 360
  // y 390 la respuesta no se parte
  const PAGES = [
    ["/es/", ".nav a, .try button, .q-row .v"],
    ["/en/", ".nav a, .try button, .q-row .v"],
    ["resultado", ".nav a, #legend button, .vlegend > span, .answer"],
    [`/es/q/${slug}`, ".nav a, .vlegend > span, .answer"],
    [`/en/q/${slugEn}`, ".nav a, .vlegend > span, .answer"],
    ["/es/como-funciona"],
    ["/en/how-it-works"],
    ["/es/privacidad"],
    ["/en/privacy"],
  ];
  for (const [path, sels] of PAGES) {
    let p;
    if (path === "resultado") p = await askExample({ viewport: { width: 1366, height: 900 } });
    else {
      p = await newPage({ viewport: { width: 1366, height: 900 } });
      await p.goto(`${BASE}${path}`);
      if (sels?.includes("q-row")) await p.locator("#gallery a.q-row").first().waitFor({ timeout: 10_000 }).catch(() => {});
    }
    const widths = [];
    let wide = [];
    let broken = [];
    for (const width of WIDTHS) {
      await p.setViewportSize({ width, height: 800 });
      await frame(p);
      const sw = await p.evaluate(() => document.documentElement.scrollWidth);
      widths.push(`${width}: ${sw}`);
      if (width === 360 && sels) wide = await p.evaluate(misfits, sels.split(", "));
      if ((width === 360 || width === 390) && sels?.includes(".answer")) broken.push(...(await p.evaluate(brokenAnswers)).map((b) => `${width}: ${b}`));
    }
    check(`sin desborde horizontal: ${path}`, widths.every((w) => Number(w.split(": ")[1]) <= Number(w.split(":")[0])), widths.join(", "));
    if (sels) check(`nada se sale de su caja a 360: ${path}`, !wide.length, wide.join("; ") || sels);
    if (sels?.includes(".answer")) check(`respuesta sin partir a 360 y 390: ${path}`, !broken.length, broken.join("; ") || "el punto va con la última palabra");
    await p.context().close();
  }

  // 11. Las 8 respuestas en los dos idiomas, en una página estática con site.css, a 360, 480 y 600
  const answers = ["es", "en"]
    .flatMap((lang) => Object.keys(VERDICT_DOT).map((label) => `<section class="verdict" lang="${lang}"><h2 class="answer">${answerHtml(t(lang, `headline_short.${label}`), VERDICT_DOT[label])}</h2></section>`))
    .join("\n");
  const answersFile = `${OUT}/respuestas.html`;
  writeFileSync(answersFile, `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/site.css"></head><body><main class="col">\n${answers}\n</main></body></html>`);
  const ap = await newPage({ viewport: { width: 360, height: 800 } });
  await ap.route(`${BASE}/verify-respuestas.html`, (r) => r.fulfill({ body: readFileSync(answersFile), contentType: "text/html; charset=utf-8" }));
  await ap.goto(`${BASE}/verify-respuestas.html`);
  await ap.evaluate(() => document.fonts.ready);
  const answerProblems = [];
  for (const width of [360, 480, 600]) {
    await ap.setViewportSize({ width, height: 800 });
    await frame(ap);
    const found = await ap.evaluate(() => document.querySelectorAll(".answer").length);
    if (found !== 16) answerProblems.push(`${width}: ${found} respuestas`);
    answerProblems.push(...(await ap.evaluate(brokenAnswers)).map((b) => `${width}: ${b}`));
    if (width === 360) await ap.screenshot({ path: `${OUT}/18-respuestas-360.png`, fullPage: true });
  }
  check("las 8 respuestas en es y en caben sin partir a 360, 480 y 600", !answerProblems.length, answerProblems.join("; ") || "16 respuestas");

  // 12. Imágenes para compartir
  for (const path of ["/og.png", "/og/es-no_effect.png"]) {
    const r = await fetch(`${BASE}${path}`);
    const png = Buffer.from(await r.arrayBuffer());
    const size = png.toString("ascii", 12, 16) === "IHDR" ? `${png.readUInt32BE(16)}×${png.readUInt32BE(20)}` : "no es PNG";
    writeFileSync(`${OUT}/${path.split("/").pop()}`, png);
    check(`imagen para compartir ${path}`, r.status === 200 && size === "1200×630", `HTTP ${r.status}, ${size}`);
  }

  // 13. Metadatos para compartir
  const meta = async (path) => {
    const html = await (await fetch(`${BASE}${path}`)).text();
    const prop = (p) => html.match(new RegExp(`<meta property="${p}" content="([^"]*)"`))?.[1] ?? "";
    return { image: prop("og:image"), locale: prop("og:locale") };
  };
  for (const [path, locale] of [["/es/", "es_ES"], ["/en/", "en_US"], ["/es/como-funciona", "es_ES"]]) {
    const m = await meta(path);
    check(`metadatos de ${path}`, m.image.endsWith("/og.png") && m.locale === locale, `og:image ${m.image}, og:locale ${m.locale}`);
  }
} finally {
  await browser.close();
  writeFileSync(`${OUT}/resultado.json`, JSON.stringify({ base: BASE, fecha: new Date().toISOString(), checks }, null, 2));
}
const failed = checks.filter((c) => !c.ok).length;
console.log(failed ? `${failed} comprobaciones MAL` : "todo OK", "→", OUT);
process.exitCode = failed ? 1 : 0;
