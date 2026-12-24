// `snapshot(x)` / `changes(a, b)` — what an aggregate snapshot holds and how
// two of them compare.
//
// A snapshot is the aggregate's declared wire record (`<Agg>Response`) without
// the stamp churn (`managed` / `token` rows); a `sensitive(…)` row enters it in
// the form `snapshotMemberForm` names.  `internal` and `secret` fields are not
// rows of the response, so they are absent by construction.  A mask travels with the member, also of a
// change-audited aggregate, whose history shows its values as recorded.
//
// `changes(a, b)` lists one entry per member whose value differs.  A member
// absent on either side reads as absent (null), so snapshots taken before and
// after a field was added or removed still compare.
//
// The targets render these facts in their own idiom; none re-derives them.

import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import type { AggregateIR, BoundedContextIR, PayloadIR, WireField } from "../types/loom-ir.js";
import { snapshotFields } from "../util/audit-history.js";
import { forEachContextExpr } from "../util/model-exprs.js";
import { type SensitiveScope, sensitivePaths } from "./sensitive-paths.js";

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
  /** A member that is, or holds, a `sensitive(…)` field. */
  readonly sensitive: boolean;
}

/** The members of `agg`'s snapshot record, in wire order.  Empty for an
 *  aggregate with no declared response (it has no read contract to snapshot). */
export function snapshotMembers(
  ctx: SensitiveScope & { readonly payloads: readonly PayloadIR[] },
  agg: AggregateIR,
): SnapshotMember[] {
  const tagged = new Set(sensitivePaths(agg, ctx).map((p) => p.path[0]));
  return snapshotFields(ctx.payloads, agg).map((wire) => ({
    name: wire.name,
    wire,
    sensitive: tagged.has(wire.name),
  }));
}

/** The columns that hold a recorded row as it was: a whole `snapshot(row)`
 *  written there needs none of the row's `mask unless`.  The trail shows what
 *  was recorded and re-masks nothing, so `read AuditEntry` is the grant to it,
 *  and without that policy every read answers 403 (`docs/target-language.md`,
 *  the `changeAudited` row). */
const RECORDED_ROWS: Readonly<Record<string, readonly string[]>> = {
  [AUDIT_ENTRY_AGGREGATE]: ["before", "after"],
};

/** Whether `owner.field` is one of them. */
export function recordsRows(owner: string, field: string | undefined): boolean {
  return field !== undefined && (RECORDED_ROWS[owner]?.includes(field) ?? false);
}

/** The aggregates of `ctx` a `snapshot` or `changes` call names. */
export function snapshottedAggregates(ctx: BoundedContextIR): ReadonlySet<string> {
  const out = new Set<string>();
  forEachContextExpr(ctx, ({ expr }) => {
    if (expr.kind === "call" && expr.stdlibSnapshot) out.add(expr.stdlibSnapshot.aggregate);
  });
  return out;
}
