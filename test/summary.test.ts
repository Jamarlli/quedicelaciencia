import { describe, expect, it } from "vitest";

import { assess, paperWeight } from "../src/core/evidence";
import type { Classification, PaperResult } from "../src/core/models";
import { plainSummary } from "../src/core/summary";

const cls = (answer: string, design = "cohort", humans = 1): Classification => {
  const c: Classification = {
    relevance: 1, raw_answer: answer, answer_probabilities: {}, answer_confidence: 1,
    design, design_confidence: 1, design_probabilities: { [design]: 1 }, humans, answer, uncertain: false, weight: 0,
  };
  c.weight = paperWeight(c);
  return c;
};
let id = 0;
const res = (answer: string, design = "cohort", year = 2020, title = `Study number ${++id} about milk and bones`, humans = 1): PaperResult => ({
  paper: { source_id: `X:${++id}`, title, abstract: "a", publication_types: [], year, url: `https://doi.org/10.1/${id}` },
  classification: cls(answer, design, humans),
  error: null,
});
const summary = (rs: PaperResult[], lang: "es" | "en" = "es", humanFocus = true) => plainSummary(assess(rs), rs, lang, humanFocus)!;

describe("plain-language summary", () => {
  it("opens with the verdict, gives the shares and cites the strongest studies on the winning side", () => {
    const rs = [
      res("yes", "meta_analysis", 2019), res("yes", "rct", 2015),
      ...Array(8).fill(0).map(() => res("yes")), res("no_effect", "meta_analysis", 2005),
    ];
    const s = summary(rs);
    expect(s.text).toMatch(/^La mayoría de la evidencia respalda que sí\./);
    expect(s.text).toContain("11 estudios relevantes, 2 revisiones sistemáticas");
    expect(s.text).toContain("una revisión sistemática de 2019 [1] y un ensayo aleatorizado de 2015 [2]");
    expect(s.text).toContain("En sentido contrario, una revisión sistemática de 2005 no encontró efecto [3]");
    expect(s.citations.map((c) => c.year)).toEqual([2019, 2015, 2005]);
    expect(s.citations[0]!.url).toBe(rs[0]!.paper.url);
  });

  it("groups two studies of the same design and skips the same work published twice", () => {
    const rs = [
      res("no_effect", "meta_analysis", 2014, "Vaccines are not associated with autism"),
      res("no_effect", "meta_analysis", 2014, "Vaccines are not associated with autism: an evidence-based meta-analysis"),
      res("no_effect", "meta_analysis", 2012, "Thimerosal exposure and autism"),
      ...Array(6).fill(0).map(() => res("no_effect")),
    ];
    const s = summary(rs);
    expect(s.text).toMatch(/^La mayoría de los estudios no encuentran efecto\./);
    expect(s.text).toContain("dos revisiones sistemáticas (2014 [1] y 2012 [2])");
    expect(s.citations).toHaveLength(2);
  });

  it("a split verdict cites the strongest study of each side", () => {
    const rs = [res("yes", "rct", 2010), ...Array(5).fill(0).map(() => res("yes")), res("no", "rct", 2011), ...Array(5).fill(0).map(() => res("no"))];
    const s = summary(rs);
    expect(s.text).toMatch(/^Los estudios no se ponen de acuerdo\./);
    expect(s.text).toContain("A favor, el estudio de más peso es un ensayo aleatorizado de 2010 [1]");
    expect(s.text).toContain("En sentido contrario, un ensayo aleatorizado de 2011 encontró el efecto contrario [2]");
  });

  it("adds nuances: partial results, animal evidence, no reviews", () => {
    const rs = [...Array(6).fill(0).map(() => res("partial")), ...Array(6).fill(0).map(() => res("yes", "animal_in_vitro", 2020, `Mice study ${++id}`, 0))];
    const s = summary(rs);
    expect(s.text).toContain("solo encuentran el efecto en algunos grupos");
    expect(s.text).toContain("estudios de laboratorio o en animales");
    expect(s.text).toContain("No hay revisiones sistemáticas");
    // Fuera de salud, los estudios no humanos no son un matiz
    expect(summary(rs, "es", false).text).not.toContain("laboratorio o en animales, que");
  });

  it("insufficient evidence says so and cites nothing", () => {
    const rs = [res("yes"), res("not_addressed")];
    const s = summary(rs);
    expect(assess(rs).label).toBe("insufficient");
    expect(s.citations).toEqual([]);
    expect(s.text).toMatch(/muy pocos estudios/);
  });

  it("has an English version", () => {
    const s = summary([res("yes", "meta_analysis", 2019), ...Array(9).fill(0).map(() => res("yes"))], "en");
    expect(s.text).toMatch(/^Most of the evidence supports yes\. Weighting each study by its quality, 100% of the evidence supports the claim/);
    expect(s.text).toContain("The conclusion rests mainly on a systematic review from 2019 [1]");
  });

  it("no verdict, no summary", () => {
    expect(plainSummary(null, [])).toBeNull();
  });
});
