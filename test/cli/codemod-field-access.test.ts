// The script that moves the access word of a field in front of it, and the pair
// of spellings a parsing step of the same pass reads.

import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FIELD_ACCESS_FORMS,
  moveFieldAccess,
  readsAccessInFront,
  rewrite,
  type SpellingEdit,
} from "../../scripts/codemod-field-access.mjs";

/** `word` keeps the old form apart from the text the script itself reads. */
const old = (text: string) => text.replaceAll("~", " ");

/** As `parseView` of `scripts/rewrite/spellings.mjs` applies one spelling. */
function apply(text: string, { re, to }: SpellingEdit) {
  let view = "";
  let last = 0;
  const shifts: { at: number; by: number }[] = [];
  for (const m of re[Symbol.matchAll](text)) {
    const want = to(m);
    view += text.slice(last, m.index) + want;
    last = m.index! + m[0].length;
    shifts.push({ at: view.length, by: last - m.index! - want.length });
  }
  view += text.slice(last);
  return {
    view,
    back: (at: number) => at + shifts.reduce((n, s) => (at >= s.at ? n + s.by : n), 0),
  };
}

describe("codemod-field-access", () => {
  const moves: [string, string][] = [
    ["note: string~internal", "internal note: string"],
    ["at: datetime?~managed = 1", "managed at: datetime? = 1"],
    ["ssn: string sensitive(pii) of this~secret", "secret ssn: string sensitive(pii) of this"],
    [
      "cost: money provenanced~immutable mask unless x",
      "immutable cost: money provenanced mask unless x",
    ],
    ["by: Dir.Member id unchecked~managed", "managed by: Dir.Member id unchecked"],
    [
      "{ a: Note id, b: string~secret, c: int~internal }",
      "{ a: Note id, secret b: string, internal c: int }",
    ],
    ["a: string~secret\n  b: int", "secret a: string\n  b: int"],
    ["pin: string~secret  other: int", "secret pin: string  other: int"],
    ["code: ${type}~internal", "internal code: ${type}"],
    ["P(key: string~secret, n: int?)", "P(secret key: string, n: int?)"],
  ];
  for (const [from, to] of moves)
    it(`moves ${JSON.stringify(from)}`, () => {
      expect(moveFieldAccess(old(from))).toBe(to);
    });

  it("leaves the new form, a field named by a word, and prose alone", () => {
    for (const text of [
      "a: string\n  internal b: int",
      "a: string  secret b: int",
      "a: string\n  internal operation go() { }",
      "title: string\n  secret: string",
      "it reads two things: the token of the caller",
      "Expecting token of type ':'",
    ])
      expect(moveFieldAccess(text)).toBe(text);
  });

  it("breaks a long rule of a model, and none of a string in a test", () => {
    const line = `  name: string~immutable check longEnough: name.length >= 3 && name.length <= 250 && name != ""`;
    expect(rewrite("a.ddd", old(line))).toBe(
      `  immutable name: string\n    check longEnough: name.length >= 3 && name.length <= 250 && name != ""`,
    );
    expect(rewrite("a.test.ts", old(line))).not.toContain("\n");
  });

  it("reads each spelling as the other, with every offset mapped back", () => {
    const before = old("{ code: Unit sensitive(pii)~internal = Deep  tail: Mark }");
    const after = "{ internal code: Unit sensitive(pii) = Deep  tail: Mark }";
    for (const [text, form, want] of [
      [before, FIELD_ACCESS_FORMS.forth, after],
      [after, FIELD_ACCESS_FORMS.back, before],
    ] as const) {
      const { view, back } = apply(text, form);
      expect(view).toBe(want);
      for (const word of ["code", "Unit", "pii", "Deep", "tail", "Mark"])
        expect(text.slice(back(view.indexOf(word))), word).toMatch(new RegExp(`^${word}`));
    }
  });

  it("knows which form the compiler reads", () => {
    const grammar = fs.readFileSync(
      new URL("../../src/language/generated/grammar.ts", import.meta.url),
      "utf8",
    );
    expect(readsAccessInFront(grammar)).toBe(true);
  });
});
