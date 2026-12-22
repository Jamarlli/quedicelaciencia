/**
 * Página propia de una pregunta (#17): HTML completo renderizado en el Worker a partir de la
 * búsqueda guardada, legible sin JavaScript y con metadatos para compartir (Open Graph).
 *
 * La imagen para compartir muestra el veredicto (public/og/{idioma}-{veredicto}.png, pregeneradas):
 * generar una por pregunta (Satori + resvg) cuesta 50-200 ms de CPU y el plan gratuito permite 10.
 */

import { assess } from "../core/evidence";
import { type Lang, LANGS, t } from "../core/i18n";
import { esc, label, paperHtml, questionHtml, reviewsHtml, summaryHtml, verdictHtml } from "../core/marcado";
import type { PaperResult, Verdict } from "../core/models";
import { plainSummary } from "../core/summary";
import { PAGE_EXCERPTS, type PageSearch } from "./db";
import { shouldIndex } from "./indexing";
import { headHtml, siteFooter, siteHeader } from "./layout";

const STYLE = `main.col { padding-top: 72px; } @media (max-width: 600px) { main.col { padding-top: 28px; } }`;

const header = (lang: Lang, slug: string) => {
  const other = LANGS.find((l) => l !== lang)!;
  return siteHeader(lang, `/${other}/q/${slug}`, { href: `/${lang}/`, label: t(lang, "qpage.new"), short: t(lang, "qpage.new_short") });
};

/** Los de más peso primero; a igual peso, por `source_id` (el mismo orden que searchForPage). */
const byWeight = (a: PaperResult, b: PaperResult) =>
  b.classification!.weight - a.classification!.weight || (a.paper.source_id < b.paper.source_id ? -1 : a.paper.source_id > b.paper.source_id ? 1 : 0);

export function renderQuestionPage(search: PageSearch, lang: Lang, origin: string, slug: string, autoIndex = false, v: Verdict = assess(search.results)): string {
  const results = search.results;
  const summary = plainSummary(v, results, lang, search.plan.human_focus ?? true);
  const headline = label(lang, "headline", v.label);
  const certainty = label(lang, "certainty", v.certainty);
  const url = `${origin}/${lang}/q/${slug}`;
  const alternates = Object.fromEntries(LANGS.map((l) => [l, `${origin}/${l}/q/${slug}`])) as Record<Lang, string>;
  const date = new Date(search.updated_at).toLocaleDateString(lang, { day: "numeric", month: "long", year: "numeric" });

  const relevant = results.filter((r) => r.classification && r.classification.answer !== "not_addressed");
  const top = [...relevant].sort(byWeight).slice(0, PAGE_EXCERPTS);

  const topHtml = top.length
    ? `<section class="proof" aria-labelledby="top">
    <h2 id="top">${esc(t(lang, "qpage.top"))}&nbsp;<span class="count">${top.length}</span></h2>
    <ol class="papers">${top.map((r) => paperHtml(lang, r)).join("")}</ol>
    ${search.n_relevant > top.length ? `<p class="more-papers">${esc(t(lang, "qpage.more_papers", { relevant: search.n_relevant }))}</p>` : ""}
  </section>`
    : "";

  const description = t(lang, "qpage.description", { headline, certainty, relevant: search.n_relevant });
  const title = t(lang, "qpage.title", { question: search.question });
  const phase = t(lang, search.phase === "exhaustive" ? "qpage.phase_exhaustive" : "qpage.phase_quick");
  const openUrl = `/${lang}/?q=${encodeURIComponent(search.question)}`;

  // Imagen para compartir con el veredicto (una por veredicto e idioma, pregenerada: ver #65)
  const image = `/og/${lang}-${v.label}.png`;
  const index = shouldIndex({ approved: search.approved, hidden: search.hidden, autoIndex, question: search.question, n_relevant: search.n_relevant, certainty: v.certainty });
  return `${headHtml({ lang, title, description, url, origin, alternates, image, index, style: STYLE })}
<body>
${header(lang, slug)}
<main class="col">
  <h1 class="question">${questionHtml(search.question)}</h1>
  <div class="status-line">
    ${search.question_en && search.question_en !== search.question ? `<p class="searched">${esc(t(lang, "qpage.searched_en", { q: search.question_en }))}</p>` : ""}
    <p class="searched">${esc(t(lang, "qpage.analyzed", { phase, date, n: search.n_analyzed, relevant: search.n_relevant }))}</p>
  </div>
  <section class="verdict" aria-labelledby="answer">
    ${verdictHtml(lang, v)}
    ${summaryHtml(lang, summary, results, { health: search.plan.human_focus !== false })}
  </section>
  ${reviewsHtml(lang, results)}
  ${topHtml}
  <div class="cta">
    <a class="btn primary" href="${esc(openUrl)}">${esc(t(lang, "qpage.open"))}</a>
    <a class="btn" href="/${lang}/">${esc(t(lang, "qpage.new"))}</a>
  </div>
  <p class="fine">${esc(t(lang, "how.disclaimer"))}</p>
</main>
${siteFooter(lang)}
</body>
</html>`;
}

/** Página de un slug sin búsqueda guardada: invita a hacerla (404 para buscadores). */
export function renderMissingPage(lang: Lang, origin: string, slug: string): string {
  const question = slug.replace(/-/g, " ");
  const alternates = Object.fromEntries(LANGS.map((l) => [l, `${origin}/${l}/q/${slug}`])) as Record<Lang, string>;
  return `${headHtml({ lang, title: t(lang, "qpage.title", { question }), description: t(lang, "page.sub"), url: `${origin}/${lang}/q/${slug}`, origin, alternates, style: STYLE })}
<body>
${header(lang, slug)}
<main class="col">
  <h1 class="question">${questionHtml(question)}</h1>
  <p class="searched">${esc(t(lang, "qpage.not_found"))}</p>
  <div class="cta"><a class="btn primary" href="/${lang}/?q=${encodeURIComponent(question)}">${esc(t(lang, "qpage.search_now"))}</a></div>
</main>
${siteFooter(lang)}
</body>
</html>`;
}
