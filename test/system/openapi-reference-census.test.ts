import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

// ---------------------------------------------------------------------------
// The reference OpenAPI document (`src/system/openapi.ts`) renders plan facts;
// it decides nothing.  Every status, gate, parameter source and request field
// set it publishes is read from the helper every backend reads, so a backend
// that answers differently from the document is the one that drifted.
//
// The census reads the renderer's TypeScript AST (comments and strings never
// count) and fails on a call or property read that re-derives one of those
// decisions instead of asking the plan:
//
//   - a status computed from a rejection class or an override map
//     (`wireStatus`, `errorStatuses`, `resolveErrorStatus`, …, or a read of
//     `.structuralErrorStatuses` / `.errorStatusOverrides`) — the route's
//     status helper answers it (`errorStatuses` on the derived operation,
//     `routedErrorStatuses`, `workflowRouteErrorStatuses`,
//     `read-route-status.ts`);
//   - a gate decided from a ladder or a `requires` predicate — the status
//     helper already folds the gate into the 403;
//   - a parameter's wire position computed from a route (`routedParamSource`)
//     — `routedParamBindings` answers it;
//   - the create request's fields or required set computed from the aggregate
//     (`createInputFields`, `isRequiredCreateInput`) — the declared record
//     (`createRequestRecord`, `createRequestRequiredNames`) is the fact.
// ---------------------------------------------------------------------------

const RENDERER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src/system/openapi.ts",
);

const BANNED_CALLS = new Set([
  "wireStatus",
  "wireRejection",
  "wireStatusResolver",
  "errorStatuses",
  "resolveErrorStatus",
  "errorVariantResponse",
  "routeStatusResolver",
  "ladderPredicates",
  "findLadder",
  "instanceLadder",
  "projectionLadder",
  "operationLadder",
  "readLadder",
  "createLadder",
  "destroyLadder",
  "operationIsGuarded",
  "workflowIsGuarded",
  "workflowCanAnswerNotFound",
  "routedParamSource",
  "createInputFields",
  "isRequiredCreateInput",
  "deriveAggregateOperations",
]);

const BANNED_READS = new Set(["requires", "structuralErrorStatuses", "errorStatusOverrides"]);

let scanned = 0;

/** Every banned call and property read in `source`, as `line: text`. */
function rederivations(source: string): string[] {
  const sf = ts.createSourceFile("openapi.ts", source, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const at = (n: ts.Node, what: string) =>
    out.push(`${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${what}`);
  let calls = 0;
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) calls++;
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : undefined;
      if (name && BANNED_CALLS.has(name)) at(n, `${name}(…)`);
    }
    if (ts.isPropertyAccessExpression(n) && BANNED_READS.has(n.name.text)) {
      at(n, `.${n.name.text}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  scanned = calls;
  return out;
}

describe("the reference OpenAPI renderer reads plan facts, never re-derives them", () => {
  it("has no banned call or read", () => {
    expect(rederivations(fs.readFileSync(RENDERER, "utf8"))).toEqual([]);
    expectReach("calls in the renderer", scanned, 200);
  });

  it("catches each kind of re-derivation (the detector reaches what it names)", () => {
    expect(
      rederivations(`
        const a = wireStatus("forbidden");
        const b = x.ladderPredicates(y);
        const c = op.find.requires;
        const d = ctx.structuralErrorStatuses;
        // wireStatus("in a comment") does not count
        const e = "createInputFields(agg)";
      `),
    ).toEqual([
      "2: wireStatus(…)",
      "3: ladderPredicates(…)",
      "4: .requires",
      "5: .structuralErrorStatuses",
    ]);
  });
});
