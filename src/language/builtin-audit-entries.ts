// The built-in audit-store library (one of the built-in libraries,
// `builtin-libraries.ts`).  A context that uses the audit store owns an
// `audit_entries` table of its own and sees, built from `AUDIT_ENTRY_STORE`
// (`src/util/builtin-aggregates.ts`):
//
//   enum AuditKind { change, read, disclosure, override }
//   aggregate AuditEntry is appendOnly {
//     kind: AuditKind  targetType: string  targetId: string  action: string
//     commandId: string  before: json?  after: json?  fields: json?
//     subjectType: string?  subjectId: string?
//     actor: json?  operatingTenant: string?
//     correlationId: string?  at: datetime
//   }
//   repository AuditEntryRepository for AuditEntry
//   response AuditEntryResponse { …the same fields… }
//
// Under a system with a tenancy the aggregate is tenant-owned, as for the
// dead-letter library.  Rows are written once (`appendOnly`: every update and
// delete is refused).  The one write Loom code makes is an observer's append
// (`AuditEntry.create(…)` in an `observe` body, as `changeAudited` does); the
// runtime itself writes the `override` entry of a `with currentTenant` block;
// every other write is refused (`loom.builtin-readonly`).

import { type AstNode, AstUtils } from "langium";
import { enumDecl } from "../macros/api/index.js";
import { AUDIT_STORE } from "../util/builtin-aggregates.js";
import {
  AUDIT_ENTRY_AGGREGATE,
  AUDIT_ENTRY_REPOSITORY,
  AUDIT_KIND,
  AUDIT_KINDS,
} from "../util/builtin-type-names.js";
import { builtinAggregateMembers } from "./builtin-dead-letters.js";
import { builtinDecl } from "./builtin-libraries.js";
import {
  type Aggregate,
  type BoundedContext,
  isAggregate,
  isCriterion,
  isLValue,
  isNameRef,
  isPolicyReadRule,
  isPrimitiveType,
  isRetrieval,
  type TypeRef,
} from "./generated/ast.js";

/** Is `t` the `AuditEntry` keyword type? */
export function isAuditEntryKeyword(t: TypeRef | undefined): boolean {
  return !!t && isPrimitiveType(t.base) && t.base.name === AUDIT_ENTRY_AGGREGATE;
}

/** The built-in `AuditEntry` aggregate a criterion's or retrieval's `of
 *  AuditEntry` names: in that position the keyword is the aggregate, not the
 *  history record.  `undefined` when the context does not carry the library. */
export function auditEntryCandidate(node: AstNode): Aggregate | undefined {
  const decl = builtinDecl(AUDIT_ENTRY_AGGREGATE, node);
  return decl && isAggregate(decl) ? decl : undefined;
}

/** Does `ctx` use the audit store, and so own an `audit_entries` table?  The
 *  one predicate that decides it: a context uses it by gating its read
 *  (`policy { read AuditEntry requires … }`), by reading it (`AuditEntry.all()`) or by appending to it (`AuditEntry.create(…)`, a
 *  statement only an observer may write).  `AuditEntry` is also the keyword
 *  of the history record type, so a type position never counts as a use. */
export function usesAuditStore(ctx: BoundedContext): boolean {
  return AstUtils.streamAllContents(ctx).some(
    (n) =>
      (isNameRef(n) && [AUDIT_ENTRY_AGGREGATE, AUDIT_ENTRY_REPOSITORY].includes(n.name)) ||
      (isLValue(n) && [AUDIT_ENTRY_AGGREGATE, AUDIT_ENTRY_REPOSITORY].includes(n.head)) ||
      (isPolicyReadRule(n) && n.target === AUDIT_ENTRY_AGGREGATE) ||
      ((isCriterion(n) || isRetrieval(n)) && isAuditEntryKeyword(n.target)),
  );
}

/** The audit library's declarations, built fresh. */
export function auditStoreMembers(registry?: string): AstNode[] {
  return [enumDecl(AUDIT_KIND, AUDIT_KINDS), ...builtinAggregateMembers(AUDIT_STORE, registry)];
}
