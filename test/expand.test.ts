import { beforeEach, describe, expect, it } from "vitest";

import type { PaperResult } from "../src/core/models";
import { SearchSession, addToGroups, frequentTopics } from "../src/core/pipeline";
import { extractTerms, groupClause, queriesFromGroups } from "../src/core/query";
import { getSettings } from "../src/worker/config";
import { JevBackend } from "../src/worker/decision/jev";
import { assignTopics, buildGroups } from "../src/worker/expand";
import { meshLookup, meshSynonyms, wikidataAliases } from "../src/worker/thesaurus";
import { type Call, EPMC, JEV, json, localApi, mockFetch, noSleep, testEnv } from "./helpers";

const EUTILS = "https://eutils.test";
const WIKI = "https://wiki.test/api.php";

beforeEach(() => {
  noSleep();
});

describe("query terms and groups", () => {
  it("drops words that describe the question, not the topic", () => {
    expect(extractTerms("Do screens before bed worsen sleep in children?")).toEqual(["screens", "bed", "sleep", "children"]);
  });

  it("builds OR clauses with variants and quoted phrases", () => {
    expect(groupClause({ concept: "milk", synonyms: ["dairy", "dairy products"] })).toBe(
      '(milk OR milks OR dairy OR dairies OR "dairy products")',
    );
    expect(groupClause({ concept: '"intermittent fasting"', synonyms: [] })).toBe('"intermittent fasting"');
    expect(queriesFromGroups([{ concept: "coffee", synonyms: [] }, { concept: "heart", synonyms: ["cardiac"] }, { concept: "women", synonyms: [] }])).toEqual([
      "(coffee OR coffees) AND (heart OR hearts OR cardiac OR cardiacs) AND (woman OR women)",
      "(coffee OR coffees) AND (heart OR hearts OR cardiac OR cardiacs)",
    ]);
  });
});

