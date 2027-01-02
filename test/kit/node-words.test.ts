// The word rule of `matches(q, …)` in a generated node app (`kit/node/kernel/words`),
// held to the one the toolchain renders into a `search(…)` index (`src/util/word-search.ts`).
// That the database cuts words the same way is the corpus fixture `word-search`.
import { describe, expect, it } from "vitest";
import { matchesWords, WORD_VECTOR, wordCondition, wordQuery } from "~/kernel/words";
import { WORD_SEPARATORS, wordVectorSql } from "../../src/util/word-search";

describe("the words of a text", () => {
  it.each([
    ["inv", "Invoice 4711"],
    ["INV-4711", "inv 4711"],
    ["4711", "INV-4711"],
    ["ring tolk", "The Lord of the Rings, J. R. R. Tolkien"],
    ["ÖST дв", "österreich — Дверь"],
    ["o'neil", "Shaun O'Neil"],
    ["", "anything"],
    [" - ", "anything"],
    [null, null],
  ])("%j finds %j", (asked, text) => {
    expect(matchesWords(asked, text)).toBe(true);
  });

  it.each([
    ["voice", "Invoice 4711"],
    ["inv paid", "Invoice 4711"],
    ["4711inv", "INV-4711"],
    ["a", null],
  ])("%j does not find %j", (asked, text) => {
    expect(matchesWords(asked, text)).toBe(false);
  });

  it("looks for each word in any field, and never across two", () => {
    expect(matchesWords("tolk ring", "Rings", null, "Tolkien")).toBe(true);
    expect(matchesWords("ringstolk", "Rings", "Tolkien")).toBe(false);
  });

  it("counts a word by its first 255 characters", () => {
    expect(matchesWords("a".repeat(300), "a".repeat(255))).toBe(true);
    expect(matchesWords("a".repeat(255), "a".repeat(254))).toBe(false);
  });

  it("asks the database for quoted words only", () => {
    expect(wordQuery("Tolk'); drop & !ring:* \\ tolk")).toBe("'tolk':* & 'drop':* & 'ring':*");
    expect(wordCondition(" ", "title")).toEqual(["1 = 1", []]);
  });
});

describe("one rule", () => {
  it("is spelled alike for a query and for an index", () => {
    const [condition, values] = wordCondition("x", "title", "note");
    expect(condition).toBe(`${wordVectorSql(["title", "note"])} @@ ?::tsquery`);
    expect(values).toEqual(["'x':*"]);
    expect(wordVectorSql(["title"])).toBe(`${WORD_VECTOR[0]}coalesce(title, '')${WORD_VECTOR[1]}`);
  });

  it("separates no letter and no digit", () => {
    const cut: string[] = [];
    for (const [from, to] of WORD_SEPARATORS)
      for (let c = from; c <= to; c++)
        if (/[\p{L}\p{Nd}\p{M}]/u.test(String.fromCodePoint(c))) cut.push(c.toString(16));
    expect(cut).toEqual([]);
  });
});
