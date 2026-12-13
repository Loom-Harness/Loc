// `snapshot(x)` / `changes(a, b)` — what an aggregate snapshot holds and how
// two of them compare.
//
// A snapshot is the aggregate's declared wire record (`<Agg>Response`) without
// the stamp churn (`managed` / `token` rows) and with each `sensitive(…)` row
// reduced to whether it changed: the value never enters a snapshot, so it can
// never reach a store that keeps one (`src/ir/plan/audit-snapshot.ts`).
// `internal` and `secret` fields are not rows of the response, so they are
// absent by construction.  A mask travels with the member, as it does on the
// history entry (`maskedHistoryFields`).
//
// `changes(a, b)` lists one entry per member whose value differs.  A member
// absent on either side reads as absent (null), so snapshots taken before and
// after a field was added or removed still compare.  A reduced member is
// listed, with no values, when the later snapshot says it changed.
//
// The targets render these facts in their own idiom; none re-derives them.

import type { AggregateIR, BoundedContextIR, PayloadIR, WireField } from "../types/loom-ir.js";
import { historyDiffFields } from "../util/audit-history.js";
import { forEachContextExpr } from "../util/model-exprs.js";
import { auditSensitiveFields } from "./audit-snapshot.js";

/** What a reduced (`sensitive`) member holds in a snapshot, in place of its
 *  value: `{ "$changed": <changed since the prior row, or null when no prior
 *  row was given>, "$set": <holds a value> }`.  The object is self-describing,
 *  so `changes` reads a snapshot written before or after the field became
 *  `sensitive` without being told which fields are.  `changes` lists a reduced
 *  member (with no values) when `$changed` is true, or when `$changed` is null
 *  and the earlier snapshot is absent (a first snapshot) and `$set` is true. */
export const SNAPSHOT_REDUCED_KEY = "$changed";
export const SNAPSHOT_SET_KEY = "$set";

/** One member of an aggregate's snapshot record. */
export interface SnapshotMember {
  readonly name: string;
  /** The wire row the member reads (its type, its mask). */
  readonly wire: WireField;
  /** A `sensitive(…)` member: the snapshot holds whether it changed, never the
   *  value. */
  readonly sensitive: boolean;
}

/** The members of `agg`'s snapshot record, in wire order.  Empty for an
 *  aggregate with no declared response (it has no read contract to snapshot). */
export function snapshotMembers(
  payloads: readonly PayloadIR[],
  agg: AggregateIR,
): SnapshotMember[] {
  const tagged = new Set(auditSensitiveFields(agg));
  return historyDiffFields(payloads, agg).map((wire) => ({
    name: wire.name,
    wire,
    sensitive: tagged.has(wire.name),
  }));
}

/** The aggregates of `ctx` a `snapshot` or `changes` call names. */
export function snapshottedAggregates(ctx: BoundedContextIR): ReadonlySet<string> {
  const out = new Set<string>();
  forEachContextExpr(ctx, ({ expr }) => {
    if (expr.kind === "call" && expr.stdlibSnapshot) out.add(expr.stdlibSnapshot.aggregate);
  });
  return out;
}