describe("thesauri", () => {
  it("MeSH: picks the descriptor that matches exactly and drops inverted forms", async () => {
    const m = mockFetch({
      [`${EUTILS}/esearch.fcgi`]: json({ esearchresult: { idlist: ["1", "2"] } }),
      [`${EUTILS}/esummary.fcgi`]: json({
        result: {
          "1": { ds_meshterms: ["Milk, Human", "Human Milk", "Breast Milk"] },
          "2": { ds_meshterms: ["Autistic Disorder", "Autism", "Disorder, Autistic", "Autism and Autistic Traits", "Infantile Autism"] },
        },
      }),
    });
    expect(await meshSynonyms(m.fn, EUTILS, "autism")).toEqual(["Autistic Disorder", "Infantile Autism"]);
    expect(m.calls[0]!.url.searchParams.get("term")).toBe("autism[MeSH Terms]");
    const none = mockFetch({ [`${EUTILS}/esearch.fcgi`]: json({ esearchresult: { idlist: [] } }) });
    expect(await meshSynonyms(none.fn, EUTILS, "homework")).toEqual([]);
  });

  it("MeSH: parent descriptors as broader terms, retrying NCBI's 429s", async () => {
    let throttled = 1;
    const m = mockFetch({
      [`${EUTILS}/esearch.fcgi`]: () => (throttled-- > 0 ? new Response("", { status: 429 }) : json({ esearchresult: { idlist: ["8892"] } })),
      [`${EUTILS}/esummary.fcgi`]: (call) =>
        call.url.searchParams.get("id") === "8892"
          ? json({ result: { "8892": { ds_meshterms: ["Milk", "Cow Milk"], ds_idxlinks: [{ parent: 1628 }, { parent: 3611 }, { parent: 1628 }, { parent: 5441 }] } } })
          : json({ result: { "1628": { ds_meshterms: ["Beverages"] }, "3611": { ds_meshterms: ["Dairy Products", "Dairy Product"] }, "5441": { ds_meshterms: ["Fluids and Secretions"] } } }),
    });
    expect(await meshLookup(m.fn, EUTILS, "milk")).toEqual({ synonyms: ["Cow Milk"], broader: ["Beverages", "Dairy Products"], ambiguous: [] });
    expect(m.calls.at(-1)!.url.searchParams.get("id")).toBe("1628,3611,5441");
  });

  it("MeSH: a term that maps to a single descriptor gives its name, and flags ambiguous variants", async () => {
    // "colds" → solo Common Cold; "cold" → Common Cold y Cold Temperature
    const ids: Record<string, string[]> = { "colds[MeSH Terms]": ["3139"], "cold[MeSH Terms]": ["3139", "3080"] };
    const m = mockFetch({
      [`${EUTILS}/esearch.fcgi`]: (call) => json({ esearchresult: { idlist: ids[call.url.searchParams.get("term")!] ?? [] } }),
      [`${EUTILS}/esummary.fcgi`]: json({ result: { "3139": { ds_meshterms: ["Common Cold", "Colds, Common", "Common Colds"] } } }),
    });
    expect(await meshLookup(m.fn, EUTILS, "colds")).toEqual({
      synonyms: ["Common Cold", "Common Colds"], broader: [], specific: "Common Cold", ambiguous: ["cold"],
    });
    // Varios descriptores sin coincidencia exacta: nada
    const two = mockFetch({
      [`${EUTILS}/esearch.fcgi`]: json({ esearchresult: { idlist: ["1", "2"] } }),
      [`${EUTILS}/esummary.fcgi`]: json({ result: { "1": { ds_meshterms: ["Tobacco Products"] }, "2": { ds_meshterms: ["Nicotiana"] } } }),
    });
    expect(await meshLookup(two.fn, EUTILS, "tobacco")).toEqual({ synonyms: [], broader: [], ambiguous: [] });
  });

  it("Wikidata: only an entity whose label matches, without short acronyms", async () => {
    const m = mockFetch({
      [`${WIKI}?action=wbsearchentities`]: json({ search: [{ id: "Q1", label: "intermittent fasting" }] }),
      [`${WIKI}?action=wbgetentities`]: json({ entities: { Q1: { aliases: { en: [{ value: "IF" }, { value: "time-restricted eating" }, { value: "Journal of Fasting" }] } } } }),
    });
    expect(await wikidataAliases(m.fn, WIKI, "intermittent fasting")).toEqual(["time-restricted eating"]);
    const other = mockFetch({ [`${WIKI}?action=wbsearchentities`]: json({ search: [{ id: "Q2", label: "Homework (album)" }] }) });
    expect(await wikidataAliases(other.fn, WIKI, "homework")).toEqual([]);
  });

  it("thesaurus failures give no synonyms instead of errors", async () => {
    const m = mockFetch({ [EUTILS]: new TypeError("down"), [WIKI]: new Response("", { status: 500 }) });
    expect(await meshSynonyms(m.fn, EUTILS, "milk")).toEqual([]);
    expect(await wikidataAliases(m.fn, WIKI, "milk")).toEqual([]);
  });
});

// Jev simulado: acepta los candidatos cuyo texto contiene alguna palabra de la lista
const jevAccepting = (words: string[]) => (call: Call) => {
  const questions = (call.body as { questions: Record<string, { instructions: string }> }).questions;
  const answers = Object.fromEntries(
    Object.entries(questions).map(([k, q]) => {
      const text = /"([^"]+)"/.exec(q.instructions)?.[1] ?? "";
      return [k, { noul: words.some((w) => text.includes(w)) ? 0.95 : 0.1 }];
    }),
  );
  return json({ answers });
};

