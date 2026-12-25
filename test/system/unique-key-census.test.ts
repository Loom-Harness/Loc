// Unique-key census.
//
// The fields a `unique (…)` index covers are decided once, in
// `src/ir/plan/unique-key.ts` (`uniqueKeyFields`): on a `tenantOwned`
// aggregate the key is unique inside each tenant, so its index leads with
// `tenant_id` unless the key says `ignoring tenantOwned`.  `tsc` keeps a
// renderer from reading the key as written (`UniqueKeyIR` does not name it,
// `src/ir/types/lowered.ts`).  What it cannot see is a renderer that stops
// emitting the index, so this holds the files that must ask for the fields.

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";

/** The calls of `uniqueKeyFields` in `file`: a comment or a string naming it
 *  is not one. */
function callsIn(file: string): number {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(path.join(REPO_ROOT, file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  let calls = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "uniqueKeyFields"
    ) {
      calls += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

describe("unique-key census — a unique index's fields come from src/ir/plan/unique-key.ts", () => {
  it("the migration chain, the ORM schemas and the TPH index name read the fact", () => {
    let total = 0;
    for (const f of [
      "src/system/migrations-builder.ts",
      "src/generator/typescript/emit/schema.ts",
      "src/generator/typescript/emit/mikroorm-entities.ts",
      "src/ir/util/inheritance.ts",
      "src/ir/util/fk-index-fields.ts",
    ]) {
      const calls = callsIn(f);
      expect(calls, `${f} must call uniqueKeyFields`).toBeGreaterThan(0);
      total += calls;
    }
    expectReach("calls of uniqueKeyFields", total, 5);
  });
});
