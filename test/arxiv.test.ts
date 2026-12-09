import { beforeEach, describe, expect, it } from "vitest";

import { Deduper } from "../src/core/dedupe";
import type { Plan } from "../src/core/models";
import { SearchSession } from "../src/core/pipeline";
import { parseEntry, searchPage, toArxivQuery } from "../src/worker/arxiv";
import { json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

const ARXIV = "https://arxiv.test/api/query";
const entry = (id: string, extra = "") => `<entry>
    <id>http://arxiv.org/abs/${id}v2</id>
    <published>2021-03-04T10:00:00Z</published>
    <title>Dark matter
      halos &amp; galaxies</title>
    <summary>  We study dark matter in galaxies.  </summary>
    <author><name>Ada Lovelace</name></author>
    <author><name>Alan Turing</name></author>
    ${extra}
  </entry>`;
const feed = (entries: string[], total = entries.length) =>
  `<?xml version="1.0"?><feed><opensearch:totalResults xmlns:opensearch="x">${total}</opensearch:totalResults>${entries.join("")}</feed>`;

beforeEach(() => {
  noSleep();
});

describe("arXiv (#57)", () => {
  it("translates our query to arXiv syntax (abstract search, AND/OR, phrases)", () => {
    expect(toArxivQuery('("dark matter" OR wimps) AND (galaxy OR galaxies)')).toBe('(abs:"dark matter" OR abs:wimps) AND (abs:galaxy OR abs:galaxies)');
    expect(toArxivQuery("qubit", false)).toBe("all:qubit");
  });

  it("parses an Atom entry: preprint with the arXiv DOI, or published with the journal DOI", () => {
    const p = parseEntry(entry("2103.01234"))!;
    expect(p).toMatchObject({
      source_id: "ARXIV:2103.01234",
      source: "arxiv",
      title: "Dark matter halos & galaxies",
      abstract: "We study dark matter in galaxies.",
      doi: "10.48550/arxiv.2103.01234",
      year: 2021,
      authors: "Ada Lovelace, Alan Turing",
      publication_types: ["preprint"],
      oa_url: "https://arxiv.org/abs/2103.01234",
    });
    const published = parseEntry(entry("2103.05678", "<arxiv:doi>10.1103/PhysRevD.1</arxiv:doi><arxiv:journal_ref>Phys. Rev. D 1 (2021)</arxiv:journal_ref>"))!;
    expect(published).toMatchObject({ doi: "10.1103/physrevd.1", journal: "Phys. Rev. D 1 (2021)", publication_types: ["journal-article"] });
  });

  it("pages with start/max_results and retries its transient errors", async () => {
    const m = mockFetch({ [ARXIV]: [new Response("", { status: 503 }), new Response(feed([entry("1"), entry("2")], 5))] });
    const page = await searchPage(m.fn, ARXIV, { query: "dark matter", sort: "default", pageSize: 2, titleAbsOnly: true, cursor: "2" });
    expect(page).toMatchObject({ hit_count: 5, next_cursor: "4" });
    expect(page.papers).toHaveLength(2);
    expect(m.calls.at(-1)!.url.searchParams.get("start")).toBe("2");
    expect(m.calls.at(-1)!.url.searchParams.get("search_query")).toBe("abs:dark abs:matter");
  });

  it("the same preprint from OpenAlex (DataCite DOI) is deduplicated", () => {
    const d = new Deduper();
    d.add(parseEntry(entry("2103.01234"))!);
    expect(d.add({ source_id: "OA:W1", title: "Other title", abstract: "a", publication_types: [], doi: "10.48550/arXiv.2103.01234" })).toBeNull();
  });

  it("is only used for physical sciences and other fields", async () => {
    const plan = (field: Plan["field"]): Plan => ({ question: "q", question_en: null, translator: null, queries: ["x"], groups: [], field, human_focus: false, notices: [] });
    for (const [field, expected] of [["physical", true], ["health", false]] as const) {
      const sources: string[] = [];
      const api = {
        ...localApi(mockFetch({}).fn, testEnv()),
        plan: async () => plan(field),
        search: async (r: { source?: string }) => {
          sources.push(r.source ?? "");
          return { papers: [], hit_count: 0, next_cursor: null };
        },
      };
      await new SearchSession(api, { question: "Does dark matter exist?", limit: 5, backend: "fake", sources: ["europepmc", "arxiv"] }).quick();
      expect(sources.includes("arxiv")).toBe(expected);
    }
  });
});

it("the Worker serves arXiv pages", async () => {
  const m = mockFetch({ [ARXIV]: new Response(feed([entry("2103.01234")])) });
  const page = await localApi(m.fn, testEnv({ ARXIV_URL: ARXIV })).search({ query: "dark matter", sort: "default", source: "arxiv" });
  expect(page.papers[0]!.source_id).toBe("ARXIV:2103.01234");
  expect(json).toBeDefined();
});
