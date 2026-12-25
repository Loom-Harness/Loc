import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

// ---------------------------------------------------------------------------
// Value-object-params census: "which params of a command entry point bear a
// value object" has ONE implementation, `src/ir/plan/value-object-params.ts`,
// and every backend that judges a value object's rules at the wire asks it.
//
// The copies are where the backends drifted: java and .NET each spelled their
// own `voBorne`, and a workflow `create` was never asked the question at all,
// so a workflow value-object param that broke an invariant answered the domain
// floor (pointer "") on java/.NET/elixir while node/python answered the wire
// 422 at `/<param>/<member>`.
//
// THE DETECTOR (TypeScript AST, so comments and strings never count):
//
//   borne   a `switch` with `"valueobject"`, `"array"` and `"optional"` arms
//           whose `"array"` arm descends into `.element` and whose
//           `"valueobject"` arm builds a `{ name, each }` result — a local
//           copy of `valueObjectBorne`.
//
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PLAN = "src/ir/plan/value-object-params.ts";

function source(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

/** `switch` statements that re-spell `valueObjectBorne`. */
function borneCopies(sf: ts.SourceFile): number[] {
  const lines: number[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isSwitchStatement(n)) {
      const arms = new Map<string, ts.CaseClause>();
      for (const c of n.caseBlock.clauses) {
        if (ts.isCaseClause(c) && ts.isStringLiteral(c.expression)) arms.set(c.expression.text, c);
      }
      const vo = arms.get("valueobject");
      const arr = arms.get("array");
      if (
        vo &&
        arr &&
        arms.has("optional") &&
        /\.element\b/.test(arr.getText(sf)) &&
        /\{\s*name:[^}]*\beach:/.test(vo.getText(sf))
      ) {
        lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return lines;
}

describe("value-object-params census", () => {
  it("no source file re-spells which type bears a value object", () => {
    const files = liveSourceFiles(path.join(repoRoot, "src"));
    expectReach("source files", files.length, 1300);
    const hits: string[] = [];
    for (const f of files) {
      const rel = path.relative(repoRoot, f);
      if (rel === PLAN) continue;
      for (const line of borneCopies(source(f))) hits.push(`${rel}:${line}`);
    }
    expect(hits, "use valueObjectBorne / valueObjectParams from src/ir/plan/").toEqual([]);
  });

  it("the plan module itself is what the detector recognises", () => {
    // Reach for the detector: if it stops matching the one implementation it
    // exists to protect, it would pass every copy too.
    expect(borneCopies(source(path.join(repoRoot, PLAN)))).toHaveLength(1);
  });
});
