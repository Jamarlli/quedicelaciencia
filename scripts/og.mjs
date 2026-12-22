// Imágenes para compartir, 1200×630: public/og/{lang}-{veredicto}.png (una por veredicto e idioma, sin
// la pregunta, #65) y public/og.png (bilingüe), con la plantilla scripts/og/plantilla.html (#91).
//   npm run og

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { build } from "esbuild";

const tmp = join(tmpdir(), `og-${process.pid}.mjs`);
await build({
  stdin: { contents: 'export * from "./src/core/marcado.ts"; export { DICTIONARIES, LANGS, t } from "./src/core/i18n.ts";', resolveDir: process.cwd(), loader: "ts" },
  bundle: true,
  format: "esm",
  outfile: tmp,
  logLevel: "error",
});
const { DICTIONARIES, LANGS, VERDICT_DOT, answerHtml, esc, questionHtml, t } = await import(pathToFileURL(tmp).href);
rmSync(tmp);

const logo = readFileSync("public/brand/logo.svg", "utf-8").replace("<svg ", '<svg class="logo" ');
const TYPES = { ".html": "text/html", ".css": "text/css", ".woff2": "font/woff2" };

const browser = await chromium.launch({ chromiumSandbox: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, colorScheme: "light" });
await page.route("http://og.local/**", (route) => {
  const path = new URL(route.request().url()).pathname;
  const file = path === "/" ? "scripts/og/plantilla.html" : join("public", path);
  route.fulfill({ body: readFileSync(file), contentType: TYPES[extname(file)] });
});
await page.goto("http://og.local/");

/** Pinta `html`, comprueba que cabe y guarda la captura en `out`. */
async function shot(html, out) {
  await page.evaluate((h) => (document.getElementById("og").innerHTML = h), html);
  const problems = await page.evaluate(async () => {
    await document.fonts.ready;
    const out = document.fonts.check("650 40px Geist") ? [] : ["Geist no ha cargado"];
    const h = document.getElementById("og").getBoundingClientRect().height;
    if (h > 630) out.push(`el bloque mide ${Math.round(h)} px de alto`);
    for (const el of document.querySelectorAll("#og .text > *")) {
      const r = document.createRange();
      r.selectNodeContents(el);
      const w = r.getBoundingClientRect().width;
      if (w > 1100) out.push(`«${el.textContent}» mide ${Math.round(w)} px de ancho`);
    }
    return out;
  });
  if (problems.length) {
    console.error(`og: ${out}: ${problems.join("; ")}`);
    process.exit(1);
  }
  await page.screenshot({ path: out });
}

mkdirSync("public/og", { recursive: true });
for (const lang of LANGS) {
  for (const key of Object.keys(DICTIONARIES[lang]).filter((k) => k.startsWith("headline."))) {
    const label = key.slice("headline.".length);
    const why = `headline_why.${label}`;
    await shot(
      `${logo}<div class="text"><p class="ask">${questionHtml(t(lang, "hero.title"))}</p><p class="answer">${answerHtml(t(lang, `headline_short.${label}`), VERDICT_DOT[label])}</p>${
        why in DICTIONARIES[lang] ? `<p class="because">${esc(t(lang, why))}</p>` : ""
      }</div>`,
      `public/og/${lang}-${label}.png`,
    );
  }
}
await shot(
  // «la ciencia» va junta: el titular se parte como en el móvil, «¿Qué dice / la ciencia?»
  `${logo}<div class="text"><p class="title">${questionHtml(t("es", "hero.title").replace(" la ", " la\u00a0"))}</p><p class="sub" lang="en">${esc(t("en", "hero.title"))}</p></div>`,
  "public/og.png",
);
await browser.close();
