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
// A `work` ends with the function it was handed to.  A store used after that is
// refused instead of writing on a connection some other request now holds, for the
// caller it was opened with.  This is the one guarantee here that is not a type:
// a type cannot see a forgotten `await` or a callback that runs later.  Nothing
// switches the check off.
//
// The refusal is always an error (`LateStoreCall`): a request that uses a store an
// earlier one opened has to answer it and roll back.
import type {
  Db,
  ReactionScope,
  SystemScope,
} from "./store";

/** An event, and where it was raised (the auth module's `EventOrigin`). */
export interface Raised {
  readonly event: { readonly type: string };
  readonly origin: unknown;
  /** The row it was raised on, for the log. */
  readonly on?: { readonly aggregate: string; readonly id: string };
}

/** Where raised events go. */
export interface Delivery {
  /** Write, on `db`, the ones that must commit with their cause; answers the rest. */
  record(raised: readonly Raised[], db: Db): Promise<readonly Raised[]>;
  /** Hand one to its listeners. */
  deliver(raised: Raised): Promise<void>;
  /** `deliver` threw for an event whose cause has committed.  The work is stored, so
   *  its caller is not told: this logs, and the events after it still go out.  Only
   *  the relay's throws on, because it runs the whole delivery again. */
  failed(raised: Raised, error: unknown): void;
  /** A write apart (`Work.apart`) threw, and an earlier error is already the
   *  answer, so this reports the record that is missing. */
  unwritten(caller: Unattended, error: unknown): void;
}

/** The connection of each database, by name.  An app with one passes it alone. */
export type Connections = Db | ((name: string) => Db | undefined);

/** What the stores opened within one entry, or one transaction, share. */
interface Unit {
  /** The entry it belongs to. */
  readonly entry: Entry;
  /** The database it is on; undefined in an app with one, and in an entry with
   *  several until a store or a body says which (`on`). */
  readonly database: string | undefined;
  /** Its open transaction, or its connection; undefined while no database is named. */
  db: Db | undefined;
  /** Undefined outside a transaction; its isolation level, or null for the default. */
  readonly level: string | null | undefined;
  /** The unit this one runs beside: on another database, or apart. */
  readonly beside: Unit | undefined;
  readonly others: Map<string, Unit>;
  ended: boolean;
  readonly calls: Set<Promise<unknown>>;
  readonly raised: Raised[];
  /** Writes apart, held until the outermost transaction has settled. */
  readonly apart: Apart[];
}

/** A caller with nobody behind it: the system, as itself or in one tenant. */
type Unattended = SystemScope | ReactionScope<unknown>;

interface Entry {
  /** The innermost open transaction: only what stands in it takes a call. */
  open: Unit | undefined;
}

interface Apart {
  readonly caller: Unattended;
  readonly write: () => Promise<void>;
}

const newEntry = (): Entry => ({ open: undefined });

const unit = (
  entry: Entry,
  database: string | undefined,
  db: Db | undefined,
  level?: string | null,
  beside?: Unit,
): Unit => ({
  entry,
  database,
  db,
  level,
  beside,
  others: new Map(),
  ended: false,
  calls: new Set(),
  raised: [],
  apart: [],
});

/** A `work` as hand-written code holds it: something to pass to the generated
 *  functions and stores.  It opens no transaction, names no other caller and writes
 *  nothing apart: the handler's own transaction is not its business. */
class Handed<out Caller> {
  /** Makes the type nominal: an object with a `caller` is not one. */
  readonly #handed = true;
  readonly caller: Caller;

  constructor(caller: Caller) {
    this.caller = caller;
    void this.#handed;
  }
}

/** `within`, and every unit it runs beside: when one of them has ended, so has it. */
function* standing(within: Unit): Generator<Unit> {
  for (let u: Unit | undefined = within; u; u = u.beside) yield u;
}

/** A store was used after the work it was opened for ended.  Its stack names the store. */
export class LateStoreCall extends Error {
  constructor() {
    super("a store was used after the work it was opened for ended");
  }
}

class Work<out Caller> extends Handed<Caller> {
  readonly #connections: Connections;
  /** Where its body stands: `#unit`, or a unit beside it that asked for its database. */
  readonly #at: Unit;
  readonly #unit: Unit;
  readonly #delivery: Delivery;

  constructor(connections: Connections, caller: Caller, delivery: Delivery, within: Unit, at = within) {
    super(caller);
    this.#at = at;
    this.#connections = connections;
    this.#delivery = delivery;
    this.#unit = within;
  }

