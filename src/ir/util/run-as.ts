// Who the statements of a body run as.
//
// `with currentUser = Booker { … }` runs its block as the declared service principal
// `Booker`, so a gate in it is judged for `Booker`, where the block runs.  Every other
// statement runs as the body's own caller, the block of `with currentUser = cause`
// included: the cause of a request is the user who made it.

import type { WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtChildren } from "./walk.js";

/** Visits every statement of a body, at any depth, with the service principal it runs
 *  as: the innermost `with currentUser` block decides, and `undefined` is the caller. */
export function walkStmtsRunAsDeep(
  statements: readonly WorkflowStmtIR[],
  visit: (s: WorkflowStmtIR, service: string | undefined) => void,
  service?: string,
): void {
  for (const s of statements) {
    visit(s, service);
    const within = s.kind === "with-user" ? serviceOf(s) : service;
    walkWorkflowStmtChildren(s, {
      workflowStmt: (c) => walkStmtsRunAsDeep([c], visit, within),
    });
  }
}

type WithUser = Extract<WorkflowStmtIR, { kind: "with-user" }>;
const serviceOf = (s: WithUser): string | undefined =>
  s.principal.kind === "service" ? s.principal.name : undefined;

/** `statements` with `each` applied to the body of every block that runs as a service
 *  principal, inner blocks first.  Answers `statements` itself when nothing changed. */
export function mapServiceBlocks(
  statements: WorkflowStmtIR[],
  each: (body: WorkflowStmtIR[]) => WorkflowStmtIR[],
): WorkflowStmtIR[] {
  let changed = false;
  const out = statements.map((s) => {
    const next = mapNested(s, (body) => mapServiceBlocks(body, each));
    const done =
      next.kind === "with-user" && serviceOf(next) !== undefined
        ? { ...next, body: each(next.body) }
        : next;
    if (done.kind !== "with-user" || done.body !== (s as WithUser).body) {
      if (done !== s) changed = true;
      return done;
    }
    return s;
  });
  return changed ? out : statements;
}

/** `s` with `each` applied to its nested statement lists; `s` itself when none changed. */
function mapNested(
  s: WorkflowStmtIR,
  each: (body: WorkflowStmtIR[]) => WorkflowStmtIR[],
): WorkflowStmtIR {
  switch (s.kind) {
    case "for-each":
    case "with-user":
    case "with-tenant": {
      const body = each(s.body);
      return body === s.body ? s : { ...s, body };
    }
    case "if":
    case "if-let": {
      const thenBody = each(s.thenBody);
      const elseBody = s.elseBody && each(s.elseBody);
      if (thenBody === s.thenBody && elseBody === s.elseBody) return s;
      return { ...s, thenBody, ...(elseBody ? { elseBody } : {}) };
    }
    case "variant-match": {
      const arms = s.arms.map((a) => {
        const body = each(a.body);
        return body === a.body ? a : { ...a, body };
      });
      const elseBody = s.elseBody && each(s.elseBody);
      if (elseBody === s.elseBody && arms.every((a, i) => a === s.arms[i])) return s;
      return { ...s, arms, ...(elseBody ? { elseBody } : {}) };
    }
    case "precondition":
    case "requires":
    case "emit":
    case "factory-let":
    case "repo-let":
    case "repo-run":
    case "repo-delete":
    case "expr-let":
    case "history-let":
    case "event-stream-let":
    case "instance-let":
    case "projection-let":
    case "assign":
    case "op-call":
    case "resource-call":
    case "domain-service-call":
    case "send":
    case "not-found":
    case "fail":
      return s;
    default: {
      const _exhaustive: never = s;
      return _exhaustive;
    }
  }
}

/** The statements a body's own caller runs: `statements` without what its blocks run as
 *  a service principal.  A `with currentUser = cause` block in such a block runs as the
 *  caller again, so its statements stand in the block's place.  For asking what the
 *  caller reads or owes, not for rendering. */
export function callerStatements(statements: readonly WorkflowStmtIR[]): WorkflowStmtIR[] {
  return statements.flatMap((s) => {
    if (s.kind === "with-user" && serviceOf(s) !== undefined) return causeBlocks(s.body);
    return [mapNested(s, (body) => sameOr(body, callerStatements(body)))];
  });
}

/** The statements of a block's `body` that run as the block's own principal: without
 *  every nested `with currentUser` block. */
export function blockStatements(body: readonly WorkflowStmtIR[]): WorkflowStmtIR[] {
  return body.flatMap((s) =>
    s.kind === "with-user" ? [] : [mapNested(s, (b) => sameOr(b, blockStatements(b)))],
  );
}

const sameOr = (a: WorkflowStmtIR[], b: WorkflowStmtIR[]): WorkflowStmtIR[] =>
  a.length === b.length && a.every((s, i) => s === b[i]) ? a : b;

/** The outermost `with currentUser = cause` blocks of `body`, each reduced to what the
 *  caller runs in it. */
function causeBlocks(body: readonly WorkflowStmtIR[]): WorkflowStmtIR[] {
  return body.flatMap((s) => {
    if (s.kind === "with-user" && serviceOf(s) === undefined) return callerStatements([s]);
    const out: WorkflowStmtIR[] = [];
    walkWorkflowStmtChildren(s, { workflowStmt: (c) => out.push(...causeBlocks([c])) });
    return out;
  });
}
