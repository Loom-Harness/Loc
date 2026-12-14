// `snapshot(x)` / `changes(a, b)` — what an aggregate snapshot holds and how
// two of them compare.
//
// A snapshot is the aggregate's declared wire record (`<Agg>Response`) without
// the stamp churn (`managed` / `token` rows); a `sensitive(…)` row enters it in
// the form `snapshotMemberForm` names.  `internal` and `secret` fields are not
// rows of the response, so they are absent by construction.  A mask travels with the member, as it does on the
// history entry (`maskedHistoryFields`).
//
// `changes(a, b)` lists one entry per member whose value differs.  A member
// absent on either side reads as absent (null), so snapshots taken before and
// after a field was added or removed still compare.
//
// The targets render these facts in their own idiom; none re-derives them.

import type { AggregateIR, BoundedContextIR, PayloadIR, WireField } from "../types/loom-ir.js";
import { historyDiffFields } from "../util/audit-history.js";
import { forEachContextExpr } from "../util/model-exprs.js";
import { auditSensitiveFields } from "./audit-snapshot.js";

/** How a `sensitive(…)` member enters a snapshot.  The one place that
 *  decision is made: a target renders whatever form this names.  The member
 *  is held by value, in the snapshot's own type, and a record that outlives
 *  the request stores it in clear (`changeAudited`'s `AuditEntry.before` /
 *  `after`): in `version 1` the trail is guarded by `read AuditEntry`, not by
 *  sealing the value under the data subject's key. */
export type SnapshotMemberForm = { readonly kind: "value" };

export function snapshotMemberForm(_member: SnapshotMember): SnapshotMemberForm {
  return { kind: "value" };
}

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
