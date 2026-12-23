// What a body may do with a row of an aggregate: read it, and hand it to the
// functions of the aggregate's gates module (`<agg>.gates.ts`), the only ones
// that change it.
//
//   const order = await orders.getById(id);          // Loaded<…>
//   shipOrder(caller, order, "DHL");                 // checks the gate, then ships
//   await orders.save(order);
//   await orders.insert(newOrder(caller, { code })); // Created<…>
//   await orders.remove(destroyOrder(caller, order)); // Removed<…>
//
// A store takes a marked row only, and only those functions and the stores mark
// one, so an act that skipped its gate does not compile.

import type { PrincipalScope, ReactionScope } from "./store";

/** Whom a gate can judge: a `Caller` who is somebody, the system user of a
 *  reaction included. */
export type Actor<User> = PrincipalScope<User> | ReactionScope<User>;

// Private class members, as the scopes' mark is: a copied row keeps none of them.
// No mark implies another, so a store method takes exactly its own kind.
declare class LoadedMark {
  private readonly loaded: true;
}
declare class CreatedMark {
  private readonly fresh: true;
}
declare class RemovedMark {
  private readonly removed: true;
}

/** A row a store loaded: what `save` takes. */
export type Loaded<Row> = Row & LoadedMark;
/** A row whose create gate has passed: what `insert` takes. */
export type Created<Row> = Row & CreatedMark;
/** A row whose destroy gate has passed: what `remove` takes, and `save` no longer. */
export type Removed<Row> = Row & RemovedMark;

/** `Row` as a body reads it: without its operations and the store's own hooks,
 *  every field and list read-only. */
export type ReadOnlyRow<Row, Operations extends keyof Row = never> = {
  readonly [K in keyof Row as K extends Operations | "pullEvents" | `_${string}`
    ? never
    : K]: Row[K] extends readonly (infer Item)[] ? readonly Item[] : Row[K];
};

/** What an aggregate's `create` takes. */
export type CreateInput<Class extends { create(input: never, ...rest: never[]): unknown }> =
  Parameters<Class["create"]>[0];

/** What an operation answers. */
export type ResultOf<Row, Operation extends keyof Row> = Row[Operation] extends (
  ...args: never[]
) => infer Result
  ? Result
  : never;
