// What a handler body computes on when it reads a projection's row: the row's values,
// typed by the store or by the answer it is.  A body that brought a row back from JSON
// would have to assert what it holds, and `tsc` could not tell a wrong field from a
// right one, so no emitted runtime tier observes the difference.

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const corpus = (name: string, platform: string): string =>
  fs
    .readFileSync(path.resolve(__dirname, `../../fixtures/corpus/${name}.ddd`), "utf8")
    .replaceAll("__PLATFORM__", platform);

/** The locals of `text` that name a projection's row, by reader or by value, with the
 *  casts in what they are bound to. */
function rowBindings(text: string): { name: string; from: string; casts: string[] }[] {
  const file = ts.createSourceFile("dispatch.ts", text, ts.ScriptTarget.Latest, true);
  const rows = new Set<string>();
  const out: { name: string; from: string; casts: string[] }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const from = node.initializer.getText();
      const reads = /^await read\w+\(work\b/.test(from);
      const casts: string[] = [];
      let uses = false;
      const look = (n: ts.Node): void => {
        if (ts.isIdentifier(n) && rows.has(n.text)) uses = true;
        if (ts.isAsExpression(n)) casts.push(n.type.getText());
        ts.forEachChild(n, look);
      };
      look(node.initializer);
      if (reads) rows.add(node.name.text);
      if (reads || uses) out.push({ name: node.name.text, from, casts });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

describe.each([
  ["drizzle", "node"],
  ["mikroorm", "node { persistence: mikroorm }"],
])("a projection row in a handler body (%s)", (_adapter, platform) => {
  it.each([
    ["handler-read-sources", "catalog/dispatch.ts"],
    ["projection-fold-statements", "ledger/dispatch.ts"],
    ["mask-reads", "staff/dispatch.ts"],
  ])("%s: is bound without a cast", async (fixture, file) => {
    const files = await generateSystemFiles(corpus(fixture, platform));
    const bound = rowBindings([...files].find(([p]) => p.endsWith(`/${file}`))![1]);
    // Both halves are there: a row read, and values made from it.
    expect(bound.some((b) => /Value\(/.test(b.from))).toBe(true);
    expect(bound.filter((b) => b.casts.length > 0)).toEqual([]);
  });

  it("a query-time row is decoded field by field", async () => {
    const files = await generateSystemFiles(corpus("handler-read-sources", platform));
    const bound = rowBindings([...files].find(([p]) => p.endsWith("/catalog/dispatch.ts"))![1]);
    expect(bound.find((b) => b.name === "o")?.from).toBe(
      "{ ...oRow, total: new Decimal(oRow.total) }",
    );
  });
});
