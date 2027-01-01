// What a body may do with a row of an aggregate: read it, and hand it to the
// functions of the aggregate's gates module (`<agg>.gates.ts`), the only ones
// that change it.
//
//   const order = await orders.getById(id);          // Loaded<…>
//   // Checks the gate, then ships.                  Changed<…>
//   await orders.save(await shipOrder(work, order, "DHL"));
//   await orders.insert(await newOrder(work, { code }));  // New<…>
//   await orders.remove(await destroyOrder(work, order)); // Removed<…>
//
// A store takes a marked row only, and only those functions and the stores mark
// one, so an act that skipped its gate does not compile.

import type { Caller } from "./store";

/** Whom a gate can judge: a `Caller` who is somebody, the system user of a
 *  reaction included. */
export type Actor<User> = Extract<Caller<User>, { readonly user: User }>;

// `#` members: a copied row keeps none of them, and none can meet a field of the
// model, which may well be called `loaded`.
// No mark implies another, so a store method takes exactly its own kind.
declare class Mark<Kind extends string, Instance> {
  readonly #kind: Kind;
  /** The class the row is an instance of, for the gates and the stores (`InstanceOf`). */
  readonly #instance: Instance;
}

/** A row a store loaded. */
export type Loaded<Row, Instance = unknown> = Row & Mark<"loaded", Instance>;
/** A loaded row an operation has run on: what `save` takes.  Only the operation's
 *  promise holds it, so a call whose `await` was forgotten leaves nothing to save. */
export type Changed<Row, Instance = unknown> = Row & Mark<"changed", Instance>;
/** A row whose create gate has passed: what `insert` takes. */
export type New<Row, Instance = unknown> = Row & Mark<"new", Instance>;
/** A row whose destroy gate has passed: what `remove` takes, and `save` no longer. */
export type Removed<Row, Instance = unknown> = Row & Mark<"removed", Instance>;

/** The class behind a marked row; anything else is what it is. */
export type InstanceOf<Row> = Row extends Mark<string, infer Instance> ? Instance : Row;

/** `Row` as a body reads it: without its operations and the store's own hooks,
 *  every field and list read-only. */
export type ReadOnlyRow<Row, Operations extends keyof Row = never> = {
  readonly [K in keyof Row as K extends Operations | "drainLineage" | "pullEvents" | `_${string}`
    ? never
    : K]: ReadOnlyList<Row[K]>;
};
/** A list, or each list in a union: a list that may be absent is one too. */
type ReadOnlyList<Value> = Value extends readonly (infer Item)[] ? readonly Item[] : Value;

/** What an aggregate's `create` takes. */
export type CreateInput<Class extends { create(input: never, ...rest: never[]): unknown }> =
  Parameters<Class["create"]>[0];

/** What an operation hands back for the row it took: a new row stays a new one. */
export type Acted<Taken, Fresh, Saved> = Taken extends Fresh ? Fresh : Saved;

/** What an operation answers. */
export type ResultOf<Row, Operation extends keyof Row> = Row[Operation] extends (
  ...args: never[]
) => infer Result
  ? Result
  : never;

