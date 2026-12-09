import { describe, expect, it } from "vitest";

import { QueryError, candidateQueries, extractTerms, termsToQuery } from "../src/core/query";

describe("extractTerms", () => {
  it.each([
    ["Is milk good for bones?", ["milk", "bones"]],
    ["Does consuming milk improve bone health?", ["milk", "bone"]],
    ["Is coffee bad for the heart?", ["coffee", "heart"]],
    ["Does vitamin C prevent colds?", ['"vitamin c"', "colds"]],
    ["Is it true that intermittent fasting helps you lose weight?", ["intermittent", "fasting", "weight"]],
    ["Do vaccines cause autism?", ["vaccines", "autism"]],
    ["Does omega-3 reduce depression?", ["omega-3", "depression"]],
    ["milk milk bones", ["milk", "bones"]],
    ["Does getting little sleep make you gain weight?", ["sleep", "weight"]],
  ])("%s", (question, terms) => {
    expect(extractTerms(question)).toEqual(terms);
  });

  it("is empty when there are only stopwords", () => {
    expect(extractTerms("Is it really good?")).toEqual([]);
  });
});

describe("termsToQuery covers singular and plural", () => {
  it.each([
    [["milk", "bones"], "(milk OR milks) AND (bone OR bones)"],
    [['"vitamin c"', "colds"], '"vitamin c" AND (cold OR colds)'],
    [["berries", "memory"], "(berry OR berries) AND (memory OR memories)"],
    [["diabetes", "stress"], "diabetes AND stress"],
    [["tea"], "tea"],
    [["sugar", "children"], "(sugar OR sugars) AND (child OR children)"],
    [["fasting", "sleeping"], "fasting AND sleeping"],
  ])("%j", (terms, query) => {
    expect(termsToQuery(terms)).toBe(query);
  });
});

describe("candidateQueries", () => {
  it("goes from strict to relaxed, keeping at least two terms", () => {
    expect(candidateQueries("Does coffee affect sleep in teenagers?")).toEqual([
      "(coffee OR coffees) AND (sleep OR sleeps) AND (teenager OR teenagers)",
      "(coffee OR coffees) AND (sleep OR sleeps)",
    ]);
  });

  it("fails clearly when there are no terms", () => {
    expect(() => candidateQueries("Is it really good?")).toThrow(QueryError);
  });
});
