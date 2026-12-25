// Who acted, as a read of the built-in `AuditEntry` store shows them.
//
// An entry belongs to the tenant of the audited row, so that tenant reads it,
// and its `actor` is the stored copy of the caller.  The rule is the history
// read's (`history-actor.ts`), applied to the entry's own tenant: another
// tenant's caller is an opaque id, never their raw id, role, permissions or
// home tenant.
//
// It is applied where the rows are loaded, so every read has it: the list and
// by-id routes, a criterion read and a handler that takes `.actor` off a row.
// `before` / `after` are shown as recorded (`docs/target-language.md`, the
// `changeAudited` row).

import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import type { AggregateIR } from "../types/loom-ir.js";
import type { HistoryActorHosts } from "./history-actor.js";
import { type ScopeTenant, scopeTenant } from "./tenant-scope.js";

/** The column of `agg`'s rows naming the tenant whose view decides their
 *  actors, or `undefined` when `agg` is not the audit store or the deployable
 *  resolves no actors (`hosts`, from `historyActorsOn`). */
export function auditEntryActorTenant(
  hosts: HistoryActorHosts | undefined,
  agg: AggregateIR,
): Extract<ScopeTenant, { kind: "column" }> | undefined {
  if (!hosts || agg.name !== AUDIT_ENTRY_AGGREGATE) return undefined;
  const tenant = scopeTenant(agg);
  return tenant?.kind === "column" ? tenant : undefined;
}
