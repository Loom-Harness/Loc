// What `match await <Api>.<operation>(…)` awaits and binds.
//
// One rule for every routed write (a create, a destroy, an operation, a
// `commandHandler`, a workflow start): the success arm binds what the route
// answers per the api contract, nothing more.  A create answers `{ id }`, so its
// arm binds the id; a route without a body is matched as `Ok`; a declared union
// is matched by variant.  `e2eOperations` holds the answer of each route, so a
// page and a `test e2e` read the same one.

import type { ExprIR, PageIR, StmtIR, SystemIR, TypeIR, UiIR } from "../types/loom-ir.js";
import { detectAwaitedOp } from "../util/awaited-op.js";
import { walkStmtsDeep } from "../util/walk.js";
import { type E2eOperation, e2eOperations } from "./e2e-calls.js";

type Contexts = Pick<SystemIR, "subdomains">;
type Declared = Pick<SystemIR, "subdomains" | "apis">;
type PageApiCallExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

/** Whether the write `aggregate.verb` answers nothing: a `destroy`, or an
 *  operation with no result type.  False when no such operation is declared. */
export function writeAnswersNothing(sys: Contexts, aggregate: string, verb: string): boolean {
  for (const sd of sys.subdomains)
    for (const c of sd.contexts)
      for (const a of c.aggregates) {
        if (a.name !== aggregate) continue;
        const op = a.operations.find((o) => o.name === verb);
        if (op) return !op.returnType;
      }
  return verb === "destroy";
}

/** The routed write `subject` calls, with its request and its answer; undefined
 *  when it is a read, a form's operand, or no call on an api. */
export function awaitedWrite(sys: Declared, subject: ExprIR): E2eOperation | undefined {
  if (subject.kind !== "call" || subject.callKind !== "page-api-op") return undefined;
  return awaitedWriteOf(sys, subject.pageApiOp);
}

/** `awaitedWrite` of a resolved page call. */
export function awaitedWriteOf(
  sys: Declared,
  op: PageApiCallExpr["pageApiOp"],
): E2eOperation | undefined {
  if (op.bare || op.method.toUpperCase() === "GET") return undefined;
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  const served = e2eOperations({ serves: [op.apiName] }, sys.apis, contexts);
  return served.find(
    (o) => o.id === op.operationId || (o.method === op.method.toUpperCase() && o.path === op.path),
  );
}

/** What the success arm of `match await <subject>` binds: `none` for a write
 *  that answers nothing (`Ok => …`), `unknown` for a subject that is no routed
 *  write. */
export function awaitedAnswer(
  sys: Declared,
  subject: ExprIR,
): { kind: "value"; type: TypeIR } | { kind: "none" } | { kind: "unknown" } {
  const write = awaitedWrite(sys, subject);
  if (write) {
    const { type, body } = write.answer;
    return type && body !== "none" ? { kind: "value", type } : { kind: "none" };
  }
  if (subject.kind === "call" && subject.callKind === "page-api-op") {
    const op = subject.pageApiOp;
    const silent =
      (op.kind === "operation" || op.kind === "destroy") &&
      writeAnswersNothing(sys, op.aggregate, op.verb);
    return { kind: silent ? "none" : "unknown" };
  }
  const named = detectAwaitedOp(subject);
  return {
    kind: named && writeAnswersNothing(sys, named.aggName, named.opName) ? "none" : "unknown",
  };
}

/** The bodies of `ui` that may await: its pages, components and stores. */
export const awaitingHosts = (
  ui: Pick<UiIR, "pages" | "components" | "stores">,
): readonly Pick<PageIR, "actions">[] => [...ui.pages, ...ui.components, ...ui.stores];

/** The api calls the actions of `hosts` await. */
export function awaitedCallsOf(hosts: readonly Pick<PageIR, "actions">[]): PageApiCallExpr[] {
  const out: PageApiCallExpr[] = [];
  const visit = (s: StmtIR): void => {
    if (s.kind !== "variant-match") return;
    if (s.subject.kind === "call" && s.subject.callKind === "page-api-op") out.push(s.subject);
  };
  for (const host of hosts)
    for (const a of host.actions) for (const s of a.body) walkStmtsDeep(s, visit);
  return out;
}
