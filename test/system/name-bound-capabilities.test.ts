// `NAME_BOUND_CAPABILITIES` is what `src/` says it is: the built-in capabilities some
// code asks for by name.  Unfolding one would drop a name something still reads, so a
// new reader puts its capability on the list, and a capability nobody reads leaves it.
//
// A name is read where its string stands
//   - in a comparison, a `case`, or the argument of `includes` / `has` / `some` /
//     `indexOf`;
//   - as the value of a constant or an object's property, which some reader takes.
// Writing a name (a macro that applies the capability) reads nothing.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { builtinCapabilities } from "../../src/macros/prelude.js";
import { NAME_BOUND_CAPABILITIES } from "../../src/util/name-bound-capabilities.js";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

/** Files that hold a name without asking an aggregate of the model for it. */
const NO_READERS: Readonly<Record<string, string>> = {
  "src/util/name-bound-capabilities.ts": "the list itself",
  "src/macros/prelude.ts": "declares the capabilities",
  "src/ir/util/feature-atoms.ts": "counts what the corpus covers",
  "src/util/target-capabilities.ts": "says which targets render a capability",
  "src/language/validators/builtin-aggregates.ts": "asks a built-in record's own declaration",
  "src/language/builtin-dead-letters.ts": "builds the built-in records",
  "src/system/stdlib-doc.ts": "documents the built-in records",
};

const ASKS = new Set(["includes", "has", "some", "indexOf"]);

/** Does the string `node` stand where a name is read? */
function isRead(node: ts.StringLiteralLike): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent))
    return [
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ].includes(parent.operatorToken.kind);
  if (ts.isCaseClause(parent) || ts.isVariableDeclaration(parent)) return true;
  if (ts.isAsExpression(parent)) return ts.isVariableDeclaration(parent.parent);
  if (!ts.isCallExpression(parent) || !ts.isPropertyAccessExpression(parent.expression))
    return false;
  return ASKS.has(parent.expression.name.text);
}

/** `<capability>` → the files that read its name. */
function readers(files: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const names = new Set(builtinCapabilities().keys());
  const out = new Map<string, Set<string>>();
  for (const [file, text] of files) {
    if (NO_READERS[file]) continue;
    const visit = (n: ts.Node): void => {
      if (ts.isStringLiteralLike(n) && names.has(n.text) && isRead(n))
        out.set(n.text, (out.get(n.text) ?? new Set()).add(file));
      ts.forEachChild(n, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  }
  return out;
}

describe("the capabilities known by name", () => {
  const files = new Map(
    liveSourceFiles("src").map((f) => [f, readFileSync(join(REPO_ROOT, f), "utf8")] as const),
  );

  it("are exactly the ones `src/` reads", () => {
    expectReach("source files", files.size, 500);
    const found = readers(files);
    const list = [...found].map(([name, at]) => `${name}: ${[...at].sort().join(", ")}`);
    expect(Object.keys(NAME_BOUND_CAPABILITIES).sort(), list.join("\n")).toEqual(
      [...found.keys()].sort(),
    );
  });

  it("sees a reader in each form, and no writer", () => {
    const read = (code: string): string[] => [...readers(new Map([["src/x.ts", code]])).keys()];
    for (const code of [
      'agg.capabilities.includes("readAudited")',
      'if (cap.name === "readAudited") f();',
      'switch (x) { case "readAudited": }',
      'const AUDITED = "readAudited";',
      'const AUDITED = "readAudited" as const;',
    ])
      expect(read(code), code).toEqual(["readAudited"]);
    expect(
      read('applyCapability("readAudited"); aggregate(n, [], { is: ["readAudited"] });'),
    ).toEqual([]);
  });

  it("exempts only files that still hold a name", () => {
    const names = [...builtinCapabilities().keys()];
    const stale = Object.keys(NO_READERS).filter(
      (f) => !names.some((n) => files.get(f)?.includes(n)),
    );
    expect(stale).toEqual([]);
  });
});
