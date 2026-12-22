// `changeAudited` on a frozen backend.
//
// A live backend renders the three observers, so every row a command writes
// appends one `AuditEntry`.  A frozen backend takes no new rendering: it reads
// a change-audited aggregate as one whose public commands are `audited` and
// serves it from `audit_records`, so a row written by a reaction or a handler
// is not recorded there (`loom.frozen-change-audit` says so to the author).
// Read by `src/system/` for a frozen deployable, and by the phase-⑦ check of
// what a frozen backend renders.

import { factsFor } from "../../platform/metadata.js";
import { AUDIT_KIND } from "../../util/builtin-type-names.js";
import { withBuiltinsWhereLive } from "../enrich/builtin-hosting.js";
import type { AggregateIR, BoundedContextIR, ObserverIR } from "../types/loom-ir.js";
import { isChangeAudited, recordsChangeOf } from "./change-audit.js";

const recordsOnlyChanges = (agg: AggregateIR, o: ObserverIR): boolean =>
  o.body.length > 0 && o.body.every((st) => st.kind === "append" && recordsChangeOf(agg, st));

function asAudited<A extends AggregateIR>(agg: A): A {
  if (agg.builtin || !isChangeAudited(agg)) return agg;
  const kept = (agg.observers ?? []).filter((o) => !recordsOnlyChanges(agg, o));
  const { observers: _lowered, ...rest } = agg;
  return {
    ...rest,
    ...(kept.length > 0 ? { observers: kept } : {}),
    operations: agg.operations.map((op) =>
      op.visibility === "public" ? { ...op, audited: true } : op,
    ),
    creates: agg.creates?.map((c) => ({ ...c, audited: true })),
    destroys: agg.destroys?.map((d) => ({ ...d, audited: true })),
  } as A;
}

/** Whether only frozen backends host `ctx`: then no observer is rendered, and
 *  what is judged or derived for it reads the lowered view. */
export function onlyFrozenHosted(
  sys: { readonly deployables: readonly { platform: string; contextNames: readonly string[] }[] },
  ctx: string,
): boolean {
  const hosts = sys.deployables.filter((d) => d.contextNames.includes(ctx));
  return hosts.length > 0 && hosts.every((d) => factsFor(d.platform)?.frozen === true);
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
