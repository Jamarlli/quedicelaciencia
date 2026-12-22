/**
 * Marcado común de la portada (src/client/main.ts), la página de cada pregunta (src/worker/page.ts)
 * y las imágenes para compartir: plantillas de texto, sin coste de CPU apreciable (#91).
 */

import { excerpt } from "./excerpt";
import { DICTIONARIES, type I18nKey, type Lang, pctText, t } from "./i18n";
import { looksSpanish } from "./language";
import type { PaperResult, Verdict, VerdictLabel } from "./models";
import type { PlainSummary } from "./summary";

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Etiqueta de una clave dinámica (respuesta, diseño, certeza…); si faltara, la clave cruda. */
export const label = (lang: Lang, kind: string, key: string) => {
  const k = `${kind}.${key}` as I18nKey;
  return k in DICTIONARIES[lang] ? t(lang, k) : key;
};

/** El ¿ del logo (un matraz con el punto verde), para escribirlo dentro del texto. */
export const Q_MARK_SVG =
  '<svg class="q-mark" viewBox="34 14 188 230" aria-hidden="true"><rect class="dot" x="107" y="14" width="42" height="42" rx="6"/><path class="flask" d="M116 78A4 4 0 0 0 112 82L112 110.25A10 10 0 0 1 110.37 115.72L36.53 228.52A10 10 0 0 0 44.9 244L211.1 244A10 10 0 0 0 219.47 228.52L187.87 180.26A6 6 0 0 0 179.57 178.52L162.83 189.48A6 6 0 0 0 161.1 197.78L165.34 204.26A5 5 0 0 1 161.16 212L94.84 212A5 5 0 0 1 90.66 204.26L144 122.77L144 82A4 4 0 0 0 140 78Z"/></svg>';

/** Una pregunta que empieza por «¿» lo pinta con el matraz; el «¿» queda para los lectores de pantalla. */
export function questionHtml(q: string): string {
  return q.startsWith("¿") ? `<span class="sr-only">¿</span>${Q_MARK_SVG}${esc(q.slice(1))}` : esc(q);
}

export type Dot = "yes" | "no" | "partial" | "inconclusive";

/** Color del punto de cada veredicto. */
export const VERDICT_DOT: Record<VerdictLabel, Dot> = {
  yes: "yes",
  likely_yes: "yes",
  mixed: "partial",
  no_evidence: "inconclusive",
  insufficient: "inconclusive",
  no_effect: "no",
  likely_no: "no",
  no: "no",
};

export const CERTAINTY_LEVEL: Record<string, number> = { "muy baja": 1, baja: 2, moderada: 3, alta: 4 };

/** Cuatro cuadraditos, los `on` primeros encendidos. */
export const pipsHtml = (on: number) => `<span class="pips" aria-hidden="true">${[1, 2, 3, 4].map((i) => (i <= on ? '<i class="on"></i>' : "<i></i>")).join("")}</span>`;

/** La respuesta con su punto: la última palabra y el punto no se separan nunca. */
export function answerHtml(text: string, dot: string): string {
  const i = text.lastIndexOf(" ");
  return `${esc(text.slice(0, i + 1))}<span class="nw">${esc(text.slice(i + 1))}<span class="pt ${dot}" aria-hidden="true"></span></span>`;
}

/** Texto con `{pct}` en negrita. */
const withPct = (lang: Lang, key: I18nKey, x: number) => esc(t(lang, key, { pct: "{pct}" })).replace("{pct}", `<b>${pctText(lang, x)}</b>`);

/** Respuesta, porqué, certeza y reparto de la evidencia. */
export function verdictHtml(lang: Lang, v: Verdict): string {
  const why = `headline_why.${v.label}` as I18nKey;
  const shares = (
    [
      ["yes", v.shares.support, "verdict.support"],
      ["no", v.shares.against, "verdict.against"],
      ["inconclusive", v.shares.neutral, "verdict.neutral"],
    ] as const
  ).filter(([, x]) => x > 0);
  const weight = shares.length
    ? `<div class="weight"><div class="vbar" role="img" aria-label="${esc(shares.map(([, x, k]) => t(lang, k, { pct: pctText(lang, x) })).join(", "))}">${shares
        .map(([c, x]) => `<span class="seg ${c}" style="width:${(100 * x).toFixed(1)}%"></span>`)
        .join("")}</div><div class="vlegend">${shares.map(([c, x, k]) => `<span><span class="pt ${c}"></span>${withPct(lang, k, x)}</span>`).join("")}</div></div>`
    : "";
  return `<h2 class="answer" id="answer"><span class="sr-only">${esc(t(lang, "verdict.kicker"))}: </span>${answerHtml(t(lang, `headline_short.${v.label}` as I18nKey), VERDICT_DOT[v.label])}</h2>
${why in DICTIONARIES[lang] ? `<p class="because">${esc(t(lang, why))}</p>` : ""}
<div class="certainty">${pipsHtml(CERTAINTY_LEVEL[v.certainty] ?? 1)}<span>${esc(t(lang, "verdict.certainty"))} <b>${esc(label(lang, "certainty", v.certainty))}</b></span></div>
${weight}`;
}

const ext = (newTab?: boolean) => (newTab ? ' target="_blank" rel="noopener"' : ' rel="noopener"');

/**
 * Resumen en lenguaje llano: cada [n] es un número que lleva a su referencia, y cada referencia
 * enlaza al paper con el punto de su respuesta. Sin resumen, `fallback` en su lugar.
 */
