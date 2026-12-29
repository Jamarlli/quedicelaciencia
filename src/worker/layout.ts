/**
 * Cabecera, pie y `<head>` comunes de las páginas que renderiza el Worker (pregunta, cómo funciona,
 * privacidad): los mismos que la portada (public/site.css, #91). Sin JavaScript.
 */

import { type I18nKey, type Lang, LANGS, t } from "../core/i18n";
import { esc } from "../core/marcado";

/** Enlaces de `<head>`: favicon, fuente y hoja de estilos compartida. */
export const HEAD_LINKS = `<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site.css">`;

/** Contador de visitas propio, el mismo que la portada: sin cookies. */
export const CONTADOR = `<script defer src="https://contador.jamarlli.workers.dev/c.js" data-sitio="quedicelaciencia"></script>`;

/** Principio del documento hasta `</head>`: título, descripción, indexación, idiomas y metadatos para compartir. */
export function headHtml(o: {
  lang: Lang;
  title: string;
  description: string;
  url: string;
  origin: string;
  alternates: Record<Lang, string>;
  image?: string;
  index?: boolean;
  ogType?: "article" | "website";
  style?: string;
}): string {
  const og = `${o.origin}${o.image ?? "/og.png"}`;
  return `<!doctype html>
<html lang="${o.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description)}">
<!-- Indexación selectiva (#18): solo las preguntas aprobadas (o que cumplen AUTO_INDEX) -->
<meta name="robots" content="${o.index ? "index, follow" : "noindex"}">
<link rel="canonical" href="${esc(o.url)}">
${LANGS.map((l) => `<link rel="alternate" hreflang="${l}" href="${esc(o.alternates[l])}">`).join("\n")}
<meta property="og:type" content="${o.ogType ?? "article"}">
<meta property="og:site_name" content="quedicelaciencia">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.description)}">
<meta property="og:url" content="${esc(o.url)}">
<meta property="og:image" content="${og}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:locale" content="${o.lang === "es" ? "es_ES" : "en_US"}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(o.title)}">
<meta name="twitter:description" content="${esc(o.description)}">
<meta name="twitter:image" content="${og}">
${HEAD_LINKS}
${CONTADOR}${o.style ? `\n<style>${o.style}</style>` : ""}
</head>`;
}

/** Cabecera con el logo, el enlace a la misma página en el otro idioma y un botón opcional. */
export function siteHeader(lang: Lang, otherHref: string, cta?: { href: string; label: string; short: string }): string {
  const other: Lang = lang === "es" ? "en" : "es";
  return `<header class="site-header col">
  <a class="brand" href="/${lang}/"><picture><source srcset="/brand/logo-dark.svg" media="(prefers-color-scheme: dark)"><img src="/brand/logo.svg" alt="quedicelaciencia" width="207" height="27"></picture></a>
  <nav class="nav">
    <a href="${esc(otherHref)}" hreflang="${other}" lang="${other}" aria-label="${esc(t(lang, "page.lang_switch"))}"><span class="hide-sm">${esc(t(lang, "page.lang_switch"))}</span><span class="show-sm">${esc(t(lang, "page.lang_short"))}</span></a>
    ${cta ? `<a class="strong" href="${esc(cta.href)}"><span class="hide-sm">${esc(cta.label)}</span><span class="show-sm">${esc(cta.short)}</span></a>` : ""}
  </nav>
</header>`;
}

const INFO_LINKS: Record<Lang, [string, I18nKey][]> = {
  es: [["/es/como-funciona", "footer.how"], ["/es/privacidad", "footer.privacy"]],
  en: [["/en/how-it-works", "footer.how"], ["/en/privacy", "footer.privacy"]],
};

export function siteFooter(lang: Lang): string {
  const links = INFO_LINKS[lang].map(([href, key]) => `<a href="${href}">${esc(t(lang, key))}</a>`).join(" · ");
  return `<footer class="site-footer col">${esc(t(lang, "footer.note"))} · ${links}</footer>`;
}

/** Contador de Cloudflare Web Analytics (#24): sin cookies ni datos personales. */
export function analyticsBeacon(token: string): string {
  return `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token }).replace(/'/g, "&#39;")}'></script>`;
}
