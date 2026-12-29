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

import type { AggregateIR, BoundedContextIR, FromContext } from "../types/loom-ir.js";
import { homeOf } from "../util/home-of.js";

type Named = Pick<BoundedContextIR, "name">;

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
