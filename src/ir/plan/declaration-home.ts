// Where a reference's declaration is.
//
// A lowered reference carries the context that declares what it names when that
// is another context than the one it is written in (`FromContext`): `Sales.Order
// id` in `Billing` is `{ targetName: "Order", context: "Sales" }`, an own or
// root name carries nothing.  So a declaration is found by the reference AND the
// context it is written in, never by its bare name among several contexts, where
// a namesake would answer.  A type read inside a declaration found here is
// written in that declaration's home: look it up from `home`.
//
// `test/system/declaration-home-census.test.ts` refuses a new search by name.

import type { AggregateIR, BoundedContextIR, EventIR, FromContext } from "../types/loom-ir.js";

type Named = Pick<BoundedContextIR, "name">;

/** The context `ref`, written in `from`, names: `from` itself unless the
 *  reference carries another.  Undefined when that one is not in `contexts`. */
export function homeOf<C extends Named>(
  ref: FromContext,
  from: C,
  contexts: readonly C[],
): C | undefined {
  if (ref.context === undefined || ref.context === from.name) return from;
  return contexts.find((c) => c.name === ref.context);
}

/** The aggregate `name` a reference written in `from` names, and its home. */
export function aggregateAt<C extends Named & { readonly aggregates: readonly AggregateIR[] }>(
  ref: FromContext & { readonly name: string },
  from: C,
  contexts: readonly C[],
): { agg: C["aggregates"][number]; home: C } | undefined {
  const home = homeOf(ref, from, contexts);
  const agg = home?.aggregates.find((a) => a.name === ref.name);
  return home && agg ? { agg, home } : undefined;
}

/** The event a fold, an `on` or an event-started `create` of `from` names. */
export function eventAt<C extends Named & { readonly events: readonly EventIR[] }>(
  ref: { readonly event: string; readonly eventContext?: string },
  from: C,
  contexts: readonly C[],
): { event: EventIR; home: C } | undefined {
  const home = homeOf({ context: ref.eventContext }, from, contexts);
  const event = home?.events.find((e) => e.name === ref.event);
  return home && event ? { event, home } : undefined;
}
