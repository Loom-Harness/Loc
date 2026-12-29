// A route of a generated node app that waits for something outside the database holds no
// transaction meanwhile, so it says so (`callsOutside`, D-REQUEST-TX).
//
//   app.post("/api/files", callsOutside, async (c) => … putBytes(…) …)
//   middleware: [callsOutside] as const,               // of a served route
//
// Without the word the request's transaction, and its connection, wait for a store, a
// port, another service or a hand-written query.  A route that changes something through
// a command is not asked: a command and a `transactional` workflow keep their transaction
// by decision, and a workflow start is told by the plan (`test/ir/plan/outside-calls.test.ts`).
//
// Read off the emitted code: whom a route's handler calls, resolved by the TypeScript
// checker, down to the modules that talk to the outside.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { type Body, calledName, nodeCalls, nodeRoots } from "../_helpers/node-calls.js";
import { generateCorpusCase } from "../fixtures/corpus/harness.js";

const FIXTURES = [
  "file-download",
  "handler-resource-ops",
  "raised-file",
  "resource-mail-api",
  "resource-verbs",
  "ports",
  "extern-handlers-impl",
  "extern-handler-contracts",
  "projection",
];

/** The modules a call leaves the app through. */
const OUTSIDE = /^platform\/resources\//;
/** A hand-written handler, as its generated wrapper calls it. */
const HATCH = /Impl$/;

/** The registration a route's handler is an argument of. */
const registration = (handler: ts.Node): ts.CallExpression => handler.parent as ts.CallExpression;

/** Whether the route is one that a command answers. */
function isCommand(call: ts.CallExpression): boolean {
  if (ts.isPropertyAccessExpression(call.expression)) return false;
  return !/method:\s*"get"/.test(call.arguments[1]!.getText());
}

const declares = (call: ts.CallExpression): boolean =>
  call.arguments.some((a) => !ts.isFunctionLike(a) && /\bcallsOutside\b/.test(a.getText()));

describe("node outside-call census", () => {
  const seen = { routes: 0, waiting: 0 };

  for (const fixture of FIXTURES) {
    it(`${fixture}: a route that waits for something outside says so`, async () => {
      const files = await generateCorpusCase(fixture, "node");
      const wrong: string[] = [];
      for (const root of nodeRoots(files)) {
        const app = nodeCalls(files, root);
        /** The first body outside that `from` gets to. */
        const leaves = (from: Body): string | undefined => {
          const passed = new Set([from]);
          for (const body of passed) {
            if (OUTSIDE.test(body.file)) return `${body.file} ${body.label}`;
            for (const { node, targets } of body.calls) {
              const name = calledName(node)?.getText() ?? "";
              if (HATCH.test(name)) return `${body.file} ${name}`;
              for (const t of targets) {
                const next = app.bodyOf(t);
                if (next) passed.add(next);
              }
            }
          }
          return undefined;
        };
        for (const body of app.bodies) {
          if (!ts.isArrowFunction(body.node) && !ts.isFunctionExpression(body.node)) continue;
          if (!ts.isCallExpression(body.node.parent)) continue;
          const call = registration(body.node);
          if (isCommand(call)) continue;
          seen.routes++;
          const left = leaves(body);
          if (left === undefined) continue;
          seen.waiting++;
          if (!declares(call)) wrong.push(`${body.file} ${body.label} calls ${left}`);
        }
      }
      expect(wrong).toEqual([]);
    });
  }

  it("reaches routes of both kinds", () => {
    expectReach("routes that read, or are mounted by hand", seen.routes, 40);
    expectReach("of them, routes that wait", seen.waiting, 6);
  });
});
