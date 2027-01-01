// Under `rowSecurity: on`, who decides what a statement runs as (D-ROW-SECURITY).
//
//   the seat      only `platform/row-seat.ts` names the role and the tenant to the database,
//                 and only `platform/work.ts` uses it
//   the callers   a store that takes a caller, opened where no `work` is at hand, goes through
//                 `callAs`; on the bare connection its tenant rows would not be there
//   the widened   every read without its tenant filter runs on `work.across()`; as its caller
//                 it would answer one tenant's rows
//
// Read off the emitted code of fixtures with the switch put on, on both adapters.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

/** The fixtures, and the contexts of each that keep rows of a tenant. */
const FIXTURES: Record<string, { on: string[]; drizzleOnly?: true }> = {
  "find-bypass": { on: ["Orders"] },
  "row-rules-ignoring": { on: ["Sales"] },
  "es-tenant-bypass": { on: ["Orders"], drizzleOnly: true },
  "projection-abstract-base": { on: ["Estate"] },
  "tenant-membership": { on: ["People"], drizzleOnly: true },
  "registry-founded": { on: ["People"] },
  "read-audit-tenant": { on: ["Sales"], drizzleOnly: true },
  "tenant-with": { on: ["Billing"] },
  "base-reference": { on: ["Crm"] },
  "timer-each-tenant": { on: ["Work"] },
};

/** Openers of stores whose tables name no tenant, so no policy stands on them
 *  (`systemTenantClass`, and the registry), and one that seats each of its statements. */
const WITHOUT_A_SEAT: Record<string, string> = {
  openInbox: "an inbox claim names no tenant",
  openTimers: "a timer belongs to no tenant",
  openSendResults: "a stored send result names no tenant",
  openRateLimits: "a counter names no tenant",
  openOrgs: "the registry has no policy",
  openMemberships: "`bind` runs each statement of its own as the system",
};

const SEAT = "platform/row-seat.ts";
const WORK = "platform/work.ts";

/** `source` with the switch on for `contexts`.  It stands on a context's `kind: state`
 *  resource, which a context that keeps an event log alone is given here. */
const withSwitch = (source: string, contexts: readonly string[]): string => {
  const out = source.replace(
    /(resource\s+\w+\s*\{[^{}]*?for:\s*(\w+)[^{}]*?kind:\s*state[^{}]*?(?:\{[^}]*\}[^{}]*)?)\}/g,
    (all, head: string, context: string) =>
      contexts.includes(context) ? `${head.trimEnd()}, rowSecurity: on }` : all,
  );
  return out.replace(
    /(resource\s+(\w+)\s*\{\s*for:\s*(\w+),\s*kind:\s*eventLog,\s*use:\s*(\w+)\s*\})([\s\S]*?resources:\s*\[)/,
    (all, log: string, _name, context: string, use: string, rest: string) =>
      contexts.includes(context)
        ? `${log}\n  resource ownState { for: ${context}, kind: state, use: ${use}, rowSecurity: on }${rest}ownState, `
        : all,
  );
};

/** The name `call` is made by: `f` of `f(…)` and of `x.f(…)`. */
const calleeOf = (call: ts.CallExpression): string =>
  ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name.text
    : call.expression.getText();

/** Whether `name` at `at` is the handle a store call was given (`work.run((db) => …)`). */
function isSeated(name: string, at: ts.Node): boolean {
  for (let n: ts.Node | undefined = at; n; n = n.parent) {
    if (!ts.isArrowFunction(n) && !ts.isFunctionDeclaration(n)) continue;
    if (!n.parameters.some((p) => p.name.getText() === name)) continue;
    // `claimDelivery(tx, …)` and its like are handed the transaction they stand in.
    return ts.isCallExpression(n.parent) && ["run", "callAs", "each"].includes(calleeOf(n.parent));
  }
  return false;
}

const seen = { files: 0, seats: 0, opened: 0, widened: 0 };

function faults(path: string, text: string): string[] {
  const wrong: string[] = [];
  seen.files++;
  if (/from "[^"]*\/row-seat"/.test(text) && path !== WORK) wrong.push(`${path} uses row-seat`);
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const at = (n: ts.Node): string =>
    `${path}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  let seats = false;
  const visit = (n: ts.Node): void => {
    // A literal, so a comment that speaks of `SET ROLE` is none.
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n))
      seats ||= /\bset_config\(|^\s*(re)?set\s+(local\s+|session\s+)?role\b/i.test(n.text);
    if (ts.isCallExpression(n)) {
      const [db, caller] = n.arguments;
      const callee = calleeOf(n);
      const opens =
        db !== undefined &&
        caller !== undefined &&
        ts.isCallExpression(caller) &&
        /^(systemScope|callerOf)$/.test(calleeOf(caller)) &&
        callee !== "callAs" &&
        callee !== "withWork";
      if (opens) {
        seen.opened++;
        const seated = ts.isIdentifier(db) && isSeated(db.text, n);
        if (!seated && !(callee in WITHOUT_A_SEAT))
          wrong.push(`${at(n)} opens ${callee} on a bare connection`);
      }
    }
    if (ts.isMethodDeclaration(n) || (ts.isFunctionDeclaration(n) && n.body)) {
      const body = n.getText();
      const name = n.name?.getText() ?? "";
      const widened =
        /ignoring: ("\*"|\[[^\]]*"tenantOwned")|"tenantOwned": false/.test(body) ||
        /Ignoring(TenantOwned|All)$/.test(name);
      if (widened && !/^(type|interface)/.test(body)) {
        seen.widened++;
        if (!body.includes(".across()")) wrong.push(`${at(n)} reads every tenant as its caller`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  if (seats && path === SEAT) seen.seats++;
  else if (seats) wrong.push(`${path} sets what a statement runs as`);
  return wrong;
}

describe("node row-seat census", () => {
  for (const [fixture, { on, drizzleOnly }] of Object.entries(FIXTURES))
    for (const persistence of [undefined, ...(drizzleOnly ? [] : ["mikroorm"])])
      it(`${fixture} (${persistence ?? "drizzle"}): each statement has a seat`, async () => {
        const source = withSwitch(corpusSourceFor(fixture, "node", persistence), on);
        const out = await generateSystemFiles(source);
        expect(out.has(`d/${SEAT}`)).toBe(true);
        const wrong: string[] = [];
        for (const [full, text] of out) {
          const path = /^d\/(?!e2e|test)(.+\.ts)$/.exec(full)?.[1];
          if (path !== undefined) wrong.push(...faults(path, text));
        }
        expect(wrong).toEqual([]);
      });

  it("without the switch nothing of it is there", async () => {
    const out = await generateSystemFiles(corpusSourceFor("find-bypass", "node"));
    const named = [...out].filter(([path, text]) =>
      /row-seat|ROWS_SECURED|\bcallAs\b|\.across\(\)/.test(path + text),
    );
    expect(named.map(([path]) => path)).toEqual([]);
  });

  it("reaches each kind", () => {
    expectReach("generated files", seen.files, 1000);
    expectReach("modules that set the seat", seen.seats, 16);
    expectReach("stores opened for a caller without a work", seen.opened, 50);
    expectReach("widened reads", seen.widened, 30);
  });
});