  /** Run one store call.  Only a store has a use for the handle: it is opaque
   *  to everyone else. */
  run<T>(body: (db: Db) => Promise<T>): Promise<T> {
    const within = this.#unit;
    const refused = this.#refusal();
    if (refused) return Promise.reject(refused);
    if (within.db === undefined)
      return Promise.reject(new Error("this app has several databases: say which database with `work.on(…)`"));
    const units = new Set([within, ...standing(this.#at)]);
    const call: Promise<T> = body(within.db).finally(() => units.forEach((u) => u.calls.delete(call)));
    for (const u of units) u.calls.add(call);
    return call;
  }

  /** Run `body` in one transaction, or in a savepoint of the one already open.
   *  What it raises goes out once the outermost one has committed, and never
   *  after a rollback.
   *
   *  A nested one cannot change the isolation level, so one that names another is
   *  refused.  `unlessOpen` is the level of a data source: every command handler on
   *  that source runs at it when it opens the transaction itself.  Sent from a body
   *  whose transaction is open at another level, the handler joins that one, as a
   *  handler on a source without a level does.
   *
   *  The events go out before this returns, so what a store does after it, such as
   *  giving the saved object its new version, comes after them.  When delivering
   *  throws, the caller has that error and an object behind its stored row: saving it
   *  again is a version conflict. */
  async transaction<T>(
    body: (work: Work<Caller>) => Promise<T>,
    at?: string | { readonly unlessOpen: string },
  ): Promise<T> {
    const outer = this.#unit;
    const nested = outer.level !== undefined;
    const level = typeof at !== "object" ? at : nested ? undefined : at.unlessOpen;
    if (nested && level !== undefined && level !== outer.level)
      throw new Error(`a transaction at ${level} cannot open inside one at ${outer.level ?? "the default level"}`);
    const beside = this.#at === outer ? outer.beside : this.#at;
    const inner = unit(outer.entry, outer.database, undefined, nested ? outer.level : (level ?? null), beside);
    const running = this.run((db) => {
      const { entry } = outer;
      const around = entry.open;
      entry.open = inner;
      return begin(db, nested ? undefined : level, async (tx) => {
        inner.db = tx;
        let answer: T;
        try {
          answer = await body(new Work(this.#connections, this.caller, this.#delivery, inner));
        } catch (err) {
          // The body's own error is the answer, whatever is still running.
          await settle(inner);
          throw err;
        }
        if (await settle(inner))
          throw new Error("a store call was not awaited, so its transaction was rolled back");
        return answer;
      }).finally(() => {
        entry.open = around;
      });
    });
    let value: T;
    try {
      value = await running;
    } catch (err) {
      if (nested) outer.apart.push(...inner.apart);
      else await this.#writeApart(inner.apart, true);
      throw err;
    }
    if (nested) {
      outer.apart.push(...inner.apart);
      outer.raised.push(...inner.raised);
      return value;
    }
    const lost = await this.#writeApart(inner.apart, false);
    // The work is stored, so its events go out whatever became of the write apart.
    await this.#deliver(inner.raised);
    if (lost !== undefined) throw lost.error;
    return value;
  }

  /** Why it takes no call any more, or not now. */
  #refusal(): Error | undefined {
    const units = [this.#unit, ...standing(this.#at)];
    if (units.some((u) => u.ended))
      return new LateStoreCall();
    const { open } = this.#unit.entry;
    if (open !== undefined && !units.includes(open))
      return new Error("a transaction is open: use the `work` it hands its body, not the outer one");
    return undefined;
  }

  /** Raise events: the durable ones are written now, in the open transaction. */
  async raise(raised: readonly Raised[]): Promise<void> {
    if (raised.length === 0) return;
    const rest = await this.run((db) => this.#delivery.record(raised, db));
    if (this.#unit.level !== undefined) this.#unit.raised.push(...rest);
    else await this.#deliver(rest);
  }

  /** Run `body` for another `caller` inside the open transaction, as an entry of its own
   *  would run it: what it raises goes to `delivery` as soon as it returns, still before
   *  the commit, and a delivery that throws fails this too.  The relay runs a listener
   *  so: its effects, what follows from them and the mark that it ran commit together. */
  async enter<Other>(
    caller: Other,
    delivery: Delivery,
    body: (work: Work<Other>) => Promise<void>,
  ): Promise<void> {
    const { level, raised } = this.#unit;
    if (level === undefined) throw new Error("no transaction is open to enter");
    const before = raised.length;
    const work = new Work(this.#connections, caller, delivery, this.#unit, this.#at);
    let own: Raised[] = [];
    try {
      await body(work);
    } finally {
      own = raised.splice(before);
    }
    await work.#deliver(own);
  }

  /** Run every held write; answers the first failure, unless an error is already the
   *  `answered` one.  The others are reported. */
  async #writeApart(
    held: readonly Apart[],
    answered: boolean,
  ): Promise<{ readonly error: unknown } | undefined> {
    let lost: { readonly error: unknown } | undefined;
    for (const { caller, write } of held)
      try {
        await write();
      } catch (error) {
        if (answered || lost !== undefined) this.#delivery.unwritten(caller, error);
        else lost = { error };
      }
    return lost;
  }

  async #deliver(raised: readonly Raised[]): Promise<void> {
    for (const one of raised)
      try {
        await this.#delivery.deliver(one);
      } catch (error) {
        this.#delivery.failed(one, error);
      }
  }

  /** The same work for another caller.  Making a caller is what is restricted:
   *  only the entry modules and the auth module may import the makers. */
  as<Other>(caller: Other): Work<Other> {
    return new Work(this.#connections, caller, this.#delivery, this.#unit, this.#at);
  }

  /** The same work on database `name`: a store, and a body of a context, says
   *  where it lives.  On a database whose transaction is open, here or in a body this
   *  one runs beside, that is the transaction itself: a second connection would not see
   *  its rows, and asking for one while holding the first can hang the pool.  On another
   *  database it is that one's connection, and what
   *  is written there **commits by itself**: a transaction never spans two
   *  databases, and a later rollback here does not undo it.
   *
   *  Only code generated for an app with several databases calls it: an app with one
   *  has no names for them, and every name throws. */
  on(name: string): Work<Caller> {
    if (this.#unit.database === name) return this;
    const at = this.#at;
    for (const u of standing(at))
      if (u.database === name) return new Work(this.#connections, this.caller, this.#delivery, u, at);
    const db = typeof this.#connections === "function" ? this.#connections(name) : undefined;
    if (db === undefined) throw new Error(`no database '${name}'`);
    let there = at.others.get(name);
    if (there === undefined) at.others.set(name, (there = unit(at.entry, name, db, undefined, at)));
    return new Work(this.#connections, this.caller, this.#delivery, there);
  }

  /** Write a platform row that must stay when the request is rolled back.  It is
   *  the one way around all-or-nothing, so it takes a system caller, whose reason
   *  names the use.
   *
   *  Inside a transaction `body` runs once the outermost one has settled, committed
   *  or not: a second connection asked for while the first is held hangs a pool whose
   *  requests all do so.  When it fails after a commit, the caller gets its error
   *  although the work is stored; after a rollback the first error stays the answer.
   *  A process that dies in between loses the row.  Outside a transaction it runs
   *  now, and its error is the caller's.
   *
   *  Users: the access record of a tenant entered by header or switch, and the
   *  `override` audit entry of a `with currentTenant` block. */
  async apart<Held extends Unattended>(
    caller: Held,
    body: (work: Work<Held>) => Promise<void>,
  ): Promise<void> {
    const within = this.#unit;
    const { database } = within;
    const db =
      typeof this.#connections === "function"
        ? this.#connections(database ?? "")
        : this.#connections;
    const write = async (): Promise<void> => {
      const own = unit(newEntry(), database, db);
      try {
        await body(new Work(this.#connections, caller, this.#delivery, own));
      } finally {
        own.ended = true;
      }
    };
    const refused = this.#refusal();
    if (refused) return Promise.reject(refused);
    if (within.level === undefined) return write();
    within.apart.push({ caller, write });
  }
}

// The types only: a `work` is made by an entry (`withWork`) or by a `work`.
export type { Handed as HandedWork, Work };

/** Where a reaction to an event runs: in an entry of its own on a connection, or in the
 *  transaction the relay settles the event's message in. */
export type ReactsOn = Db | Work<SystemScope>;

/** Whether that is the relay's transaction. */
export const isWork = (on: ReactsOn): on is Work<SystemScope> => on instanceof Work;

/** The whole `work` behind one that was handed on.  Only a store or a gated function
 *  may import it, like `sqlOf`. */
export function own<Caller>(work: Handed<Caller>): Work<Caller> {
  return work as Work<Caller>;
}

/** Open the work of one entry, for as long as `body` runs. */
export async function withWork<Caller, T>(
  connections: Connections,
  caller: Caller,
  delivery: Delivery,
  body: (work: Work<Caller>) => Promise<T>,
): Promise<T> {
  const entry = newEntry();
  const within = unit(entry, undefined, typeof connections === "function" ? undefined : connections);
  try {
    return await body(new Work(connections, caller, delivery, within));
  } finally {
    within.ended = true;
  }
}

/** Let every running call finish inside the transaction, where it still can, then
 *  end the unit.  Left running it would go on after the commit or the rollback, on a
 *  connection that is back in the pool.  True when there was one. */
async function settle(within: Unit): Promise<boolean> {
  const left = within.calls.size > 0;
  while (within.calls.size > 0) await Promise.allSettled(within.calls);
  within.ended = true;
  return left;
}

type Begin = (body: (tx: Db) => Promise<unknown>, options?: object) => Promise<unknown>;

/** drizzle's `transaction` and MikroORM's `transactional`: the same call, with
 *  the same level names.  MikroORM hands every row a transaction read back to the
 *  manager it was opened on, so it is opened on a fork: the app's own manager would
 *  keep the rows of every request. */
function begin<T>(db: Db, level: string | undefined, body: (tx: Db) => Promise<T>): Promise<T> {
  const options = level === undefined ? undefined : { isolationLevel: level };
  const handle = db as unknown as {
    transaction?: Begin;
    fork(options: object): { transactional: Begin };
  };
  return (
    "transactional" in db
      ? handle.fork({ keepTransactionContext: true }).transactional(body, options)
      : handle.transaction!(body, options)
  ) as Promise<T>;
}

/** The `work` of code that no entry hands one to yet.  It goes with the last such
 *  caller (#7878, step 10).
 *
 *  Nothing bounds it, so it never ends, and every call is a unit of its own: two
 *  transactions side by side on one are two transactions.  `caller` is asked at each
 *  use.  `db` may already be an open transaction, which this cannot see, so nothing is
 *  written apart from here. */
export function unboundedWork<Caller>(
  db: Db,
  caller: () => Caller,
  delivery: Delivery,
  several?: Several,
): Work<Caller> {
  return new Unbounded({ db, name: undefined }, caller, delivery, several);
}

/** The databases of an app with several. */
interface Several {
  /** The handle a body of database `name` runs on: `db`, when it is that one's. */
  readonly own: (name: string) => Db;
  /** The connection of database `name`, whatever is open here. */
  readonly connection: (name: string) => Db;
}

class Unbounded<out Caller> extends Work<Caller> {
  readonly #caller: () => Caller;
  readonly #open: <Other>(caller: Other) => Work<Other>;
  readonly #on: (name: string) => Work<Caller>;

  constructor(
    at: { readonly db: Db; readonly name: string | undefined },
    caller: () => Caller,
    delivery: Delivery,
    several?: Several,
  ) {
    const connections = several?.connection ?? at.db;
    super(connections, undefined as Caller, delivery, unit(newEntry(), at.name, at.db));
    this.#caller = caller;
    this.#open = (caller) => new Work(connections, caller, delivery, unit(newEntry(), at.name, at.db));
    this.#on = (name) => {
      if (name === at.name) return this;
      if (several === undefined) return this.#open(caller()).on(name);
      // Beside a body of one database, another's is its connection.
      const db = at.name === undefined ? several.own(name) : several.connection(name);
      return new Unbounded({ db, name }, caller, delivery, several);
    };
    Object.defineProperty(this, "caller", { get: caller });
  }

  override run<T>(body: (db: Db) => Promise<T>): Promise<T> {
    return this.#open(undefined).run(body);
  }

  override transaction<T>(
    body: (work: Work<Caller>) => Promise<T>,
    at?: string | { readonly unlessOpen: string },
  ): Promise<T> {
    return this.#open(this.#caller()).transaction(body, at);
  }

  override raise(raised: readonly Raised[]): Promise<void> {
    return this.#open(undefined).raise(raised);
  }

  override as<Other>(caller: Other): Work<Other> {
    return this.#open(caller);
  }

  override on(name: string): Work<Caller> {
    return this.#on(name);
  }

  override async apart(): Promise<void> {
    throw new Error("nothing is written apart before the entry opens its `work`");
  }
}
