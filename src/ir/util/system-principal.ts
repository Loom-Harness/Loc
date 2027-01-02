// The system principal (ruling D1, `docs/decisions.md`
// D-REACTOR-SYSTEM-PRINCIPAL) — IR-side predicates every layer below the
// validator shares.
//
// An event reactor (a workflow's event-triggered `create(e)` starter or `on(e)`
// subscription) has no request principal, so it runs as the SYSTEM principal:
// `currentUser.isSystem` is true, every claim is empty, the tenant is the
// triggering event's, and `causedBy` names the originating user for audit.

import { PRINCIPAL_IS_SYSTEM, PRINCIPAL_ROLE } from "../../util/principal.js";
import type { ExprIR, OperationIR, WorkflowIR, WorkflowStmtIR } from "../types/loom-ir.js";
import type { HeardEvent } from "./event-key.js";
import { workflowNeedsCurrentUser } from "./op-gates.js";

/** Is this expression node `currentUser.isSystem`? */
export function isPrincipalIsSystem(e: ExprIR): boolean {
  return (
    e.kind === "member" &&
    e.member === PRINCIPAL_IS_SYSTEM &&
    e.receiver.kind === "ref" &&
    e.receiver.refKind === "current-user"
  );
}

const truth = (value: boolean): ExprIR => ({ kind: "literal", lit: "bool", value: String(value) });
const truthOf = (e: ExprIR): boolean | undefined =>
  e.kind === "literal" && e.lit === "bool" ? e.value === "true" : undefined;

/** `gate` as a person meets it: `currentUser.isSystem` is false, and what that
 *  decides is gone.  A gate only the system principal passes is the literal
 *  `false`. */
export function gateForPerson(gate: ExprIR): ExprIR {
  if (isPrincipalIsSystem(gate)) return truth(false);
  switch (gate.kind) {
    case "paren": {
      const inner = gateForPerson(gate.inner);
      return truthOf(inner) === undefined ? { ...gate, inner } : inner;
    }
    case "unary": {
      const operand = gateForPerson(gate.operand);
      const known = gate.op === "!" ? truthOf(operand) : undefined;
      return known === undefined ? { ...gate, operand } : truth(!known);
    }
    case "binary": {
      const left = gateForPerson(gate.left);
      const right = gateForPerson(gate.right);
      const l = truthOf(left);
      const r = truthOf(right);
      if (gate.op === "||" || gate.op === "&&") {
        const decides = gate.op === "||";
        if (l === decides || r === decides) return truth(decides);
        if (l !== undefined) return right;
        if (r !== undefined) return left;
      }
      if (l !== undefined && r !== undefined && (gate.op === "==" || gate.op === "!="))
        return truth((l === r) === (gate.op === "=="));
      return { ...gate, left, right };
    }
    default:
      return gate;
  }
}

/** Is this expression node `currentUser.role`? */
export function isPrincipalRoleRead(e: ExprIR): boolean {
  return (
    e.kind === "member" &&
    e.member === PRINCIPAL_ROLE &&
    e.receiver.kind === "ref" &&
    e.receiver.refKind === "current-user"
  );
}

/** Does a reactor body need the system principal bound?  The body names
 *  `currentUser` itself, or calls an operation whose hoisted gate / remaining
 *  body does — the same question a command workflow asks of its request
 *  principal, over the reactor's statements. */
export function reactorNeedsPrincipal(
  statements: readonly WorkflowStmtIR[],
  ctx: { aggregates: readonly { name: string; operations?: readonly OperationIR[] }[] },
): boolean {
  return workflowNeedsCurrentUser({ statements }, ctx);
}

/** Every event-reactor body a workflow declares — its event-triggered
 *  starters and its `on(e)` subscriptions.  Command-triggered creates
 *  run under a request principal and are not reactors. */
export function reactorBodies(
  wf: WorkflowIR,
): (HeardEvent & { label: string; statements: readonly WorkflowStmtIR[] })[] {
  const out: (HeardEvent & { label: string; statements: readonly WorkflowStmtIR[] })[] = [];
  for (const c of wf.creates) {
    if (c.triggerKind !== "event" || !c.eventRef) continue;
    out.push({
      label: `${wf.name}.create(${c.eventBinding ?? "e"}: ${c.eventRef})`,
      event: c.eventRef,
      ...(c.eventContext ? { eventContext: c.eventContext } : {}),
      statements: c.statements,
    });
  }
  for (const on of wf.subscriptions ?? []) {
    out.push({
      label: `${wf.name}.on(${on.param}: ${on.event})`,
      event: on.event,
      ...(on.eventContext ? { eventContext: on.eventContext } : {}),
      statements: on.statements,
    });
  }
  return out;
}
