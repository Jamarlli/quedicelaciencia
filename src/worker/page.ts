/**
 * Página propia de una pregunta (#17): HTML completo renderizado en el Worker a partir de la
 * búsqueda guardada, legible sin JavaScript y con metadatos para compartir (Open Graph).
 *
 * La imagen para compartir muestra el veredicto (public/og/{idioma}-{veredicto}.png, pregeneradas):
 * generar una por pregunta (Satori + resvg) cuesta 50-200 ms de CPU y el plan gratuito permite 10.
 */

import { assess } from "../core/evidence";
import { DICTIONARIES, type I18nKey, type Lang, LANGS, pctText, t } from "../core/i18n";
import type { PaperResult } from "../core/models";
import { plainSummary } from "../core/summary";
import type { PageSearch } from "./db";
import { shouldIndex } from "./indexing";
import { HEAD_LINKS, siteFooter, siteHeader } from "./layout";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const label = (lang: Lang, kind: string, key: string) => {
  const k = `${kind}.${key}` as I18nKey;
  return k in DICTIONARIES[lang] ? t(lang, k) : key;
};

// Mismos colores que public/site.css
const COLORS: Record<string, string> = {
  yes: "var(--yes)", no: "var(--no)", partial: "var(--partial)", no_effect: "var(--no_effect)", inconclusive: "var(--inconclusive)", not_addressed: "var(--not_addressed)",
};
const CERTAINTY_LEVEL: Record<string, number> = { "muy baja": 1, baja: 2, moderada: 3, alta: 4 };

// Lo propio de la página de una pregunta; el resto, en /site.css
const STYLE = `
  .wrap { padding-top: 40px; padding-bottom: 40px; display: flex; flex-direction: column; gap: 22px; }
  h1 { margin: 0; font-size: 34px; line-height: 1.15; font-weight: 600; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  h3 { margin: 12px 0 0; font-size: 15px; font-weight: 500; }
  ul.list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line-soft); }
  ul.list li { display: flex; flex-direction: column; gap: 2px; padding: 12px 0; border-bottom: 1px solid var(--line-soft); overflow-wrap: anywhere; }
  ul.list li a { text-decoration: none; font-size: 15px; }
  .p-meta { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
  .cta { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 8px; }
  @media (max-width: 600px) { h1 { font-size: 27px; } .verdict h2 { font-size: 24px; } .plain { font-size: 16px; } }
`;

