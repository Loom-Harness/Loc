// The `override` entries: an `AuditEntry` for every tenant a body enters with
// `with currentTenant = x { … }`.
//
// A block records that it was entered in the audit store of its own context,
// under the tenant it entered, as the access record does for a switch: that
// tenant's auditor sees who came in (`src/ir/plan/history-actor.ts` hides an
// actor from another tenant).  A context that does not use the store keeps the
// `tenant-override` log line alone.
//
// Entering happened whether or not the block's writes were kept, so the entry
// survives a rollback: the target queues it until the outermost transaction has
// settled.
//
// The entry's `action` and `commandId` name the running command, so a context
// that records overrides runs its entries in one (`contextReadsCommand`).

import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { eachContextBody } from "../util/bodies.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";

/** The `kind` value of such an entry. */
export const OVERRIDE_KIND = "override";

/** Whether the `with currentTenant` blocks of `ctx` are recorded: it holds one,
 *  and it uses the audit store. */
export function recordsOverrides(ctx: BoundedContextIR): boolean {
  return (
    ctx.aggregates.some((a) => a.builtin && a.name === AUDIT_ENTRY_AGGREGATE) && entersTenant(ctx)
  );
}

/** Whether a body of `ctx` holds a `with currentTenant` block. */
export const entersTenant = (ctx: BoundedContextIR): boolean =>
  holdsBlock(ctx, (st) => st.kind === "with-tenant");

/** Whether a body of `ctx` holds a block whose reads its caller may not make: one that
 *  enters another tenant or runs as a service principal.  A refusal raised in it is
 *  answered without the values its rule read. */
export const readsForAnother = (ctx: BoundedContextIR): boolean =>
  holdsBlock(
    ctx,
    (st) =>
      st.kind === "with-tenant" || (st.kind === "with-user" && st.principal.kind === "service"),
  );

function holdsBlock(ctx: BoundedContextIR, is: (st: WorkflowStmtIR) => boolean): boolean {
  let found = false;
  eachContextBody(ctx, {}, (b) => {
    if (b.form !== "workflow") return;
    for (const root of b.stmts) {
      walkWorkflowStmtsDeep(root, (st) => {
        if (is(st)) found = true;
      });
    }
  });
  return found;
}
