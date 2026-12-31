// The `onCreate` stamps an aggregate's invariants look at.
//
// A stamp writes its field when the row is inserted, after the create ran its
// invariants.  An invariant that reads such a field has to see the stamped
// value, or it judges the empty value the field holds until then and refuses
// every create.  So the create evaluates these stamps before it asserts; the
// insert writes them again, as it does every stamp.
//
// A stamp no invariant reads is not listed: nothing looks at its field before
// the insert does.

import type { AggregateIR, ExprIR } from "../types/loom-ir.js";
import { membersRead } from "../util/members-read.js";
import { stampValueReadsAggregate } from "../util/stamp-self-read.js";
import { stampEventsFor } from "../util/stamped-fields.js";

export interface CheckedStamp {
  readonly field: string;
  readonly value: ExprIR;
  /** The value reads the aggregate itself, so it can only be evaluated on the
   *  constructed instance. */
  readonly readsInstance: boolean;
}

/** The `onCreate` stamps of `agg` whose field an invariant reads, in the order
 *  the insert applies them; a field stamped twice keeps its last value. */
export function checkedStamps(agg: AggregateIR): CheckedStamp[] {
  const events = stampEventsFor("insert");
  const assigned = (agg.contextStamps ?? [])
    .filter((s) => events.includes(s.event))
    .flatMap((s) => s.assignments);
  if (assigned.length === 0 || agg.invariants.length === 0) return [];
  const read = membersRead(
    agg,
    agg.invariants.flatMap((i) => [i.expr, i.guard]),
  );
  const last = new Map(assigned.map((a) => [a.field, a.value]));
  return [...last]
    .filter(([field]) => read.has(field))
    .map(([field, value]) => ({ field, value, readsInstance: stampValueReadsAggregate(value) }));
}