function head(o: { lang: Lang; title: string; description: string; url: string; origin: string; alternates: Record<Lang, string>; image?: string; index?: boolean }) {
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
<meta property="og:type" content="article">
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
<style>${STYLE}</style>
</head>`;
}

const header = (lang: Lang, slug: string) => {
  const other = LANGS.find((l) => l !== lang)!;
  return siteHeader(lang, `/${other}/q/${slug}`, { href: `/${lang}/`, label: t(lang, "qpage.new") });
};

const paperLink = (r: PaperResult) => (r.paper.url ? `<a href="${esc(r.paper.url)}" rel="noopener">${esc(r.paper.title)}</a>` : esc(r.paper.title));
const badge = (lang: Lang, answer: string) =>
  `<span class="dot" style="background:${COLORS[answer] ?? COLORS.inconclusive}"></span>${esc(label(lang, "answer", answer))}`;

export function renderQuestionPage(search: PageSearch, lang: Lang, origin: string, slug: string, autoIndex = false): string {
  const results = search.results;
  const v = assess(results);
  const summary = plainSummary(v, results, lang, search.plan.human_focus ?? true);
  const headline = label(lang, "headline", v.label);
  const certainty = label(lang, "certainty", v.certainty);
  const url = `${origin}/${lang}/q/${slug}`;
  const alternates = Object.fromEntries(LANGS.map((l) => [l, `${origin}/${l}/q/${slug}`])) as Record<Lang, string>;
  const date = new Date(search.updated_at).toLocaleDateString(lang, { day: "numeric", month: "long", year: "numeric" });

  const summaryHtml = summary
    ? `<p class="plain">${esc(summary.text).replace(/\s?\[(\d+)\]/g, (m, n: string) => {
        const c = summary.citations.find((x) => x.n === Number(n));
        return c?.url ? ` <a class="cite" href="${esc(c.url)}" rel="noopener" title="${esc(c.title)}">${n}</a>` : ` <span class="cite">${n}</span>`;
      })}</p>
      <ol class="refs">${summary.citations.map((c) => `<li>${c.url ? `<a href="${esc(c.url)}" rel="noopener">${esc(c.title)}</a>` : esc(c.title)}${c.year ? ` <span class="src">${c.year}</span>` : ""}</li>`).join("")}</ol>`
    : "";

  const relevant = results.filter((r) => r.classification && r.classification.answer !== "not_addressed");
  const reviews = relevant.filter((r) => r.classification!.design === "meta_analysis").slice(0, 6);
  const top = [...relevant].sort((a, b) => b.classification!.weight - a.classification!.weight).slice(0, 10);
  const item = (r: PaperResult) =>
    `<li><span class="p-meta">${badge(lang, r.classification!.answer)} · ${esc(r.paper.year ?? "")}${
      r.paper.oa_url ? ` · <a class="oa" href="${esc(r.paper.oa_url)}" rel="noopener">${esc(t(lang, "row.free"))}</a>` : ""
    }</span>${paperLink(r)}</li>`;

  const level = CERTAINTY_LEVEL[v.certainty] ?? 1;
  const dots = [1, 2, 3, 4].map((i) => `<i class="${i <= level ? "on" : ""}"></i>`).join("");
  const shares = ([["yes", v.shares.support, "verdict.support"], ["no", v.shares.against, "verdict.against"], ["inconclusive", v.shares.neutral, "verdict.neutral"]] as const)
    .filter(([, x]) => x > 0);
  const sharesHtml = shares.length
    ? `<div class="vbar" role="img" aria-label="${esc(shares.map(([, x, k]) => t(lang, k, { pct: pctText(x) })).join(", "))}">${shares
        .map(([c, x]) => `<span style="width:${(100 * x).toFixed(1)}%;background:${COLORS[c]}"></span>`)
        .join("")}</div>
    <div class="vlegend">${shares.map(([c, x, k]) => `<span><span class="dot" style="background:${COLORS[c]}"></span>${esc(t(lang, k, { pct: pctText(x) }))}</span>`).join("")}</div>`
    : "";

  const description = t(lang, "qpage.description", { headline, certainty, relevant: search.n_relevant });
  const title = t(lang, "qpage.title", { question: search.question });
  const phase = t(lang, search.phase === "exhaustive" ? "qpage.phase_exhaustive" : "qpage.phase_quick");
  const openUrl = `/${lang}/?q=${encodeURIComponent(search.question)}`;

  // Imagen para compartir con el veredicto (una por veredicto e idioma, pregenerada: ver #65)
  const image = `/og/${lang}-${v.label}.png`;
  const index = shouldIndex({ approved: search.approved, hidden: search.hidden, autoIndex, question: search.question, n_relevant: search.n_relevant, certainty: v.certainty });
  return `${head({ lang, title, description, url, origin, alternates, image, index })}
<body>
${header(lang, slug)}
<main class="wrap">
  <h1>${esc(search.question)}</h1>
  <div class="src">${search.question_en && search.question_en !== search.question ? `${esc(search.question_en)} · ` : ""}${esc(t(lang, "qpage.analyzed", { phase, date, n: search.n_analyzed, relevant: search.n_relevant }))}</div>
  <div class="verdict">
    <div class="kicker">${esc(t(lang, "verdict.kicker"))}</div>
    <h2>${esc(headline)}</h2>
    <div class="vhead"><span class="certainty ${level >= 3 ? "high" : ""}">${dots} ${esc(t(lang, "verdict.certainty"))} <b>${esc(certainty)}</b></span></div>
    ${sharesHtml}
    ${summaryHtml}
    ${search.plan.human_focus !== false ? `<p class="health">${esc(t(lang, "disclaimer.health"))}</p>` : ""}
  </div>
  ${reviews.length ? `<h3>${esc(t(lang, "reviews.title"))}</h3><ul class="list">${reviews.map(item).join("")}</ul>` : ""}
  ${top.length ? `<h3>${esc(t(lang, "qpage.top"))}</h3><ul class="list">${top.map(item).join("")}</ul>` : ""}
  <div class="cta">
    <a class="btn primary" href="${esc(openUrl)}">${esc(t(lang, "qpage.open"))}</a>
    <a class="btn" href="/${lang}/">${esc(t(lang, "qpage.new"))}</a>
  </div>
  <p class="src">${esc(t(lang, "how.disclaimer"))}</p>
</main>
${siteFooter(lang)}
</body>
</html>`;
}

/** Página de un slug sin búsqueda guardada: invita a hacerla (404 para buscadores). */
export function renderMissingPage(lang: Lang, origin: string, slug: string): string {
  const question = slug.replace(/-/g, " ");
  const alternates = Object.fromEntries(LANGS.map((l) => [l, `${origin}/${l}/q/${slug}`])) as Record<Lang, string>;
  return `${head({ lang, title: t(lang, "qpage.title", { question }), description: t(lang, "page.sub"), url: `${origin}/${lang}/q/${slug}`, origin, alternates })}
<body>
${header(lang, slug)}
<main class="wrap">
  <h1>${esc(question)}</h1>
  <p>${esc(t(lang, "qpage.not_found"))}</p>
  <div class="cta"><a class="btn primary" href="/${lang}/?q=${encodeURIComponent(question)}">${esc(t(lang, "qpage.search_now"))}</a></div>
</main>
${siteFooter(lang)}
</body>
</html>`;
}
