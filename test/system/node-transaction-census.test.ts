// Who opens a transaction in a generated node app, and whose failure is caught (D-REQUEST-TX).
//
//   await work.join(async (work) => { … })          // in the request's transaction
//   await work.transaction(async (work) => { … })   // in a savepoint of it
//
// A body that joins has no savepoint, so nothing undoes half of what it stored when
// somebody catches its error and goes on: `Work.join` then refuses the whole
// transaction, which answers a 500.  So generated code that catches a body's failure
// opens that body with `transaction`, and code that does not catch it with `join`.
// Everything else that opens one runs outside a request, and is listed here.
//
// Read off the emitted code of fixtures that reach each kind of body.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { generateCorpusCase } from "../fixtures/corpus/harness.js";

const FIXTURES = [
  "workflow-expected-failure",
  "workflow-tx-continuation",
  "handler-change-then-remove",
  "extern-write-rules",
  "ports",
  "projection",
  "es-tenant-bypass",
  "tenant-membership",
  "idempotent-create",
];

/** The files that open a transaction on a database handle of their own, and when. */
const OUTSIDE_A_REQUEST: Record<string, string> = {
  "platform/migrate.ts": "the migrations of a start",
  "host/index.ts": "the lock of a start",
  "host/seed.ts": "the seeds of a start",
  "host/workflows.ts": "the relay: one delivery is an entry of its own",
  "platform/org.store.ts": "the access record, written before the route runs",
};

/** The kit's own module, whose methods these are. */
const HOME = "platform/work.ts";
/** Runs a request a second time around, so it wraps the route in a savepoint itself. */
const REQUEST_KEYS = "host/idempotency.ts";

interface Opening {
  readonly at: string;
  readonly how: "join" | "calling" | "transaction";
  readonly onWork: boolean;
  readonly caught: boolean;
}

/** Whether `node` always ends by throwing. */
const rethrows = (node: ts.Block): boolean => {
  const last = node.statements.at(-1);
  return last !== undefined && ts.isThrowStatement(last);
};

/** Whether the function `call` stands in goes on after `call` failed. */
function isCaught(call: ts.Node): boolean {
  for (let n = call; n.parent && !ts.isFunctionLike(n); n = n.parent) {
    const up = n.parent;
    if (ts.isPropertyAccessExpression(up) && up.name.text === "catch") return true;
    if (ts.isTryStatement(up) && up.tryBlock === n && up.catchClause)
      return !rethrows(up.catchClause.block);
  }
  return false;
}

function openings(path: string, text: string): Opening[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found: Opening[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const { name, expression: on } = n.expression;
      const receiver = on.getText();
      const onWork = /work$|^outer$/i.test(receiver);
      const how = name.text === "transactional" ? "transaction" : name.text;
      const isBody = n.arguments.some((a) => ts.isFunctionLike(a));
      if (isBody && (how === "transaction" || (onWork && (how === "join" || how === "calling")))) {
        const { line } = file.getLineAndCharacterOfPosition(n.getStart());
        found.push({ at: `${path}:${line + 1}`, how, onWork, caught: isCaught(n) });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return found;
}

describe("node transaction census", () => {
  const seen = { join: 0, savepoint: 0, own: 0 };

  for (const fixture of FIXTURES) {
    it(`${fixture}: a body whose failure is caught has a savepoint, and no other has`, async () => {
      const out = await generateCorpusCase(fixture, "node");
      const wrong: string[] = [];
      for (const [full, text] of out) {
        const path = /^d\/(?!e2e|test)(.+\.ts)$/.exec(full)?.[1];
        if (path === undefined || path === HOME || path === REQUEST_KEYS) continue;
        for (const o of openings(path, text)) {
          if (!o.onWork) {
            seen.own++;
            if (!(path in OUTSIDE_A_REQUEST)) wrong.push(`${o.at} opens a transaction by itself`);
          } else if (o.how === "transaction") {
            seen.savepoint++;
            if (!o.caught) wrong.push(`${o.at} needs no savepoint: nobody catches its failure`);
          } else {
            seen.join++;
            if (o.caught) wrong.push(`${o.at} is caught without a savepoint`);
          }
        }
      }
      expect(wrong).toEqual([]);
    });
  }

  it("reaches each kind", () => {
    expectReach("bodies that join", seen.join, 60);
    expectReach("bodies with a savepoint", seen.savepoint, 8);
    expectReach("transactions outside a request", seen.own, 30);
  });
});