describe("buildGroups", () => {
  const settings = getSettings({ ...testEnv(), EXPAND_QUERY: "true", EUTILS_URL: EUTILS, WIKIDATA_URL: WIKI });

  it("detects phrases and keeps only the synonyms Jev accepts", async () => {
    const m = mockFetch({
      [`${WIKI}?action=wbsearchentities`]: (call) => {
        const term = call.url.searchParams.get("search")!;
        return json({ search: term === "intermittent fasting" ? [{ id: "Q1", label: "intermittent fasting" }] : [] });
      },
      [`${WIKI}?action=wbgetentities`]: json({ entities: { Q1: { aliases: { en: [{ value: "time-restricted eating" }, { value: "periodic fasting diet" }, { value: "intermittent fastings" }] } } } }),
      [`${EUTILS}/esearch.fcgi`]: json({ esearchresult: { idlist: [] } }),
      [JEV]: jevAccepting(["time-restricted"]),
    });
    const model = new JevBackend({ apiKey: "k", url: JEV, fetchFn: m.fn });
    const groups = await buildGroups(m.fn, settings, model, "Does intermittent fasting help you lose weight?", ["intermittent", "fasting", "weight"]);
    expect(groups).toEqual([
      { concept: "intermittent fasting", synonyms: ["time-restricted eating"] },
      { concept: "weight", synonyms: [] },
    ]);
  });

  it("adds broader MeSH terms that Jev accepts with their own question, and their head word", async () => {
    const m = mockFetch({
      [`${WIKI}`]: json({ search: [] }),
      [`${EUTILS}/esearch.fcgi`]: (call) => json({ esearchresult: { idlist: call.url.searchParams.get("term")!.startsWith("milk") ? ["1"] : [] } }),
      [`${EUTILS}/esummary.fcgi`]: (call) =>
        call.url.searchParams.get("id") === "1"
          ? json({ result: { "1": { ds_meshterms: ["Milk", "Cow Milk"], ds_idxlinks: [{ parent: 2 }, { parent: 3 }] } } })
          : json({ result: { "2": { ds_meshterms: ["Beverages"] }, "3": { ds_meshterms: ["Dairy Products"] } } }),
      [JEV]: jevAccepting(["cow", "dairy"]),
    });
    const model = new JevBackend({ apiKey: "k", url: JEV, fetchFn: m.fn });
    const groups = await buildGroups(m.fn, settings, model, "Is milk good for bones?", ["milk", "bones"]);
    expect(groups[0]).toEqual({ concept: "milk", synonyms: ["cow milk", "dairy products", "dairy"] });
    const asked = Object.values((m.calls.find((c) => c.url.href.startsWith(JEV))!.body as { questions: Record<string, { instructions: string }> }).questions);
    expect(asked.map((q) => /"([^"]+)"/.exec(q.instructions)![1])).toEqual(["cow milk", "beverages", "dairy products"]);
    expect(asked[1]!.instructions).toContain("systematic review");
  });

  it("drops an ambiguous variant once Jev accepts the specific name", async () => {
    const ids: Record<string, string[]> = { "colds[MeSH Terms]": ["3139"], "cold[MeSH Terms]": ["3139", "3080"] };
    const fetchFor = (accept: string[]) =>
      mockFetch({
        [`${WIKI}`]: json({ search: [] }),
        [`${EUTILS}/esearch.fcgi`]: (call) => json({ esearchresult: { idlist: ids[call.url.searchParams.get("term")!] ?? [] } }),
        [`${EUTILS}/esummary.fcgi`]: json({ result: { "3139": { ds_meshterms: ["Common Cold", "Common Colds"] } } }),
        [JEV]: jevAccepting(accept),
      });
    const q = "Does vitamin C prevent colds?";
    const m = fetchFor(["common"]);
    const [group] = await buildGroups(m.fn, settings, new JevBackend({ apiKey: "k", url: JEV, fetchFn: m.fn }), q, ["colds"]);
    expect(group).toEqual({ concept: "colds", synonyms: ["common cold", "common colds"], exclude: ["cold"] });
    expect(groupClause(group!)).toBe('(colds OR "common cold" OR "common colds")');
    // Si Jev no acepta el nombre específico, se mantiene la variante
    const r = fetchFor([]);
    expect(await buildGroups(r.fn, settings, new JevBackend({ apiKey: "k", url: JEV, fetchFn: r.fn }), q, ["colds"])).toEqual([
      { concept: "colds", synonyms: [] },
    ]);
  });

  it("without a model or when disabled, uses the plain terms", async () => {
    const m = mockFetch({});
    expect(await buildGroups(m.fn, settings, null, "q", ["milk", "bone"])).toEqual([
      { concept: "milk", synonyms: [] },
      { concept: "bone", synonyms: [] },
    ]);
    expect(m.calls).toHaveLength(0);
  });

  it("/api/plan reports the synonyms and the groups", async () => {
    const m = mockFetch({
      [`${WIKI}`]: json({ search: [] }),
      [`${EUTILS}/esearch.fcgi`]: (call) => json({ esearchresult: { idlist: call.url.searchParams.get("term")!.startsWith("milk") ? ["1"] : [] } }),
      [`${EUTILS}/esummary.fcgi`]: json({ result: { "1": { ds_meshterms: ["Milk", "Dairy Milk", "Cow Milk"] } } }),
      [JEV]: jevAccepting(["cow"]),
    });
    const env = testEnv({ EXPAND_QUERY: "true", EUTILS_URL: EUTILS, WIKIDATA_URL: WIKI, PAPERJEV_BACKEND: "jev", TYPESAFE_API_KEY: "k" });
    const plan = await localApi(m.fn, env).plan({ question: "Is milk good for bones?" });
    expect(plan.groups).toEqual(['(milk OR milks OR "cow milk")', "(bone OR bones)"]);
    expect(plan.queries[0]).toBe('(milk OR milks OR "cow milk") AND (bone OR bones)');
    expect(plan.notices.some((n) => n.startsWith("Sinónimos añadidos: milk → cow milk"))).toBe(true);
  });
});

