// Entry-ladder census: every route reads the gates it checks from the plan's
// ladder for its kind, never from the declaration's own gate list.
//
// `ENTRY_KINDS` names the ladder each entry kind renders, and `entrySurface`
// gives each entry its rungs (`Entry.ladder`, from `src/ir/plan/gate-ladder.ts`):
// `operationLadder`, `destroyLadder`, `canOpLadder`, `createLadder`,
// `findLadder`, `projectionLadder`, `instanceLadder`, `bodyLadder`.  That the
// rungs climb `GATE_ORDER` for every entry over the corpus is checked by the
// sweep in `route-scope-census.test.ts`.  This file holds the readers:
//
//   readers   no emitter takes a route's gates from the declaration — a
//             `lifecycleGates(…)` call, or the two reads the conformance sweep
//             takes of a workflow's and a projection's read gate
//             (`ir/util/declared-read-gates.ts`).  It takes them from the
//             ladder (`ladderGates`, `ladderPredicates`), so a change to where
//             a gate runs lands once, in the plan.  A find's and a projection
//             query's `requires` and a workflow's `instanceReadGate` are not on
//             the types a generator holds, so `tsc` refuses those reads.
//
// The comparison is on comment-stripped text, so prose never counts.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

const SCANNED = ["src/generator", "src/platform"];

/** A route reading its gates from the declaration instead of the ladder. */
const DECLARED_GATES = /\blifecycleGates\s*\(|\bdeclared(?:Instance|Projection)ReadGates\b/g;

/** The file's text with comments blanked, so prose is not code. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(REPO_ROOT, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function scan(): Map<string, number> {
  const found = new Map<string, number>();
  for (const f of SCANNED.flatMap(liveSourceFiles)) {
    const n = code(f).match(DECLARED_GATES)?.length ?? 0;
    if (n > 0) found.set(f, n);
  }
  return found;
}

describe("entry-ladder census: routes read their gates from the ladder", () => {
  it("readers: no file reads a declaration's gates", () => {
    expectReach("emitter files", SCANNED.flatMap(liveSourceFiles).length, 380);
    const problems = [...scan()].map(
      ([f, n]) =>
        `${f}: ${n} declared-gate read(s) — take the rung's gates from the ladder ` +
        "(`ladderGates`, `ladderPredicates`)",
    );
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
