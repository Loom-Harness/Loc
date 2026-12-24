// What one entry works with: the database, whose rows it may touch, and the
// events it raised.  A store is opened with it and with nothing else:
//
//   await withWork(db, caller, delivery, async (work) => {      // an entry
//     await work.transaction(async (work) => {                  // one transaction
//       await openOrders(work).save(order);                     // whose rows: work.caller
//     });                                                       // events go out here
//   });
//
// The three travel together because they change together: a transaction hands
// its body a new `work` over the transaction, `with currentTenant = …` a new one
// for another caller.  Both are named `work`, so the outer one is out of reach.
//
// A `work` ends with the function it was handed to.  A store used after that
// throws instead of writing on a connection some other request now holds, for the
// caller it was opened with.  This is the one guarantee here that is not a type:
// a type cannot see a forgotten `await` or a callback that runs later.  Nothing
// switches the check off.
import type { Db } from "./store";

/** An event, and where it was raised (the auth module's `EventOrigin`). */
export interface Raised {
  readonly event: { readonly type: string };
  readonly origin: unknown;
}

/** Where raised events go. */
export interface Delivery {
  /** Write, on `db`, the ones that must commit with their cause; answers the rest. */
  record(raised: readonly Raised[], db: Db): Promise<readonly Raised[]>;
  /** Hand on one that waited for the commit. */
  deliver(raised: Raised): Promise<void>;
}

/** What the stores opened within one entry, or one transaction, share. */
interface Unit {
  ended: boolean;
  /** Undefined outside a transaction; its isolation level, or null for the default. */
  readonly level: string | null | undefined;
  /** A transaction of its own is running, so its handle is not the one to use. */
  busy: boolean;
  readonly calls: Set<Promise<unknown>>;
  readonly raised: Raised[];
}

const unit = (level: string | null | undefined): Unit => ({
  ended: false,
  level,
  busy: false,
  calls: new Set(),
  raised: [],
});

class Work<out Caller> {
  readonly caller: Caller;
  readonly #db: Db;
  readonly #unit: Unit;
  readonly #delivery: Delivery;

  constructor(db: Db, caller: Caller, delivery: Delivery, within: Unit) {
    this.#db = db;
    this.caller = caller;
    this.#delivery = delivery;
    this.#unit = within;
  }

  /** Run one store call.  Only a store has a use for the handle: it is opaque
   *  to everyone else. */
  run<T>(body: (db: Db) => Promise<T>): Promise<T> {
    const within = this.#unit;
    if (within.ended)
      return Promise.reject(new Error("a store was used after the work it was opened for ended"));
    if (within.busy)
      return Promise.reject(
        new Error("a transaction is open: use the `work` it hands its body, not the outer one"),
      );
    const call: Promise<T> = body(this.#db).finally(() => within.calls.delete(call));
    within.calls.add(call);
    return call;
  }

  /** Run `body` in one transaction, or in a savepoint of the one already open.
   *  What it raises goes out once the outermost one has committed, and never
   *  after a rollback.  A nested one cannot change the isolation level. */
  async transaction<T>(body: (work: Work<Caller>) => Promise<T>, level?: string): Promise<T> {
    const outer = this.#unit;
    const nested = outer.level !== undefined;
    if (nested && level !== undefined && level !== outer.level)
      throw new Error(`a transaction at ${level} cannot open inside one at ${outer.level ?? "the default level"}`);
    const inner = unit(nested ? outer.level : (level ?? null));
    const value = await this.run((db) => {
      if (!nested) outer.busy = true;
      return begin(db, nested ? undefined : level, async (tx) => {
        try {
          return await body(new Work(tx, this.caller, this.#delivery, inner));
        } finally {
          inner.ended = true;
          await noCallLeft(inner);
        }
      }).finally(() => {
        outer.busy = false;
        inner.ended = true;
      });
    });
    if (nested) outer.raised.push(...inner.raised);
    else for (const raised of inner.raised) await this.#delivery.deliver(raised);
    return value;
  }

  /** Raise events: the durable ones are written now, in the open transaction. */
  async raise(raised: readonly Raised[]): Promise<void> {
    if (raised.length === 0) return;
    const rest = await this.run((db) => this.#delivery.record(raised, db));
    if (this.#unit.level !== undefined) this.#unit.raised.push(...rest);
    else for (const one of rest) await this.#delivery.deliver(one);
  }

  /** The same work for another caller.  Making a caller is what is restricted:
   *  only the entry modules and the auth module may import the makers. */
  as<Other>(caller: Other): Work<Other> {
    return new Work(this.#db, caller, this.#delivery, this.#unit);
  }
}

// The type only: a `work` is made by an entry (`withWork`) or by a `work`.
export type { Work };

/** Open the work of one entry, for as long as `body` runs. */
export async function withWork<Caller, T>(
  db: Db,
  caller: Caller,
  delivery: Delivery,
  body: (work: Work<Caller>) => Promise<T>,
): Promise<T> {
  const within = unit(undefined);
  try {
    return await body(new Work(db, caller, delivery, within));
  } finally {
    within.ended = true;
  }
}

/** A call the body did not wait for would run on after the commit or the
 *  rollback, on a connection that is back in the pool.  Let it settle inside the
 *  transaction, then refuse. */
async function noCallLeft(within: Unit): Promise<void> {
  if (within.calls.size === 0) return;
  await Promise.allSettled(within.calls);
  throw new Error("a store call was not awaited, so its transaction was rolled back");
}

type Begin = (body: (tx: Db) => Promise<unknown>, options?: object) => Promise<unknown>;

/** drizzle's `transaction` and MikroORM's `transactional`: the same call, with
 *  the same level names. */
function begin<T>(db: Db, level: string | undefined, body: (tx: Db) => Promise<T>): Promise<T> {
  const options = level === undefined ? undefined : { isolationLevel: level };
  const handle = db as unknown as { transaction?: Begin; transactional?: Begin };
  return (
    "transactional" in db ? handle.transactional!(body, options) : handle.transaction!(body, options)
  ) as Promise<T>;
}
