// The rules a client checks before sending a membership's create: read off the
// preconditions the `tenantMembership` entry writes on its aggregate
// (`AggregateIR.activeUniqueKey` marks it), so the form and the server agree by
// construction.

import type { AggregateIR, ExprIR, OperationIR, StmtIR } from "../types/loom-ir.js";
import { canonicalCreate } from "../util/canonical-lifecycle.js";

type Precondition = Extract<StmtIR, { kind: "precondition" }>;

/** True of a disjunct that reads only the caller: no signed-in person at a form
 *  is the system principal it names. */
function isCallerTest(e: ExprIR): boolean {
  if (e.kind === "paren") return isCallerTest(e.inner);
  return e.kind === "member" && e.receiver.kind === "ref" && e.receiver.name === "currentUser";
}

/** `e` without its caller disjuncts. */
function asTheClientSeesIt(e: ExprIR): ExprIR {
  if (e.kind === "paren") return { ...e, inner: asTheClientSeesIt(e.inner) };
  if (e.kind !== "binary" || e.op !== "||") return e;
  if (isCallerTest(e.left)) return asTheClientSeesIt(e.right);
  if (isCallerTest(e.right)) return asTheClientSeesIt(e.left);
  return { ...e, left: asTheClientSeesIt(e.left), right: asTheClientSeesIt(e.right) };
}

function preconditions(op: OperationIR | null | undefined): Precondition[] {
  return op?.statements.filter((s): s is Precondition => s.kind === "precondition") ?? [];
}

/** The membership create's preconditions as a client checks them; none for any
 *  other aggregate. */
export function membershipCreateRules(agg: AggregateIR): Precondition[] {
  if (!agg.activeUniqueKey) return [];
  return preconditions(canonicalCreate(agg)).map((p) => ({
    ...p,
    expr: asTheClientSeesIt(p.expr),
  }));
}
