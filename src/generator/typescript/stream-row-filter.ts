// The row filters of an event-sourced aggregate, applied to the folded
// aggregate.
//
// A stream's rows are its events, so no column of the log holds the state a
// `filter`, a `deny` or a `policy` rule reads.  Only the tenant is a column of
// the log (`stream-tenancy.ts`), and the load scopes by it; every other
// restriction of the aggregate's read scope is decided here, after the fold.
// Both adapters call this for every read: by id, the list, each `find` and each
// criterion read, with that read's own `ignoring`.

import { streamTenancyFor } from "../../ir/enrich/stream-tenancy.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FindIR,
} from "../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { documentCapabilityBody } from "./repository-document-builder.js";
import type { FilterBypass } from "./repository-find-predicate.js";
import { T } from "./ts-symbols.js";

/** The filter over the folded aggregate bound to `varName`, or null when no
 *  restriction is left to apply. */
export function streamRowFilter(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  varName: string,
  bypass?: FilterBypass,
): string | null {
  const byTenant = new Set(
    streamTenancyFor(agg, ctx.aggregates, { split: true })?.restrictions.map((r) => r.slot) ?? [],
  );
  return documentCapabilityBody(
    agg,
    ctx,
    varName,
    bypass,
    (r) => !(r.bypassable && r.kind === "tenancy" && byTenant.has(r.slot)),
  );
}

/** The line binding the caller a `filter` reads, or nothing.  `caller` is that user, as
 *  an expression. */
export function bindCaller(filter: string | null, caller = `${T.requireCurrentUser}()`): string[] {
  return filter && /\bcurrentUser\./.test(filter) ? [`    const currentUser = ${caller};`] : [];
}

/** What a declared `find` over the folded streams reads: the lines before its
 *  load, and the filtered list its own predicate then selects from. */
export function streamFindRows(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  find: FindIR,
  caller?: string,
): { bind: string[]; all: string } {
  const filter = streamRowFilter(agg, ctx, "x", {
    bypassAll: find.bypassAll,
    bypassCaps: find.bypassCaps,
  });
  return {
    bind: findUsesCurrentUser(find) ? [] : bindCaller(filter, caller),
    all: filter ? `all.filter((x) => ${filter})` : "all",
  };
}
