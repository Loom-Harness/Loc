// The script that moves the access word of a field in front of it.

import { describe, expect, it } from "vitest";
import { moveFieldAccess, rewrite } from "../../scripts/codemod-field-access.mjs";

/** `word` keeps the old form apart from the text the script itself reads. */
const old = (text: string) => text.replaceAll("~", " ");

describe("codemod-field-access", () => {
  const moves: [string, string][] = [
    ["note: string~internal", "internal note: string"],
    ["at: datetime?~managed = 1", "managed at: datetime? = 1"],
    ["ssn: string sensitive(pii)~secret", "secret ssn: string sensitive(pii)"],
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
    const line = `  name: string~immutable check longEnough: name.length >= 3 and name.length <= 250 and name != ""`;
    expect(rewrite("a.ddd", old(line))).toBe(
      `  immutable name: string\n    check longEnough: name.length >= 3 and name.length <= 250 and name != ""`,
    );
    expect(rewrite("a.test.ts", old(line))).not.toContain("\n");
  });
});
