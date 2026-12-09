import { describe, expect, it } from "vitest";

import type { Paper } from "../src/core/models";
import { citationSignal, designSignal, prioritize } from "../src/core/priority";

const paper = (id: string, o: Partial<Paper> = {}): Paper => ({
  source_id: id,
  title: o.title ?? `Paper ${id}`,
  abstract: "a",
  publication_types: o.publication_types ?? [],
  ...o,
});

describe("signals", () => {
  it("recognizes study designs from metadata and title", () => {
    expect(designSignal(paper("a", { publication_types: ["Meta-Analysis"] }))).toBe(1);
    expect(designSignal(paper("b", { title: "Milk and bone: a systematic review" }))).toBe(1);
    expect(designSignal(paper("c", { publication_types: ["Randomized Controlled Trial"] }))).toBe(0.6);
    expect(designSignal(paper("d", { publication_types: ["review"] }))).toBe(0.2);
    expect(designSignal(paper("e", { publication_types: ["Journal Article"] }))).toBe(0);
  });

  it("normalizes citations by age", () => {
    const old = paper("a", { cited_by_count: 1000, year: 1996 }); // ~32 citas/año
    const recent = paper("b", { cited_by_count: 300, year: 2024 }); // 100 citas/año
    expect(citationSignal(recent, 2026)).toBeGreaterThan(citationSignal(old, 2026));
    expect(citationSignal(paper("c"), 2026)).toBe(0);
  });
});

describe("prioritize", () => {
  it("keeps the limit and removes duplicates", () => {
    const a = [paper("1", { doi: "10.1/x" }), paper("2")];
    const b = [paper("9", { doi: "10.1/X" }), paper("3")];
    const out = prioritize([a, b], 10, undefined, 2026);
    expect(out.map((p) => p.source_id)).toEqual(["1", "2", "3"]); // 9 es el mismo paper que 1
    expect(prioritize([a, b], 2, undefined, 2026)).toHaveLength(2);
  });

  it("favors papers ranked high in several lists", () => {
    const shared = paper("shared", { doi: "10.1/s" });
    const a = [paper("a1"), paper("a2"), { ...shared }];
    const b = [paper("b1"), paper("b2"), { ...shared }];
    const out = prioritize([a, b], 6, { rank: 1, design: 0, citations: 0 }, 2026);
    expect(out[0]!.source_id).toBe("shared");
  });

  it("brings systematic reviews forward even if they rank low", () => {
    const list = [
      ...Array.from({ length: 50 }, (_, i) => paper(`p${i}`)),
      paper("ma", { publication_types: ["Systematic Review"] }),
    ];
    const out = prioritize([list], 10, undefined, 2026);
    expect(out.map((p) => p.source_id)).toContain("ma");
  });

  it("with no signals keeps the alternating order", () => {
    const out = prioritize([[paper("a1"), paper("a2")], [paper("b1"), paper("b2")]], 4, { rank: 0, design: 0, citations: 0 }, 2026);
    expect(out.map((p) => p.source_id)).toEqual(["a1", "b1", "a2", "b2"]);
  });
});
