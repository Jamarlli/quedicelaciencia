import { beforeEach, describe, expect, it } from "vitest";

import { mergeInto } from "../src/core/dedupe";
import type { Paper } from "../src/core/models";
import { RETRACTED_TYPE, isRetracted } from "../src/core/reliability";
import { parseResult } from "../src/worker/europepmc";
import { lookupDois, parseWork } from "../src/worker/openalex";
import { type Call, OA, json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

beforeEach(() => {
  noSleep();
});

describe("open access link (#56)", () => {
  it("Europe PMC: its open-access full text, or a free link", () => {
    const base = { id: "1", source: "MED", title: "T", abstractText: "a" };
    expect(parseResult({ ...base, isOpenAccess: "Y", pmcid: "PMC123" })!.oa_url).toBe("https://europepmc.org/article/PMC/PMC123");
    expect(
      parseResult({ ...base, fullTextUrlList: { fullTextUrl: [{ availability: "Subscription required", url: "https://paywall" }, { availability: "Free", documentStyle: "pdf", url: "https://free.pdf" }] } })!.oa_url,
    ).toBe("https://free.pdf");
    expect(parseResult(base)!.oa_url).toBeNull();
  });

  it("OpenAlex: open_access.oa_url (Unpaywall data)", () => {
    const w = parseWork({ id: "https://openalex.org/W1", title: "T", abstract_inverted_index: { Hi: [0] }, open_access: { oa_url: "https://oa.example/x" } })!;
    expect(w.oa_url).toBe("https://oa.example/x");
  });

  it("deduplication keeps the link from any source", () => {
    const a: Paper = { source_id: "A", title: "T", abstract: "a", publication_types: [] };
    mergeInto(a, { source_id: "B", title: "T", abstract: "a", publication_types: [], oa_url: "https://free" });
    expect(a.oa_url).toBe("https://free");
  });
});

describe("DOI lookup in OpenAlex: open access and retractions", () => {
  it("one cheap call per 50 DOIs (filter without text)", async () => {
    const m = mockFetch({
      [OA]: json({ results: [{ doi: "https://doi.org/10.1/A", is_retracted: true, open_access: { oa_url: null } }, { doi: "https://doi.org/10.1/b", is_retracted: false, open_access: { oa_url: "https://free/b" } }] }),
    });
    const info = await lookupDois(m.fn, OA, "key", ["10.1/a", "https://doi.org/10.1/B", ...Array.from({ length: 60 }, (_, i) => `10.2/${i}`)]);
    expect(info.get("10.1/a")).toEqual({ oa_url: null, retracted: true });
    expect(info.get("10.1/b")).toEqual({ oa_url: "https://free/b", retracted: false });
    expect(m.calls).toHaveLength(2);
    expect(m.calls[0]!.url.searchParams.get("filter")).toMatch(/^doi:10\.1\/a\|10\.1\/b\|/);
    expect(m.calls[0]!.url.searchParams.has("search")).toBe(false);
  });

  it("/api/classify marks retracted papers and adds the free link for papers not from OpenAlex", async () => {
    const m = mockFetch({
      [OA]: (call: Call) => {
        expect(call.url.searchParams.get("filter")).toBe("doi:10.9/x");
        return json({ results: [{ doi: "https://doi.org/10.9/x", is_retracted: true, open_access: { oa_url: "https://free/x" } }] });
      },
    });
    const api = localApi(m.fn, testEnv({ OPENALEX_API_KEY: "key" }));
    const paper = { source_id: "MED:9", source: "europepmc" as const, doi: "10.9/x", title: "T", abstract: "a", publication_types: ["Journal Article"] };
    const fromOpenAlex = { source_id: "OA:W1", source: "openalex" as const, doi: "10.9/y", title: "U", abstract: "b", publication_types: [] };
    const { results } = await api.classify({ question: "Does x cause y?", papers: [paper, fromOpenAlex] });
    expect(isRetracted(results[0]!.paper)).toBe(true);
    expect(results[0]!.paper.publication_types).toContain(RETRACTED_TYPE);
    expect(results[0]!.paper.oa_url).toBe("https://free/x");
    // Los de OpenAlex ya traen esos datos: no se vuelven a pedir
    expect(results[1]!.paper.oa_url).toBeUndefined();
    expect(m.calls).toHaveLength(1);
  });

  it("if OpenAlex fails, classification goes on without those data", async () => {
    const m = mockFetch({ [OA]: new Response("", { status: 500 }) });
    const api = localApi(m.fn, testEnv({ OPENALEX_API_KEY: "key" }));
    const { results } = await api.classify({ question: "Does x cause y?", papers: [{ source_id: "MED:9", doi: "10.9/x", title: "T", abstract: "a", publication_types: [] }] });
    expect(results[0]!.classification).not.toBeNull();
  });
});