// ---- pseudo-relevance feedback en la exhaustiva

const result = (id: string, keywords: string[], relevant = true): PaperResult => ({
  paper: { source_id: id, title: `Paper ${id}`, abstract: "a", publication_types: [], keywords },
  classification: relevant
    ? { relevance: 0.9, raw_answer: "yes", answer_probabilities: {}, answer_confidence: 0.9, design: "rct", design_confidence: 1, design_probabilities: {}, humans: 1, answer: "yes", uncertain: false, weight: 0.5 }
    : null,
  error: null,
});

// Jev simulado para asignar temas a conceptos: {tema: índice de grupo}; el resto, «none»
const jevAssigning = (map: Record<string, number>, veto: string[] = []) => (call: Call) => {
  const questions = (call.body as { questions: Record<string, { instructions: string }> }).questions;
  const answers = Object.fromEntries(
    Object.entries(questions).map(([k, q]) => {
      const topic = /"([^"]+)"/.exec(q.instructions)?.[1] ?? "";
      const g = map[topic];
      const none = g === undefined || (k.startsWith("k") && veto.includes(topic));
      const choice = none ? "none" : `c${g}`;
      return [k, { choice, probabilities: { [choice]: 0.95 }, confidence: 0.9 }];
    }),
  );
  return json({ answers });
};

describe("topics assigned to the question's concepts", () => {
  it("adds each topic inside its concept's group, un-inverting MeSH forms", () => {
    const groups = ["(sugar OR sugars)", "(hyperactivity OR hyperactive)", "(child OR children)"];
    expect(addToGroups(groups, [{ topic: "adhd", group: 1 }, { topic: "attention deficit disorder with hyperactivity", group: 1 }, { topic: "sucrose", group: 0 }])).toBe(
      '(sugar OR sugars OR sucrose OR sucroses) AND (hyperactivity OR hyperactive OR adhd OR adhds OR "attention deficit disorder with hyperactivity") AND (child OR children)',
    );
    expect(addToGroups(['"dark chocolate"', "(blood pressure)"], [{ topic: "cacao", group: 0 }])).toBe('("dark chocolate" OR cacao OR cacaos) AND (blood pressure)');
    expect(addToGroups(["(milk)", "(bone)"], [{ topic: "calcium, dietary", group: 0 }])).toBe('(milk OR "dietary calcium") AND (bone)');
    expect(addToGroups(["(milk)"], [])).toBeNull();
    // Los términos de entrada MeSH del tema entran en el mismo grupo
    expect(addToGroups(["(sugar)", "(hyperactivity)"], [{ topic: "adhd", group: 1, synonyms: ["attention deficit disorder"] }])).toBe(
      '(sugar) AND (hyperactivity OR adhd OR adhds OR "attention deficit disorder")',
    );
  });

  it("MeSH synonyms put singular/plural duplicates last so the distinct ones fit", async () => {
    const terms = ["ADHD Syndrome", "Hyperkinetic Disorder", "Hyperkinetic Disorders", "Attention Disorder", "Attention Disorders", "ADDH",
      "Deficit Disorder", "Deficit Disorders", "Minimal Brain Dysfunction", "Hyperkinetic Syndrome", "Attention Deficit Disorder"];
    const m = mockFetch({
      [`${EUTILS}/esearch.fcgi`]: json({ esearchresult: { idlist: ["1"] } }),
      [`${EUTILS}/esummary.fcgi`]: json({ result: { "1": { ds_meshterms: ["ADHD", ...terms], ds_idxlinks: [{ parent: 2 }] } } }),
    });
    const r = await meshLookup(m.fn, EUTILS, "adhd", { broader: false });
    expect(r.synonyms).toHaveLength(8);
    expect(r.synonyms).not.toContain("Hyperkinetic Disorders");
    expect(r.synonyms).toContain("Hyperkinetic Syndrome");
    // Sin la llamada de los descriptores padre
    expect(m.calls).toHaveLength(2);
  });

  it("Jev assigns topics to concepts; a confident «none» in the second question vetoes", async () => {
    const m = mockFetch({ [JEV]: jevAssigning({ adhd: 1, calcium: 0, "body mass index": 0 }, ["calcium"]) });
    const model = new JevBackend({ apiKey: "k", url: JEV, fetchFn: m.fn });
    const assigned = await assignTopics(model, "Does sugar cause hyperactivity in children?", ["adhd", "calcium", "exercise"], ["(sugar)", "(hyperactivity)", "(child)"]);
    expect(assigned).toEqual([{ topic: "adhd", group: 1 }]);
    // Dos preguntas (review y counter) por tema, en una sola llamada
    expect(Object.keys((m.calls[0]!.body as { questions: object }).questions)).toHaveLength(6);
  });
});

