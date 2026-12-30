// Gate for D-WORD-OPERATORS (docs/decisions): a symbol is refused by the word that
// replaces it, and the rewrite spells the symbols as words
// without changing what an expression means, and leaves everything else alone.

import { describe, expect, it } from "vitest";
import { rewrite, rewriteFile } from "../../../scripts/codemod-word-operators.mjs";
import { parseString } from "../../_helpers/parse.js";

const REWRITES: readonly (readonly [symbols: string, words: string])[] = [
  ["requires !o.closed && (a || b)", "requires not o.closed and (a or b)"],
  ["when a&&b", "when a and b"],
  // `not` binds weaker than an operator that follows or stands before it.
  ["when !a == b", "when (not a) == b"],
  ["when a != !b.c(d)", "when a != (not b.c(d))"],
  ["when !(a == b)", "when not (a == b)"],
  // A comment, an arrow or a block after the operand is no operator.
  ["when !a // why\n  && b", "when not a // why\n  and b"],
  ["match { !a => 1 else => 2 }", "match { not a => 1 else => 2 }"],
  // Strings stay; the hole of a template string is an expression.
  ['when a != "x && !y"', 'when a != "x && !y"'],
  ["note := `ok && ${1}{!a ? b : c}`".replace("${1}", ""), "note := `ok && {not a ? b : c}`"],
  ["// see `a && !b`, not && here", "// see `a and not b`, not && here"],
];

describe("word operators: the rewrite", () => {
  it.each(REWRITES)("%s", (symbols, words) => {
    expect(rewrite(symbols)).toBe(words);
    expect(rewrite(words)).toBe(words);
  });

  it("rewrites the Loom inside a script, never the script", () => {
    const file = [
      "const ok = !a && b;",
      'const model = "invariant !closed && n > 0";',
      'const cmd = "npm ci && node run.mjs";',
      'const sql = "SELECT a || b FROM t where x";',
      'const which = "&&";',
    ];
    const { out, notes } = rewriteFile("x.test.ts", file.join("\n"));
    expect(out.split("\n")).toEqual([
      file[0],
      'const model = "invariant not closed and n > 0";',
      ...file.slice(2),
    ]);
    expect(notes).toEqual(["5: Loom or not? &&"]);
  });

  it("rewrites the `ddd` fences and the inline Loom of a page", () => {
    const page = "`when !a`\n\n```ddd\nfilter !a\n```\n\n```ts\nif (!a && b) c();\n```\n";
    expect(rewriteFile("x.md", page).out).toBe(
      "`when not a`\n\n```ddd\nfilter not a\n```\n\n```ts\nif (!a && b) c();\n```\n",
    );
  });
});

describe("word operators: the symbols", () => {
  const model = (rule: string) =>
    `system S { subdomain M { context C { aggregate Door {
      locked: bool  alarm: bool  derived calm: bool = ${rule} } } } }`;

  it.each([
    ["locked && alarm", "&&", "`and`"],
    ["locked || alarm", "||", "`or`"],
    ["!locked", "!", "`not`"],
  ])("refuses `%s` and names the word", async (rule, symbol, word) => {
    const source = model(rule);
    const { diagnostics } = await parseString(source);
    const [refusal] = diagnostics.filter((d) => d.code === "loom.removed-operator-symbol");
    expect(refusal?.message).toContain(word);
    const at = source.split("\n")[1]!.indexOf(rule) + rule.indexOf(symbol);
    expect(refusal?.range.start).toEqual({ line: 1, character: at });
  });

  it("names every symbol of a rule, and leaves `!=` alone", async () => {
    const { diagnostics } = await parseString(model("!locked && alarm != locked"));
    expect(diagnostics.map((d) => d.code)).toEqual([
      "loom.removed-operator-symbol",
      "loom.removed-operator-symbol",
    ]);
  });

  it.each(["and", "or", "not"])("refuses `%s` as a field name, and says so", async (word) => {
    const { diagnostics } = await parseString(
      `system S { subdomain M { context C { aggregate A { x: int  ${word}: string } } } }`,
    );
    expect(diagnostics.map((d) => d.message)).toEqual([
      expect.stringContaining(`'${word}' is a Loom keyword, so it cannot be used as a name`),
    ]);
  });
});
