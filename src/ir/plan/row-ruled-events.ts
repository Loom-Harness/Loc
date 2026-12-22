// ---------------------------------------------------------------------------
// Events whose source rows not every caller of the org may read.
//
// An event raised by an aggregate with an `own` rule, or a `local` rule that
// narrows (`when` / `where`), describes a row some signed-in users of the same
// org must not see.  A browser push has no caller to evaluate the rule for, so
// such an event reaches a browser as a notice — its name and the source's id —
// and the page refetches through the authorised read.  A workflow's events are
// its own: its gates decide.
// ---------------------------------------------------------------------------

import type { AggregateIR, BoundedContextIR, EventIR } from "../types/loom-ir.js";
import { walkStmtsDeep } from "../util/walk.js";

function readIsRowRuled(ctx: BoundedContextIR, agg: AggregateIR): boolean {
  return (ctx.policyReadLevels ?? []).some(
    (l) =>
      l.aggregate === agg.name &&
      (l.level === "own" ||
        (l.level === "local" && (l.when !== undefined || l.where !== undefined))),
  );
}

/** The events `agg`'s callables raise. */
function raisedBy(agg: AggregateIR): Set<string> {
  const out = new Set<string>();
  const bodies = [
    ...agg.operations.map((o) => o.statements),
    ...(agg.creates ?? []).map((c) => c.statements),
    ...(agg.destroys ?? []).map((d) => d.statements),
  ];
  for (const body of bodies) {
    for (const top of body) {
      walkStmtsDeep(top, (s) => {
        if (s.kind === "emit") out.add(s.eventName);
      });
    }
  }
  return out;
}

/** Each row-ruled event of `ctx` with the fields that carry its source's id. */
export function rowRuledEvents(ctx: BoundedContextIR): Map<string, readonly string[]> {
  const out = new Map<string, string[]>();
  const byName = new Map<string, EventIR>(ctx.events.map((e) => [e.name, e]));
  for (const agg of ctx.aggregates) {
    if (!readIsRowRuled(ctx, agg)) continue;
    for (const name of raisedBy(agg)) {
      const ids =
        byName
          .get(name)
          ?.fields.filter((f) => f.type.kind === "id" && f.type.targetName === agg.name)
          .map((f) => f.name) ?? [];
      out.set(name, [...new Set([...(out.get(name) ?? []), ...ids])]);
    }
  }
  return out;
}
