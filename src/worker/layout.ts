/**
 * Cabecera, pie y estilos comunes de las páginas que renderiza el Worker (pregunta, cómo funciona,
 * privacidad): las mismas que la portada (public/site.css, #15). Sin JavaScript.
 */

import { type I18nKey, type Lang, t } from "../core/i18n";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Enlaces de `<head>`: favicon, fuente y hoja de estilos compartida. */
export const HEAD_LINKS = `<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site.css">`;

/** Cabecera con el logo, un botón opcional y el enlace a la misma página en el otro idioma. */
export function siteHeader(lang: Lang, otherHref: string, cta?: { href: string; label: string }): string {
  const other: Lang = lang === "es" ? "en" : "es";
  return `<header class="site-header">
  <a class="brand" href="/${lang}/"><picture><source srcset="/brand/logo-dark.svg" media="(prefers-color-scheme: dark)"><img src="/brand/logo.svg" alt="quedicelaciencia" width="210" height="24"></picture></a>
  <nav class="nav">
    <a href="${esc(otherHref)}" hreflang="${other}" lang="${other}">${esc(t(lang, "page.lang_switch"))}</a>
    ${cta ? `<a class="outline" href="${esc(cta.href)}">${esc(cta.label)}</a>` : ""}
  </nav>
</header>`;
}

const INFO_LINKS: Record<Lang, [string, I18nKey][]> = {
  es: [["/es/como-funciona", "footer.how"], ["/es/privacidad", "footer.privacy"]],
  en: [["/en/how-it-works", "footer.how"], ["/en/privacy", "footer.privacy"]],
};

export function siteFooter(lang: Lang): string {
  const links = INFO_LINKS[lang].map(([href, key]) => `<a href="${href}">${esc(t(lang, key))}</a>`).join(" · ");
  return `<footer class="site-footer">${esc(t(lang, "footer.note"))} · ${links}</footer>`;
}

/** Contador de Cloudflare Web Analytics (#24): sin cookies ni datos personales. */
export function analyticsBeacon(token: string): string {
  return `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token }).replace(/'/g, "&#39;")}'></script>`;
}
