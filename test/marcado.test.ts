import { describe, expect, it } from "vitest";

import { answerHtml, paperHtml, questionHtml, Q_MARK_SVG, summaryHtml, VERDICT_DOT } from "../src/core/marcado";
import type { PaperResult } from "../src/core/models";

const paper = (id: string, answer: string, extra: Partial<PaperResult["paper"]> = {}): PaperResult => ({
  paper: { source_id: id, title: `Study ${id}`, abstract: "", year: 2014, url: `https://doi.org/10.1/${id}`, publication_types: [], ...extra },
  classification: { relevance: 1, raw_answer: answer, answer_probabilities: {}, answer_confidence: 1, design: "cohort", design_confidence: 1, design_probabilities: {}, humans: 1, answer, uncertain: false, weight: 0.5 },
  error: null,
});

describe("shared markup (#91)", () => {
  it("the verdict dot: red for no and probably not, amber for divided, grey without solid evidence", () => {
    expect(VERDICT_DOT).toEqual({
      yes: "yes", likely_yes: "yes",
      mixed: "partial",
      no_evidence: "inconclusive", insufficient: "inconclusive",
      no_effect: "no", likely_no: "no", no: "no",
    });
  });

  it("the flask is drawn only when the question starts with ¿, and the text is escaped", () => {
    expect(questionHtml("¿La <b>leche</b>?")).toBe(`<span class="sr-only">¿</span>${Q_MARK_SVG}La &lt;b&gt;leche&lt;/b&gt;?`);
    expect(questionHtml("Is milk good?")).toBe("Is milk good?");
    expect(Q_MARK_SVG).toMatch(/^<svg class="q-mark" [^\n]+<\/svg>$/);
  });

  it("the last word and the dot never split", () => {
    expect(answerHtml("Probablemente no", "no")).toBe('Probablemente <span class="nw">no<span class="pt no" aria-hidden="true"></span></span>');
    expect(answerHtml("Sí", "yes")).toBe('<span class="nw">Sí<span class="pt yes" aria-hidden="true"></span></span>');
  });

  it("the summary links each citation to its reference, with the answer dot and the year", () => {
    const s = { text: "Most find no effect [1]. One found an effect [2].", citations: [
      { n: 1, source_id: "a", title: "A & co", year: 2014, url: "https://doi.org/10.1/a" },
      { n: 2, source_id: "b", title: "B", year: null, url: null },
    ] };
    const html = summaryHtml("es", s, [paper("a", "no_effect"), paper("b", "yes")], { health: true });
    expect(html).toContain('effect<a class="cite" href="#r1" title="A &amp; co">1</a>.');
    expect(html).toContain('<li id="r1"><span class="n">1</span><span><a href="https://doi.org/10.1/a" rel="noopener">A &amp; co</a><small><span class="pt no_effect"></span>2014</small></span></li>');
    expect(html).toContain('<li id="r2"><span class="n">2</span><span>B<small><span class="pt yes"></span></small></span></li>');
    expect(html).toContain('<p class="health">');
    expect(summaryHtml("es", null, [], { fallback: "Pocos <datos>" })).toBe('<div class="summary"><p class="plain">Pocos &lt;datos&gt;</p></div>');
  });

  it("a paper: answer, design and year; authors and journal; the excerpt in its language with a link to the source", () => {
    const long = `${"Background sentence about the methods used here. ".repeat(20)}Conclusions: Milk did not reduce fractures.`;
    const html = paperHtml("es", paper("a", "no_effect", { abstract: long, authors: "Taylor LE, Swerdfeger AL, Eslick GD, Smith J, Roe K", journal: "Vaccine", oa_url: "https://oa.test/a" }));
    expect(html).toMatch(/^<li class="paper"><div class="meta"><span class="ans"><span class="pt no_effect"><\/span>Sin efecto significativo<\/span><span>Cohorte<\/span><span class="yr">2014<\/span><\/div>/);
    expect(html).toContain('<p class="src">Taylor LE, Swerdfeger AL, Eslick GD et al. · Vaccine</p>');
    expect(html).toContain('<blockquote lang="en">“Milk did not reduce fractures.”</blockquote>');
    expect(html).toContain('<a class="oa" href="https://oa.test/a" rel="noopener">Leer gratis</a><a href="https://doi.org/10.1/a" rel="noopener">Abstract completo en la fuente</a>');
    expect(paperHtml("es", paper("b", "yes", { abstract: "La leche no mejoró la densidad ósea en los adultos." }))).toContain('<blockquote lang="es">');
    expect(paperHtml("es", paper("c", "yes"))).not.toContain("blockquote");
  });

  it("the excerpt comes from the text to show when there is one (OpenAlex abstracts with gaps)", () => {
    const html = paperHtml("en", paper("a", "yes", { abstract: "The three IGFBPs were in the The in.", abstract_display: "The three IGFBPs differ much." }));
    expect(html).toContain("<blockquote lang=\"en\">“The three IGFBPs differ much.”</blockquote>");
  });
});