it("frequentTopics counts relevant papers' topics, without generic or already searched ones", () => {
  const results = [
    result("1", ["Osteoporosis", "Humans", "Milk", "Bone Density"]),
    result("2", ["osteoporosis", "Female", "Bone Density"]),
    result("3", ["Osteoporosis", "Fractures, Bone", "Bone Density"]),
    result("4", ["Fractures, Bone"], false),
  ];
  expect(frequentTopics(results, "(milk OR milks) AND (bone OR bones)")).toEqual(["bone density", "osteoporosis"]);
});

it("the exhaustive search also searches with the topics Jev accepts", async () => {
  const withMesh = (i: number, mesh: string[]) => ({
    id: String(i),
    source: "MED",
    title: `Milk study number ${i}`,
    abstractText: "a",
    meshHeadingList: { meshHeading: mesh.map((descriptorName) => ({ descriptorName })) },
  });
  const m = mockFetch({
    [EPMC]: (call) => {
      const q = call.url.searchParams.get("query")!;
      const papers = q.includes("osteoporosis") ? [withMesh(50, [])] : [1, 2, 3].map((i) => withMesh(i, ["Osteoporosis", "Humans"]));
      return json({ hitCount: papers.length, resultList: { result: papers } });
    },
    [JEV]: (call) => {
      const body = call.body as { questions: Record<string, { instructions: string }> };
      if (!body.questions.relevant) return jevAssigning({ osteoporosis: 1 })(call);
      return json({
        answers: {
          relevant: { noul: 0.9 },
          answer: { choice: "yes", probabilities: { yes: 1 }, confidence: 0.9 },
          design: { choice: "rct", probabilities: { rct: 1 }, confidence: 0.9 },
          humans: { noul: 0.9 },
        },
      });
    },
  });
  const api = localApi(m.fn, testEnv({ PAPERJEV_BACKEND: "jev", TYPESAFE_API_KEY: "k" }));
  const s = new SearchSession(api, { question: "Is milk good for bones?", limit: 10, backend: "jev", sources: ["europepmc"] });
  await s.quick();
  const ex = await s.exhaustive({ max: 100 });
  // El tema entra en el grupo de su concepto (huesos), no sustituye a los demás
  expect(m.calls.some((c) => c.url.searchParams.get("query")?.includes("(milk OR milks) AND (bone OR bones OR osteoporosis)"))).toBe(true);
  expect(ex.results.map((r) => r.paper.source_id)).toContain("MED:50");
  expect(ex.notices.some((n) => n.includes("Búsqueda ampliada con temas de los papers relevantes: osteoporosis"))).toBe(true);
});