export function summaryHtml(lang: Lang, s: PlainSummary | null, results: PaperResult[], o: { health?: boolean; newTab?: boolean; fallback?: string } = {}): string {
  const answers = new Map(results.map((r) => [r.paper.source_id, r.classification?.answer]));
  const text = s
    ? esc(s.text).replace(/\s?\[(\d+)\]/g, (m, n: string) => {
        const c = s.citations.find((x) => x.n === Number(n));
        return c ? `<a class="cite" href="#r${n}" title="${esc(c.title)}">${n}</a>` : m;
      })
    : esc(o.fallback ?? "");
  const refs = s?.citations.length
    ? `<ol class="refs">${s.citations
        .map((c) => {
          const title = c.url ? `<a href="${esc(c.url)}"${ext(o.newTab)}>${esc(c.title)}</a>` : esc(c.title);
          const answer = answers.get(c.source_id);
          const small = answer || c.year ? `<small>${answer ? `<span class="pt ${answer}"></span>` : ""}${esc(c.year ?? "")}</small>` : "";
          return `<li id="r${c.n}"><span class="n">${c.n}</span><span>${title}${small}</span></li>`;
        })
        .join("")}</ol>`
    : "";
  return `<div class="summary">${text ? `<p class="plain">${text}</p>` : ""}${refs}${o.health ? `<p class="health">${esc(t(lang, "disclaimer.health"))}</p>` : ""}</div>`;
}

const MAX_REVIEWS = 6;

/** Revisiones sistemáticas que responden, hasta 6, con su punto y su año. Sin ninguna, nada: el resumen ya lo dice. */
export function reviewsHtml(lang: Lang, results: PaperResult[], o: { newTab?: boolean } = {}): string {
  const all = results.filter((r) => r.classification?.design === "meta_analysis" && r.classification.answer !== "not_addressed");
  if (!all.length) return "";
  const shown = all.slice(0, MAX_REVIEWS);
  const lede = `${esc(t(lang, "reviews.lede"))}${all.length > shown.length ? ` ${esc(t(lang, "reviews.shown", { shown: shown.length, total: all.length }))}` : ""}`;
  const items = shown
    .map((r) => {
      const answer = r.classification!.answer;
      const title = r.paper.url ? `<a href="${esc(r.paper.url)}"${ext(o.newTab)}>${esc(r.paper.title)}</a>` : `<span>${esc(r.paper.title)}</span>`;
      return `<li><span class="yr"><span class="pt ${answer}" title="${esc(label(lang, "answer", answer))}"></span>${esc(r.paper.year ?? "")}</span>${title}</li>`;
    })
    .join("");
  return `<section class="proof" aria-labelledby="rev">
    <h2 id="rev">${esc(t(lang, "reviews.title"))}&nbsp;<span class="count">${shown.length}</span></h2>
    <p class="lede">${lede}</p>
    <ul class="reviews">${items}</ul>
  </section>`;
}

/** «Taylor LE, Swerdfeger AL, Eslick GD · Vaccine»: hasta 4 autores y la revista. */
function sourceLine(authors: string | null | undefined, journal: string | null | undefined): string {
  const names = (authors ?? "").split(/,\s*/).filter(Boolean);
  const who = names.length > 4 ? `${names.slice(0, 3).join(", ")} et al.` : names.join(", ");
  return [who, journal ?? ""].filter(Boolean).map(esc).join(" · ");
}

/**
 * Un estudio: respuesta, diseño y año a la izquierda; título, autores y revista, extracto del
 * abstract y enlaces a la derecha. Los huecos de `o` son lo que añade la portada.
 */
export function paperHtml(lang: Lang, r: PaperResult, o: { metaExtra?: string; srcExtra?: string; abstractHtml?: string; actsExtra?: string; newTab?: boolean } = {}): string {
  const p = r.paper;
  const c = r.classification;
  const ans = c ? `<span class="pt ${c.answer}"></span>${esc(label(lang, "answer", c.answer))}` : `<span class="pt no"></span>${esc(t(lang, "row.error"))}`;
  const meta = `<span class="ans">${ans}</span>${c ? `<span>${esc(label(lang, "design", c.design))}</span>` : ""}${p.year ? `<span class="yr">${esc(p.year)}</span>` : ""}${o.metaExtra ?? ""}`;
  const title = p.url ? `<a class="title" href="${esc(p.url)}"${ext(o.newTab)}>${esc(p.title)}</a>` : `<span class="title">${esc(p.title)}</span>`;
  const src = [c ? sourceLine(p.authors, p.journal) : esc(r.error), o.srcExtra ?? ""].filter(Boolean).join(" · ");
  const shown = p.abstract_display || p.abstract;
  const ex = shown ? excerpt(shown) : "";
  const quote = ex ? `<blockquote lang="${looksSpanish(ex) ? "es" : "en"}">“${esc(ex)}”</blockquote>` : "";
  const read = t(lang, "row.read_source");
  const acts = [
    p.oa_url ? `<a class="oa" href="${esc(p.oa_url)}"${ext(o.newTab)}>${esc(t(lang, "row.free"))}</a>` : "",
    quote && p.url ? `<a href="${esc(p.url)}"${ext(o.newTab)}>${esc(read[0]!.toUpperCase() + read.slice(1))}</a>` : "",
    o.actsExtra ?? "",
  ].join("");
  return `<li class="paper"><div class="meta">${meta}</div><div class="body">${title}${src ? `<p class="src">${src}</p>` : ""}${quote}${o.abstractHtml ?? ""}${acts ? `<div class="acts">${acts}</div>` : ""}</div></li>`;
}
