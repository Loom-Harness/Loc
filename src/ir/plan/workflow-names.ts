// The names a body reads and binds.  Backends that reject an unused local
// (`ruff` F841, `mix compile --warnings-as-errors`) bind only what is read, and
// one that declares its locals up front (Java) needs every name the body binds.
// A reader that missed a statement kind dropped a binding the emitted code still
// named (an undefined variable), and one that missed a read kept a binding the
// linter rejects.

import type { ExprIR, RefKind, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";

/** The names of every `ref` read in `statements` (and in `extra` expressions,
 *  such as a create's result value), at any depth — only refs of `refKind`
 *  when one is given. */
export function refsRead(
  statements: readonly WorkflowStmtIR[],
  extra: readonly (ExprIR | undefined)[] = [],
  refKind?: RefKind,
): Set<string> {
  const out = new Set<string>();
  const visit = (e: ExprIR): void => {
    if (e.kind === "ref" && (refKind === undefined || e.refKind === refKind)) out.add(e.name);
  };
  for (const st of statements) walkWorkflowStmtExprsDeep(st, visit);
  for (const e of extra) walkExprDeep(e, visit);
  return out;
}

/** Every `param`-kind name a command entry reads: in its statements, or in
 *  the value its tail `return` answers, which is held apart from them.
 *
 *  Rides `walk.ts` (through `refsRead`), so a param read only inside a `match`
 *  arm or an `if-let` branch is still seen. */
export function paramsRead(entry: {
  readonly statements: readonly WorkflowStmtIR[];
  readonly returnValue?: ExprIR;
}): Set<string> {
  return refsRead(entry.statements, [entry.returnValue], "param");
}

/** Every name `statements` use: each `ref` read (`refsRead`) plus each
 *  `op-call` receiver, which names the bound aggregate outside any expression
 *  (`order.confirm()` carries `target: "order"`). */
export function namesUsed(
  statements: readonly WorkflowStmtIR[],
  extra: readonly (ExprIR | undefined)[] = [],
): Set<string> {
  const out = refsRead(statements, extra);
  for (const st of statements) {
    walkWorkflowStmtsDeep(st, (s) => {
      if (s.kind === "op-call") out.add(s.target);
    });
  }
  return out;
}

/** Every name a body binds as a local — `let` (expr / repo / factory / run),
 *  the result of an operation or a `send`, `for-each` and `if-let` variables,
 *  and the present arm of a `T?` match — in first-seen order.  Exhaustive over
 *  `WorkflowStmtIR`, so a new binding kind is a compile error here. */
export function namesBound(bodies: readonly (readonly WorkflowStmtIR[])[]): string[] {
  const out = new Set<string>();
  for (const body of bodies) {
    for (const top of body) {
      walkWorkflowStmtsDeep(top, (s) => {
        switch (s.kind) {
          case "factory-let":
          case "repo-let":
          case "repo-run":
          case "expr-let":
          case "history-let":
          case "event-stream-let":
          case "instance-let":
          case "projection-let":
            out.add(s.name);
            break;
          case "for-each":
          case "if-let":
            out.add(s.var);
            break;
          // A tagged arm's binding is a pattern variable, not a local.
          case "variant-match":
            if (s.subjectShape === "absence") {
              for (const arm of s.arms) if (arm.binding) out.add(arm.binding);
            }
            break;
          case "repo-delete":
          case "if":
          case "precondition":
          case "requires":
          case "emit":
          case "assign":
          case "resource-call":
          case "domain-service-call":
          case "fail":
          case "not-found":
          case "with-user":
          case "with-tenant":
            break;
          case "op-call":
          case "send":
            if (s.result) out.add(s.result.name);
            break;
          default: {
            const _exhaustive: never = s;
            void _exhaustive;
          }
        }
      });
    }
  }
  return [...out];
}
