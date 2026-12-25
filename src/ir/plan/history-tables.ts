// The audit and provenance history tables: which contexts keep one, and in
// which schema.
//
// Each context with an audited target keeps its own append-only
// `audit_records` table, and each context with a `provenanced` field its own
// `provenance_records`, in the context's schema — recorded in the context's
// migration chain, so the context's history moves with it.  A row goes to the
// table of the TARGET aggregate's context.  The migration builder creates the
// tables from this answer and every backend's writers address them by it, so
// the DDL and the writers cannot disagree on where a row lands.

import type { BoundedContextIR, DeclaredSystemIR, SystemIR } from "../types/loom-ir.js";
import { contextHasAuditedTarget } from "../util/audit-capability.js";
import { contextsHaveProvenancedField } from "../util/prov-id.js";
import { resolveContextSchema } from "../util/resolve-datasource.js";

export type HistoryKind = "audit" | "provenance";

/** Whether `ctx` keeps a history table of `kind`.  The provenance gate counts
 *  part fields too (`contextsHaveProvenancedField`), the one the node Drizzle
 *  schema uses, so the migration and every ORM mapping agree. */
export function keepsHistory(ctx: BoundedContextIR, kind: HistoryKind): boolean {
  return kind === "audit" ? contextHasAuditedTarget(ctx) : contextsHaveProvenancedField([ctx]);
}

/** The distinct schemas of the `kind` history tables of `contexts`, in
 *  context order — one per context that keeps one, two contexts bound to one
 *  schema sharing it. */
export function historySchemas(
  contexts: readonly BoundedContextIR[],
  sys: Pick<SystemIR, "dataSources">,
  kind: HistoryKind,
): string[] {
  const out: string[] = [];
  for (const c of contexts) {
    if (!keepsHistory(c, kind)) continue;
    const schema = resolveContextSchema(c, sys as DeclaredSystemIR);
    if (!out.includes(schema)) out.push(schema);
  }
  return out;
}
