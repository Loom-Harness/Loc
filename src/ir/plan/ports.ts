// Ports (target-language.md §10): the decisions every target shares about a
// `port` and the calls a body makes on one.
//
//   portContract   — the port a context declares under a name.
//   bodyPorts      — the port operations a body calls, at any depth: the
//                    ports a body uses are derived, never declared.
//   outsideCallClass — whether a call reaches outside the system, and whether
//                    it is a `read` (no outside effect) or an `effect`.  One
//                    answer for resource verbs, typed api calls and port
//                    operations, so the effect-in-query error, the
//                    effect-in-transaction hint and the effect key agree.
//
// `test/system/port-plan-census.test.ts` keeps these the only readers of a
// port call's `portRef`/kind outside the expression dispatchers.

import { findVerb } from "../../util/resource-verbs.js";
import type {
  BoundedContextIR,
  ExprIR,
  PortIR,
  PortRefIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep } from "../util/walk.js";

/** The port `name` declared in `ctx`. */
export function portContract(ctx: BoundedContextIR, name: string): PortIR | undefined {
  return ctx.ports.find((p) => p.name === name);
}

/** The port a call expression invokes, or undefined when it is not a port call. */
export function portCallOf(e: ExprIR): PortRefIR | undefined {
  return e.kind === "call" && e.callKind === "port-op" ? e.portRef : undefined;
}

/** Every port operation `statements` (and `extra` expressions, such as a
 *  handler's `return` value) call, at any depth, in source order without
 *  repeats. */
export function bodyPorts(
  statements: readonly WorkflowStmtIR[],
  extra: readonly (ExprIR | undefined)[] = [],
): PortRefIR[] {
  const out = new Map<string, PortRefIR>();
  const visit = (e: ExprIR): void => {
    const ref = portCallOf(e);
    if (ref) out.set(`${ref.port}.${ref.op}`, ref);
  };
  for (const st of statements) walkWorkflowStmtExprsDeep(st, visit);
  for (const e of extra) if (e) walkExprDeep(e, visit);
  return [...out.values()];
}

/** An outside call: what it is called in a diagnostic, and whether it reads
 *  or causes an effect. */
export interface OutsideCall {
  kind: "read" | "effect";
  /** What the call reaches: a raw resource verb, a typed call on another
   *  Loom service, or a port operation. */
  via: "resource" | "api" | "port";
  /** The call as the author wrote it (`files.put(…)`, `orders POST /orders`,
   *  `PaymentGateway.charge(…)`). */
  label: string;
}

/** Whether `e` is a call that reaches outside the system: a resource verb
 *  (its verb's read/effect flag), a typed call on another service (a `GET` is
 *  a read, every other method an effect) or a port operation (as declared).
 *  Undefined for every other expression. */
export function outsideCallClass(e: ExprIR): OutsideCall | undefined {
  if (e.kind !== "call") return undefined;
  if (e.callKind === "resource-op" && e.resourceOp) {
    const op = e.resourceOp;
    return {
      kind: findVerb(op.resourceKind, op.verb)?.effect ? "effect" : "read",
      via: "resource",
      label: `${op.resourceName}.${op.verb}(…)`,
    };
  }
  if (e.callKind === "remote-api-op" && e.remoteApiOp) {
    const op = e.remoteApiOp;
    const method = op.method.toUpperCase();
    return {
      kind: method === "GET" ? "read" : "effect",
      via: "api",
      label: `${op.resourceName} ${method} ${op.path}`,
    };
  }
  if (e.callKind === "port-op") {
    return { kind: e.portRef.kind, via: "port", label: `${e.portRef.port}.${e.portRef.op}(…)` };
  }
  return undefined;
}
