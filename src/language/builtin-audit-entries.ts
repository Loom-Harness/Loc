// The built-in audit-store library (one of the built-in libraries,
// `builtin-libraries.ts`).  A context that uses the audit store owns an
// `audit_entries` table of its own and sees, built from `AUDIT_ENTRY_STORE`
// (`src/util/builtin-aggregates.ts`):
//
//   enum AuditKind { change, read, disclosure }
//   aggregate AuditEntry with appendOnly {
//     kind: AuditKind  targetType: string  targetId: string  action: string
//     commandId: string  before: json?  after: json?  fields: json?
//     actor: json?  operatingOrg: string?  at: datetime
//   }
//   repository AuditEntries for AuditEntry
//   response AuditEntryResponse { …the same fields… }
//
// Under a `tenancy by` system the aggregate is tenant-owned, as for the
// dead-letter library.  Rows are written once (`appendOnly`: every update and
// delete is refused) and by the machinery only: Loom code never writes one
// (`loom.builtin-readonly`).

import { type AstNode, AstUtils } from "langium";
import { enumDecl } from "../macros/api/index.js";
import { AUDIT_STORE } from "../util/builtin-aggregates.js";
import {
  AUDIT_ENTRIES,
  AUDIT_ENTRY_AGGREGATE,
  AUDIT_KIND,
  AUDIT_KINDS,
} from "../util/builtin-type-names.js";
import { builtinAggregateMembers } from "./builtin-dead-letters.js";
import { type BoundedContext, isLValue, isNameRef, isPolicyReadRule } from "./generated/ast.js";

/** Does `ctx` use the audit store, and so own an `audit_entries` table?  The
 *  one predicate that decides it: today a context uses it by gating its read
 *  (`policy { read AuditEntry requires … }`) or by reading its repository
 *  (`AuditEntries.all()`).  `AuditEntry` is also the keyword of the history
 *  record type, so a type position never counts as a use. */
export function usesAuditStore(ctx: BoundedContext): boolean {
  return AstUtils.streamAllContents(ctx).some(
    (n) =>
      (isNameRef(n) && n.name === AUDIT_ENTRIES) ||
      (isLValue(n) && n.head === AUDIT_ENTRIES) ||
      (isPolicyReadRule(n) && n.target === AUDIT_ENTRY_AGGREGATE),
  );
}

/** The audit library's declarations, built fresh. */
export function auditStoreMembers(tenant: boolean): AstNode[] {
  return [enumDecl(AUDIT_KIND, AUDIT_KINDS), ...builtinAggregateMembers(AUDIT_STORE, tenant)];
}
