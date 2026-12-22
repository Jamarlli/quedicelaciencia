// Portada en inglés para /en/ (public/en/index.html): la misma página con el <head> y los textos en
// inglés, para que los buscadores y las redes la vean así sin que el Worker gaste CPU (#91).
//   node scripts/portada-en.mjs   (lo ejecuta `npm run build:client`)

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const tmp = join(tmpdir(), `portada-en-${process.pid}.mjs`);
await build({ entryPoints: ["src/core/i18n.ts"], bundle: true, format: "esm", outfile: tmp, logLevel: "error" });
const { t } = await import(pathToFileURL(tmp).href);
rmSync(tmp);

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
let html = readFileSync("public/index.html", "utf-8");

/** Cambia cada aparición de `from`; si no hay ninguna, la portada ha cambiado y el script falla. */
function swap(from, to) {
  const n = typeof from === "string" ? html.split(from).length - 1 : (html.match(from) ?? []).length;
  if (!n) {
    console.error(`portada-en: no encuentro ${from}`);
    process.exit(1);
  }
  html = typeof from === "string" ? html.split(from).join(to) : html.replace(from, to);
}

swap('<html lang="es">', '<html lang="en">');
swap(`<title>${esc(t("es", "page.title"))}</title>`, `<title>${esc(t("en", "page.title"))}</title>`);
swap(`content="${esc(t("es", "page.title"))}"`, `content="${esc(t("en", "page.title"))}"`);
swap(`content="${esc(t("es", "hero.sub"))}"`, `content="${esc(t("en", "hero.sub"))}"`);
swap('content="https://quedicelaciencia.pages.dev/es/"', 'content="https://quedicelaciencia.pages.dev/en/"');
swap('content="es_ES"', 'content="en_US"');
swap(/(id="(?:brand|new-question)"[^>]*?href=")\/es\//g, "$1/en/");
swap('href="/es/como-funciona"', 'href="/en/how-it-works"');
swap('href="/es/privacidad"', 'href="/en/privacy"');
swap('id="lang-switch" href="/en/" hreflang="en" lang="en"', 'id="lang-switch" href="/es/" hreflang="es" lang="es"');
swap(`aria-label="${esc(t("es", "page.lang_switch"))}"`, `aria-label="${esc(t("en", "page.lang_switch"))}"`);
swap(/<h1 id="hero-title">.*<\/h1>/, `<h1 id="hero-title">${esc(t("en", "hero.title"))}</h1>`);
swap(/(data-i18n="([\w.]+)"[^>]*>)[^<]*</g, (_, open, key) => `${open}${esc(t("en", key))}<`);
swap(/(data-i18n-placeholder="([\w.]+)"\s+placeholder=)("[^"]*"|'[^']*')/g, (_, open, key) => `${open}"${esc(t("en", key))}"`);

mkdirSync("public/en", { recursive: true });
writeFileSync("public/en/index.html", html);
