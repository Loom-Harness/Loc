// `changeAudited` on a frozen backend.
//
// A live backend renders the three observers, so every row a command writes
// appends one `AuditEntry`.  A frozen backend takes no new rendering: it reads
// a change-audited aggregate as one whose public commands are `audited` and
// serves it from `audit_records`, so a row written by a reaction or a handler
// is not recorded there (`loom.frozen-change-audit` says so to the author).
// Read by `src/system/` for a frozen deployable, and by the phase-⑦ check of
// what a frozen backend renders.

import { AUDIT_KIND } from "../../util/builtin-type-names.js";
import { withBuiltinsWhereLive } from "../enrich/builtin-hosting.js";
import type { AggregateIR, BoundedContextIR, ObserverIR, OperationIR } from "../types/loom-ir.js";
import { type LoweredOperationIR, loweredAggregate } from "../types/lowered.js";
import { isChangeAudited, recordsChangeOf } from "./change-audit.js";
import { observersOf } from "./observers.js";

const recordsOnlyChanges = (agg: AggregateIR, o: ObserverIR): boolean =>
  o.body.length > 0 && o.body.every((st) => st.kind === "append" && recordsChangeOf(agg, st));

function auditedOp(op: OperationIR): OperationIR {
  const audited: LoweredOperationIR = { ...op, audited: true };
  return audited;
}

function asAudited<A extends AggregateIR>(agg: A): A {
  if (agg.builtin || !isChangeAudited(agg)) return agg;
  const kept = observersOf(agg).filter((o) => !recordsOnlyChanges(agg, o));
  const out: A = {
    ...agg,
    operations: agg.operations.map((op) => (op.visibility === "public" ? auditedOp(op) : op)),
    creates: agg.creates?.map(auditedOp),
    destroys: agg.destroys?.map(auditedOp),
  };
  const lowered = loweredAggregate(out);
  if (kept.length > 0) lowered.observers = kept;
  else delete lowered.observers;
  return out;
}

/** `ctx` with each change-audited aggregate read as `audited`, and without the
 *  built-in store the lowered observers were the only user of. */
export function withChangeAuditAsAudited<C extends BoundedContextIR>(ctx: C): C {
  if (!ctx.aggregates.some((a) => !a.builtin && isChangeAudited(a))) return ctx;
  const lowered = withBuiltinsWhereLive(
    { ...ctx, aggregates: ctx.aggregates.map(asAudited) },
    false,
  );
  return { ...lowered, enums: lowered.enums.filter((e) => e.name !== AUDIT_KIND) };
}
