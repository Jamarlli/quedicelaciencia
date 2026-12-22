import { describe, expect, it } from "vitest";

import { EXCERPT_MAX, excerpt, isOpenLicense, withPublicAbstract } from "../src/core/excerpt";
import type { Paper } from "../src/core/models";

const LONG =
  "Background: Milk is a source of calcium. Objective: To assess whether milk intake improves bone density in adults. " +
  "Methods: We followed 5,000 adults for ten years and measured bone mineral density every two years with DXA scans. " +
  "Results: Higher milk intake was associated with a 3% higher bone mineral density (95% CI 1-5%) after adjustment. " +
  "Conclusions: Regular milk consumption was associated with modestly higher bone density in adults. Trials are needed.";

describe("abstract excerpt (#21)", () => {
  it("takes the conclusions when the abstract marks them", () => {
    expect(excerpt(LONG)).toBe("Regular milk consumption was associated with modestly higher bone density in adults. Trials are needed.");
  });

  it("without a marker, takes the last sentences that fit", () => {
    const text = LONG.replace("Conclusions: ", "");
    const e = excerpt(text);
    expect(e.length).toBeLessThanOrEqual(EXCERPT_MAX);
    expect(text.endsWith(e)).toBe(true);
  });

  it("decimals such as P < 0.05 do not split a sentence (#76)", () => {
    const text =
      "Postmenopausal women were randomised to milk powder, calcium tablets or placebo, with or without exercise, for two years. ".repeat(2) +
      "Bone density loss was lower (P < 0.05 for all supplementation groups compared with placebo) with similar results at the trochanteric hip site. " +
      "Exercise added a small benefit (P = 0.03 for calcium and exercise compared with calcium alone).";
    const e = excerpt(text);
    expect(e).not.toMatch(/^\d/);
    expect(e).toContain("(P = 0.03 for calcium and exercise");
  });

  it("an objective at the start is not taken for the conclusion; a single huge sentence is cut by word", () => {
    const text = `In conclusion of previous work, we studied X. ${"Word ".repeat(120)}end.`;
    const e = excerpt(text);
    expect(e.length).toBeLessThanOrEqual(EXCERPT_MAX);
    expect(e.endsWith("…")).toBe(true);
    expect(excerpt("Short abstract.")).toBe("Short abstract.");
  });

  it("open licenses allow the full abstract; the rest keep only the excerpt", () => {
    for (const l of ["cc by", "CC-BY-NC-ND", "cc0", "Public Domain", "creative commons attribution"]) expect(isOpenLicense(l), l).toBe(true);
    for (const l of [null, "", "publisher-specific-oa", "implied-oa", "elsevier-specific: oa user license"]) expect(isOpenLicense(l), String(l)).toBe(false);
    const p: Paper = { source_id: "X", title: "T", abstract: LONG, publication_types: [] };
    expect(withPublicAbstract({ ...p, license: "cc by" }).abstract).toBe(LONG);
    const closed = withPublicAbstract(p);
    expect(closed.abstract_is_excerpt).toBe(true);
    expect(closed.abstract.length).toBeLessThanOrEqual(EXCERPT_MAX);
    // Un solo extracto, del texto sin huecos
    const shown = withPublicAbstract({ ...p, abstract: `${LONG} gap gap`, abstract_display: LONG });
    expect(shown.abstract).toBe(closed.abstract);
    expect(shown).not.toHaveProperty("abstract_display");
    expect(withPublicAbstract({ ...p, license: "cc by", abstract_display: LONG }).abstract_display).toBe(LONG);
  });
});
