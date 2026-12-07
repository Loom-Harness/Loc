import type { EnrichedBoundedContextIR, UserIR } from "../../../ir/types/loom-ir.js";
import { aggHasAuditedTarget } from "../../../ir/util/audit-capability.js";
import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";
import { pyInstantColumnType } from "../codec-spelling.js";
import { authModule, PY_FILES, PYM } from "../layout.js";
import { renderPyAuditHistoryModule } from "./audit-history.js";

/** The `current_user_var` import line, spliced in only on an authed system. */
const AUTH_USER_IMPORT = `from ${authModule("user")} import current_user_var`;

// ---------------------------------------------------------------------------
// Per-operation audit runtime — Python / FastAPI counterpart of the Hono
// `audit_records` table + the .NET `AuditRecord` / `IAuditWriter` pair + the
// Java `AuditRecord` JPA row.  Emitted only when a served context declares at
// least one `audited` operation (gated on the op, never on a backend
// allowlist).
//
//   - `AuditRecordRow` (SQLAlchemy model) — the append-only history table.
//     The route persists the record through the aggregate repository's
//     `record_audit(...)` helper INSIDE the request's own session, so the
//     audit row commits in the SAME transaction as the aggregate's state
//     change (atomic — both commit or roll back together, mirroring the Hono
//     transactional route + the .NET IAuditWriter unit-of-work staging + the
//     Java service insert).
//
// The per-operation capture (before/after wire snapshots either side of the
// mutation + the record persist) is emitted by routes-builder.ts +
// repository-builder.ts; this module owns the shared model.  It lands in
// `app/platform/db/audit.py`.  The DDL ships as one LATE hand-emitted migration
// (`emit/migrations.ts`, `emitPythonAuditMigration`) — audit is NOT part of
// the shared MigrationsIR.
// ---------------------------------------------------------------------------

// NOTE: there is deliberately no `auditedOpsOf` / `aggHasAuditedOp` helper
// here or in the .NET / Java siblings.  The real gate is `routes-builder.ts`'s
// inline `op.audited` reads; a parallel helper nothing calls drifts from them
// and reads as a shared seam it is not.
/** True iff any aggregate in the given contexts carries an `audited` command
 *  action — operation, lifecycle create, OR destroy (the SHARED predicate).
 *  Gates the shared runtime file + the audit_records DDL so a
 *  lifecycle-only-audited aggregate still gets the table. */
export function contextsHaveAudit(contexts: EnrichedBoundedContextIR[]): boolean {
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (aggHasAuditedTarget(agg)) return true;
    }
  }
  return false;
}

/** `app/platform/db/audit.py` — the append-only audit SQLAlchemy model.  Mirrors the
 *  Hono `audit_records` Drizzle table / the .NET / Java AuditRecord
 *  column-for-column: snake_case columns, jsonb on the actor / before / after
 *  blobs, indexes on (target_type, target_id) + (correlation_id). */
function renderPyAudit(user: UserIR | undefined, schema: string | undefined): string {
  // The audit row's `actor` (RS-45): the request principal in its DECLARED
  // `user { … }` shape, by declared name — the `/auth/me` projection — or
  // None when no principal is bound (and always None without auth).
  const actorBody = user
    ? [
        `    user = current_user_var.get()`,
        `    if user is None:`,
        `        return None`,
        `    return {`,
        ...user.fields.map((f) => `        ${JSON.stringify(f.name)}: user.${snake(f.name)},`),
        `    }`,
      ]
    : [`    return None`];
  return lines(
    `"""Per-operation audit runtime — the append-only history model.`,
    ``,
    `Emitted only when a served context declares an \`audited\` operation.  One`,
    `row per successful audited operation, persisted in the SAME session as the`,
    `aggregate save (atomic).  before/after are the wire-DTO snapshots either`,
    `side of the mutation.  The record is append-only; the operation response`,
    `never carries it, but an audited aggregate serves its trail at`,
    `GET /<aggregates>/{id}/history (see ${PY_FILES.auditHistoryLog})."""`,
    ``,
    `from datetime import datetime`,
    ``,
    `from sqlalchemy import DateTime, Index, Text`,
    `from sqlalchemy.dialects.postgresql import JSONB`,
    `from sqlalchemy.orm import Mapped, mapped_column`,
    ``,
    user ? AUTH_USER_IMPORT : null,
    `from ${PYM.dbSchema} import Base`,
    ``,
    ``,
    `def audit_actor() -> dict[str, object] | None:`,
    `    """The audit row's actor: the principal in its declared user shape."""`,
    ...actorBody,
    ``,
    ``,
    `class AuditRecordRow(Base):`,
    `    __tablename__ = "audit_records"`,
    `    __table_args__ = (`,
    `        Index("audit_records_target_idx", "target_type", "target_id"),`,
    `        Index("audit_records_correlation_idx", "correlation_id"),`,
    ...(schema !== undefined ? [`        {"schema": ${JSON.stringify(schema)}},`] : []),
    `    )`,
    ``,
    `    audit_id: Mapped[str] = mapped_column(Text, primary_key=True)`,
    `    operation_id: Mapped[str] = mapped_column(Text)`,
    `    action: Mapped[str] = mapped_column(Text)`,
    `    target_type: Mapped[str] = mapped_column(Text)`,
    `    target_id: Mapped[str] = mapped_column(Text)`,
    `    actor: Mapped[object | None] = mapped_column(JSONB)`,
    // Nullable, matching the shared `auditTableShape`: a lifecycle action has
    // one side only.  The writer passes a JSON `null` literal today, but the
    // READ side (entity history) must be able to type it as absent.
    `    before: Mapped[object | None] = mapped_column(JSONB)`,
    `    after: Mapped[object | None] = mapped_column(JSONB)`,
    `    at: Mapped[datetime] = mapped_column(${pyInstantColumnType()})`,
    `    status: Mapped[str] = mapped_column(Text)`,
    `    correlation_id: Mapped[str | None] = mapped_column(Text)`,
    `    scope_id: Mapped[str | None] = mapped_column(Text)`,
    `    parent_id: Mapped[str | None] = mapped_column(Text)`,
    ``,
  );
}

/** Emit the audit SDK model when any audited op exists.  No-op otherwise
 *  (keeps non-audit projects byte-identical). */
export function emitPyAudit(
  contexts: EnrichedBoundedContextIR[],
  out: Map<string, string>,
  /** The system's `user { … }` block when this deployable is authenticated. */
  user?: UserIR,
  /** The schema of the context the table audits (`historySchemas`); a
   *  deployable writes one such table. */
  schema?: string,
): void {
  if (!contextsHaveAudit(contexts)) return;
  out.set(PY_FILES.dbAudit, renderPyAudit(user, schema));
  // Entity history (docs/audit.md) — the shared shape + helpers the per-aggregate
  // mappers call.  Emitted whenever any served repository carries the
  // enrichment-derived history read, which is the same condition the routes
  // builder gates its import on.
  if (contexts.some((c) => c.repositories.some((r) => r.historyFind !== undefined))) {
    out.set(PY_FILES.auditHistoryLog, renderPyAuditHistoryModule());
  }
}
