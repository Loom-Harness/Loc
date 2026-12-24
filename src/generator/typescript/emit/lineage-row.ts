// The row a node writer inserts into `provenance_records` for one drained
// lineage: one definition, read by every writer (the history store, a handler's
// saves and a workflow's), so none of them can leave a column out.

import { auditRowTenant } from "../../../ir/plan/audit-snapshot.js";
import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { T } from "../ts-symbols.js";

/** The tenant whose value the lineage explains: the owner of the row that was
 *  written, not the caller's.  Null for a row no tenant owns. */
function lineageTenant(agg: AggregateIR, row: string): string {
  const t = auditRowTenant(agg);
  if (t === undefined) return "null";
  return t.kind === "self" ? `String(${row}.id)` : `${row}.${t.field}`;
}

/** The members of the inserted row.  `t` is the lineage in the emitted code;
 *  `row` is the saved aggregate and `request` the request context. */
export function lineageRowMembers(agg: AggregateIR, row: string, request: string): string[] {
  return [
    `traceId: ${T.randomUUID}(),`,
    "snapshotId: t.snapshotId,",
    "targetType: t.target.type,",
    "field: t.target.field,",
    "inputs: t.inputs,",
    "computedValue: t.computedValue,",
    "at: new Date(),",
    `correlationId: ${request}?.correlationId ?? null,`,
    `scopeId: ${request}?.scopeId ?? null,`,
    `actorId: ${request}?.actorId ?? null,`,
    `parentId: ${request}?.parentId ?? null,`,
    `tenantId: ${lineageTenant(agg, row)},`,
  ];
}
