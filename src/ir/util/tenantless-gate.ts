// Whether a workflow's header gate may admit a read of rows that belong to no
// tenant (docs/tenancy.md → "Workflow instances").
//
// A role belongs to one tenant, so a gate that reads one would admit any
// tenant's holder to a shared row.  Only a gate built from token permissions
// alone admits such a read: `currentUser.permissions.contains(<p>)`, joined by
// `&&` / `||`.  A permission some catalogue role grants is not a token
// permission either: inside a tenant a member's role grants are what
// `currentUser.permissions` holds (`src/ir/plan/effective-permissions.ts`).

import type { ExprIR, SystemIR } from "../types/loom-ir.js";
import { loweredSystem } from "../types/lowered.js";

export function readsTokenPermissionsOnly(gate: ExprIR | undefined, sys: SystemIR): boolean {
  if (gate === undefined) return false;
  const granted = new Set((loweredSystem(sys).roles ?? []).flatMap((r) => r.grants));
  const admits = (e: ExprIR): boolean => {
    if (e.kind === "paren") return admits(e.inner);
    if (e.kind === "binary")
      return (e.op === "&&" || e.op === "||") && admits(e.left) && admits(e.right);
    if (e.kind !== "method-call" || e.member !== "contains") return false;
    const [arg, ...rest] = e.args;
    return (
      e.receiver.kind === "member" &&
      e.receiver.member === "permissions" &&
      e.receiver.receiver.kind === "ref" &&
      e.receiver.receiver.refKind === "current-user" &&
      rest.length === 0 &&
      arg?.kind === "literal" &&
      arg.lit === "string" &&
      !granted.has(arg.value)
    );
  };
  return admits(gate);
}
