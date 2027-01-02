// The row a node writer inserts into `provenance_records` for one drained
// lineage: one definition for the history store and a handler's saves, so neither
// can leave a column out.

import { auditRowTenant } from "../../../ir/plan/audit-snapshot.js";
import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { RUNTIME_ROW_TENANT } from "../../../util/tenant-names.js";
import { T } from "../ts-symbols.js";

/** The tenant whose value the lineage explains: the owner of the row that was
 *  written, not the caller's.  Null for a row no tenant owns. */
function lineageTenant(agg: AggregateIR, row: string): string {
  const t = auditRowTenant(agg);
  if (t === undefined) return "null";
  return t.kind === "self" ? `String(${row}.id)` : `${row}.${t.field}`;
}

/** The members of the inserted row, spelled over names of the emitted code:
 *  `entry` is the lineage, `row` the saved aggregate and `trace` the ids of
 *  the running frame (`traceIds`) and the user who writes. */
export function lineageRowMembers(
  agg: AggregateIR,
  entry: string,
  row: string,
  trace: string,
): string[] {
  return [
    `traceId: ${T.randomUUID}(),`,
    `snapshotId: ${entry}.snapshotId,`,
    `targetType: ${entry}.target.type,`,
    `targetId: String(${row}.id),`,
    `field: ${entry}.target.field,`,
    `inputs: ${entry}.inputs,`,
    `computedValue: ${entry}.computedValue,`,
    "at: new Date(),",
    `correlationId: ${trace}.correlationId,`,
    `scopeId: ${trace}.scopeId,`,
    `actorId: ${trace}.actorId,`,
    `parentId: ${trace}.parentId,`,
    `${RUNTIME_ROW_TENANT}: ${lineageTenant(agg, row)},`,
  ];
}
