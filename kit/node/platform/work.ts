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
import { sqlState } from "./sqlstate";
import type {
  Db,
  ReactionScope,
  SystemScope,
} from "./store";

/** An event, and where it was raised (the auth module's `EventOrigin`). */
export interface Raised {
  readonly event: { readonly type: string };
  readonly origin: unknown;
  /** It is for another tenant than the one its cause began in, so its listeners log in a
   *  frame of their own. */
  readonly crosses?: true;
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
  /** The transaction that took its place (`countsBefore`). */
  turned?: Unit;
  /** The unit this one runs beside: on another database, or apart. */
  readonly beside: Unit | undefined;
  readonly others: Map<string, Unit>;
  ended: boolean;
  readonly calls: Set<Promise<unknown>>;
  readonly raised: Raised[];
  /** Writes apart, held until the outermost transaction has settled. */
  readonly apart: Apart[];
  /** Whether a store has taken a row in this transaction (`noteStored`).  One record
   *  for a transaction and the savepoints in it, one that was rolled back included. */
  stored: { any: boolean };
  /** The rows a store keeps for its own writes, by table and id (`keep`). */
  readonly kept: Map<string, Map<string, unknown>>;
  /** Of a savepoint: what runs when it is rolled back (`onUndone`). */
  readonly undos: (() => void)[];
  /** The transaction or savepoint this one is nested in. */
  within?: Unit;
  /** Opens the transaction of a request, at its first store call (`Work.request`). */
  opens?: () => Promise<void>;
  /** Of a request that only reads: what records its reads, held until its transaction
   *  has ended (`Work.recording`). */
  records?: (() => Promise<void>)[];
  /** The transaction or savepoint a failure in this unit undoes. */
  holder: Unit;
  /** A body that joined it threw, so what it stored may be half of something. */
  spoilt: boolean;
  /** The statement that failed in it.  The database takes no other one then, and answers
   *  its commit with a rollback and no error. */
  failed?: { readonly error: unknown };
}

/** A caller with nobody behind it: the system, as itself or in one tenant. */
type Unattended = SystemScope | ReactionScope<unknown>;

interface Entry {
  /** What tells this entry from every other (`entryOf`). */
  readonly id: object;
  /** The innermost open transaction: only what stands in it takes a call. */
  open: Unit | undefined;
  /** Opens the transaction of a request that is still to count its caller. */
  begin?: () => Promise<void>;
}

interface Apart {
  /** Undefined for a step that is no write (`Work.afterwards`). */
  readonly caller: Unattended | undefined;
  readonly write: () => Promise<void>;
}

const newEntry = (id: object = {}): Entry => ({ id, open: undefined });

const unit = (
  entry: Entry,
  database: string | undefined,
  db: Db | undefined,
  level?: string | null,
  beside?: Unit,
): Unit => {
  const made: Omit<Unit, "holder"> & { holder?: Unit } = {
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
    stored: { any: false },
    kept: new Map(),
    undos: [],
    spoilt: false,
  };
  return Object.assign(made, { holder: made as Unit });
};

/** A `work` as hand-written code holds it (`handOn`): something to pass to the
 *  generated functions.  It opens no transaction, names no other caller and writes
 *  nothing apart: the handler's own transaction is not its business.  It has none of
 *  those methods either, so a cast finds nothing. */
class Handed<out Caller> {
  /** Makes the type nominal: an object with a `caller` is not one. */
  readonly #handed = true;
  /** Whose rows.  Assigning or defining it again throws, past a cast too. */
  declare readonly caller: Caller;

  constructor(caller: Caller, asked?: () => Caller) {
    Object.defineProperty(this, "caller", { enumerable: true, ...(asked ? { get: asked } : { value: caller }) });
    void this.#handed;
  }
}

/** `within`, and every unit it runs beside: when one of them has ended, so has it. */
function* standing(within: Unit): Generator<Unit> {
  for (let u: Unit | undefined = now(within); u; u = u.beside && now(u.beside)) yield u;
}

/** `row` as what `u` keeps of `table` under `id`. */
function hold(u: Unit, table: string, id: string, row: unknown): void {
  const rows = u.kept.get(table) ?? new Map<string, unknown>();
  u.kept.set(table, rows.set(id, row));
}

/** Leaves `undos` to the savepoint around `u`.  Outside one a failure ends the whole
 *  transaction, and nobody goes on with its rows. */
function leave(u: Unit, undos: readonly (() => void)[]): void {
  if (u.holder.within !== undefined) u.holder.undos.push(...undos);
}

/** `u`, or the transaction that took its place. */
const now = (u: Unit): Unit => u.turned ?? u;

/** A store, a gated function or the `emit` of a hand-written body was used after the work
 *  it was opened for ended.  Its stack names which. */
export class LateStoreCall extends Error {
  constructor(message = "a store was used after the work it was opened for ended") {
    super(message);
  }
}

/** A statement failed, somebody caught its error, and the transaction it had ended was to
 *  be committed: nothing of it is stored. */
export class UndoneWork extends Error {
  constructor(error: unknown) {
    super(`a statement failed in this transaction and its error was caught, so nothing in it is stored: ${String(error)}`);
  }
}

class Work<out Caller> extends Handed<Caller> {
  readonly #connections: Connections;
  readonly #stands: Unit;
  readonly #within: Unit;
  readonly #delivery: Delivery;
  /** Whoever holds it may catch what a body on it throws, so each gets a savepoint. */
  #caught = false;

  constructor(
    connections: Connections,
    caller: Caller,
    delivery: Delivery,
    within: Unit,
    at = within,
    asked?: () => Caller,
  ) {
    super(caller, asked);
    this.#stands = at;
    this.#connections = connections;
    this.#delivery = delivery;
    this.#within = within;
  }

  get #unit(): Unit {
    return now(this.#within);
  }

  /** Where its body stands: `#unit`, or a unit beside it that asked for its database. */
  get #at(): Unit {
    return now(this.#stands);
  }

  /** `work` itself, when this class made it: what inherits from one, or wraps one, does
   *  not have its private fields. */
  static made(work: object): Work<unknown> | undefined {
    return #unit in work ? (work as Work<unknown>) : undefined;
  }

  /** What tells the entry of `work` from every other.  Refuses with `late` once it ended. */
  static entry(work: Work<unknown>, late: string): object {
    if ([work.#unit, ...standing(work.#at)].some((u) => u.ended)) throw new LateStoreCall(late);
    return work.#unit.entry.id;
  }

  /** What the body that holds `work` shares with nobody it calls. */
  static body(work: Work<unknown>): object {
    return work.#unit;
  }

  /** `work` on a unit of its own, and `turn`, which puts the transaction of another in
   *  the place of that unit: whoever holds the first then works in the second. */
  static turning<Caller>(work: Work<Caller>): {
    readonly first: Work<Caller>;
    readonly turn: (transaction: Work<Caller>) => void;
  } {
    const { entry, database, db, beside } = work.#unit;
    const own = unit(entry, database, db, undefined, beside);
    return {
      first: new Work(work.#connections, work.caller, work.#delivery, own),
      turn: (transaction) => {
        own.turned = transaction.#unit;
      },
    };
  }

  static noteStored(work: Work<unknown>): void {
    if (work.#unit.level !== undefined) work.#unit.stored.any = true;
  }

  static hasStored(work: Work<unknown>): boolean {
    return work.#unit.stored.any;
  }

  static onUndone(work: Work<unknown>, undo: () => void): void {
    leave(work.#unit, [undo]);
  }

  static keep(work: Work<unknown>, table: string, id: string, row: unknown): void {
    if (work.#unit.level !== undefined) hold(work.#unit, table, id, row);
  }

  static kept(work: Work<unknown>, table: string, id: string): unknown {
    for (let u: Unit | undefined = work.#unit; u; u = u.within && now(u.within)) {
      const rows = u.kept.get(table);
      if (rows?.has(id)) return rows.get(id);
    }
    return undefined;
  }

  static hasOpened(work: Work<unknown>): boolean {
    return work.#unit.level !== undefined && work.#unit.db !== undefined;
  }

  static mayWrite(work: Work<unknown>): boolean {
    return work.#unit.level !== undefined && Work.#reading(work.#unit) === undefined;
  }

  /** The records of the request `u` stands in, when that one only reads. */
  static #reading(u: Unit | undefined): (() => Promise<void>)[] | undefined {
    for (; u; u = u.within && now(u.within)) if (u.records !== undefined) return u.records;
    return undefined;
  }

  static entered(work: Work<unknown>): Entry {
    return work.#unit.entry;
  }

  /** Run one store call.  Only a store has a use for the handle: it is opaque
   *  to everyone else. */
  run<T>(body: (db: Db) => Promise<T>): Promise<T> {
    return this.#call(body, true);
  }

  /** `statement`: a failure of the database in it is not undone by a savepoint. */
  #call<T>(body: (db: Db) => Promise<T>, statement: boolean): Promise<T> {
    const within = this.#unit;
    const refused = this.#refusal();
    if (refused) return Promise.reject(refused);
    const { db, opens } = within;
    if (db === undefined && opens === undefined)
      return Promise.reject(new Error("this app has several databases: say which database with `work.on(…)`"));
    const units = new Set([within, ...standing(this.#at)]);
    // Also once it is open: two calls reach it in the order they were made.
    const running = opens === undefined ? body(db!) : opens().then(() => body(within.db!));
    const call: Promise<T> = running
      .catch((error: unknown) => {
        if (statement && within.level !== undefined && sqlState(error) !== undefined) within.holder.failed ??= { error };
        throw error;
      })
      .finally(() => {
        for (const u of units) u.calls.delete(call);
      });
    for (const u of units) u.calls.add(call);
    return call;
  }

  /** Run `body` in one transaction, or in a savepoint of the one already open.
   *  What it raises goes out once the outermost one has committed, and never
   *  after a rollback.
   *
   *  A nested one cannot change the isolation level, so one that names another is
   *  refused.  `unlessOpen` is the level of a resource: every command handler on
   *  that source runs at it when it opens the transaction itself.  Sent from a body
   *  whose transaction is open at another level, the handler joins that one, as a
   *  handler on a source without a level does.
   *
   *  The events go out before this returns, so what a store does after it, such as
   *  giving the saved object its new version, comes after them.  When delivering
   *  throws, the caller has that error and an object behind its stored row: saving it
   *  again is a version conflict. */
  transaction<T>(
    body: (work: Work<Caller>) => Promise<T>,
    at?: string | { readonly unlessOpen: string },
  ): Promise<T> {
    return this.#body(body, at, true);
  }

  /** Run `body`, which calls hand-written code with its `work`.  That code may catch what
   *  a store or a generated function throws and go on, so inside `body` each of them runs in
   *  a savepoint, whether it asks to `join` or not. */
  calling<T>(
    body: (work: Work<Caller>) => Promise<T>,
    at?: string | { readonly unlessOpen: string },
  ): Promise<T> {
    return this.join((work) => {
      work.#caught = true;
      return body(work);
    }, at);
  }

  /** `transaction`, without a savepoint when one is open already: for a body whose
   *  failure nobody catches.  It is a body of its own all the same: a row it loads is its
   *  own copy.
   *
   *  Its failure ends the transaction it joined.  When somebody does catch it, that
   *  transaction is rolled back at its end and its caller gets an error: nothing undid
   *  what the body had stored until then. */
  join<T>(
    body: (work: Work<Caller>) => Promise<T>,
    at?: string | { readonly unlessOpen: string },
  ): Promise<T> {
    return this.#body(body, at, this.#caught || this.#unit.level === undefined);
  }

  async #body<T>(
    body: (work: Work<Caller>) => Promise<T>,
    at: string | { readonly unlessOpen: string } | undefined,
    begins: boolean,
  ): Promise<T> {
    const outer = this.#unit;
    const nested = outer.level !== undefined;
    const level = typeof at !== "object" ? at : nested ? undefined : at.unlessOpen;
    if (nested && level !== undefined && level !== outer.level)
      throw new Error(`a transaction at ${level} cannot open inside one at ${outer.level ?? "the default level"}`);
    const beside = this.#at === outer ? outer.beside : this.#at;
    const inner = unit(outer.entry, outer.database, undefined, nested ? outer.level : (level ?? null), beside);
    if (nested) {
      inner.stored = outer.stored;
      inner.within = outer;
    }
    if (!begins) inner.holder = outer.holder;
    const running = this.#call((db) => {
      const { entry } = outer;
      const around = entry.open;
      entry.open = inner;
      const inside = async (tx: Db): Promise<T> => {
        inner.db = tx;
        let answer: T;
        try {
          answer = await body(new Work(this.#connections, this.caller, this.#delivery, inner));
        } catch (err) {
          // The body's own error is the answer, whatever is still running.
          await settle(inner);
          throw err;
        }
        await stands(inner);
        return answer;
      };
      return (begins ? begin(db, nested ? undefined : { level }, inside) : inside(db)).finally(() => {
        entry.open = around;
      });
    }, false);
    let value: T;
    try {
      value = await running;
    } catch (err) {
      if (!begins) outer.holder.spoilt = true;
      for (const undo of inner.undos) undo();
      if (nested) outer.apart.push(...inner.apart);
      else await this.#writeApart(inner.apart, true);
      throw err;
    }
    if (nested) {
      outer.apart.push(...inner.apart);
      outer.raised.push(...inner.raised);
      leave(outer, inner.undos);
      for (const [table, rows] of inner.kept) for (const [id, row] of rows) hold(outer, table, id, row);
      return value;
    }
    await this.#committed(inner);
    return value;
  }

  /** What waited for the commit of `of`. */
  async #committed(of: Unit): Promise<void> {
    let lost = await this.#writeApart(of.apart, false);
    try {
      for (const record of of.records ?? []) await record();
    } catch (error) {
      lost ??= { error };
    }
    // The work is stored, so its events go out whatever became of the write apart.
    await this.#deliver(of.raised);
    if (lost !== undefined) throw lost.error;
  }

  /** Run a whole request in one transaction, which opens with its first store call: one
   *  that reaches no store opens none.  It is committed when `body` returns, so before
   *  the answer goes out, and rolled back when it throws.
   *
   *  `reads` is a request that only reads.  Its transaction is read-only and sees one
   *  snapshot, so a list and its total agree; the database refuses a write in it.
   *  Otherwise it runs at the level `at`, or the default.
   *
   *  Inside a transaction `body` runs in that one.
   *
   *  An app with several databases has no transaction over all of them: there each body
   *  opens its own, as it does in a reaction. */
  async request<T>(
    body: (work: Work<Caller>) => Promise<T>,
    { at, reads }: { readonly at?: string | undefined; readonly reads: boolean },
  ): Promise<T> {
    const refused = this.#refusal();
    if (refused) throw refused;
    const outer = this.#unit;
    const { entry, database, db } = outer;
    if (db === undefined || outer.level !== undefined) return body(this);
    const level = at ?? (reads ? "repeatable read" : undefined);
    const inner = unit(entry, database, undefined, level ?? null, outer.beside);
    let end!: (failed?: { readonly error: unknown }) => void;
    const over = new Promise<{ readonly error: unknown } | undefined>((resolve) => {
      end = resolve;
    });
    let running: Promise<void> | undefined;
    let opening: Promise<void> | undefined;
    inner.opens = () =>
      (opening ??= new Promise<void>((ready, failed) => {
        running = begin(db, { level, reads }, async (tx) => {
          inner.db = tx;
          ready();
          const failure = await over;
          if (failure !== undefined) throw failure.error;
        });
        running.catch(failed);
      }));
    const close = async (failed?: { readonly error: unknown }): Promise<void> => {
      entry.open = undefined;
      end(failed);
      await running;
    };
    if (reads) inner.records = [];
    entry.open = inner;
    let answer: T;
    try {
      answer = await body(new Work(this.#connections, this.caller, this.#delivery, inner));
      await stands(inner);
      await close();
    } catch (error) {
      await settle(inner);
      // The body's error is the answer, whatever the rollback says.
      await close({ error }).catch(() => undefined);
      await this.#writeApart(inner.apart, true);
      throw error;
    }
    await this.#committed(inner);
    return answer;
  }

  /** Run `body`, which stores a record of what was read, before the answer goes out.  A
   *  request that only reads runs it once its transaction has ended, in one of its own: in
   *  the first the database takes no write, and what was sent may go on reading there.
   *  When such a request fails it has answered no rows, so nothing is recorded. */
  async recording(body: (work: Work<Caller>) => Promise<void>): Promise<void> {
    const { entry, database } = this.#unit;
    const records = Work.#reading(this.#unit);
    if (records === undefined) return this.join(body);
    const db = typeof this.#connections === "function" ? this.#connections(database ?? "") : this.#connections;
    records.push(async () => {
      const own = unit(entry, database, db);
      try {
        await new Work(this.#connections, this.caller, this.#delivery, own).transaction(body);
      } catch (cause) {
        // Not the caller's fault, whatever refused it: never a 4xx.  The read that asked
        // for the record has returned by now, so it cannot say so.
        throw new Error("a read was not recorded", { cause });
      } finally {
        own.ended = true;
      }
    });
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

  /** Store `rows` with `save`, one at a time in the order of their ids, in one
   *  transaction: the one already open, which a failure ends (`join`).  What each raises
   *  goes out in the order the rows are given: ids are random, so events sent in id order
   *  would leave in a different order each time.  An `undefined` is skipped, and a row given
   *  twice is stored once, with all it raised. */
  async inIdOrder<Row extends { readonly id: unknown }>(
    rows: readonly (Row | undefined)[],
    save: (work: Work<Caller>, row: Row) => Promise<void>,
  ): Promise<void> {
    const given = [...new Set(rows)].filter((row) => row !== undefined);
    const byId = given
      .map((row) => ({ row, id: String(row.id) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    await this.join(async (work) => {
      const raised = new Map<Row, readonly Raised[]>();
      for (const { row } of byId) {
        const held: Raised[] = [];
        const holding: Delivery = {
          record: async (some) => {
            held.push(...some);
            return [];
          },
          deliver: (one) => work.#delivery.deliver(one),
          failed: (one, error) => work.#delivery.failed(one, error),
          unwritten: (caller, error) => work.#delivery.unwritten(caller, error),
        };
        await save(new Work(work.#connections, work.caller, holding, work.#unit, work.#at), row);
        raised.set(row, held);
      }
      for (const row of given) await work.raise(raised.get(row)!);
    });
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
  async enter<Other, T>(
    caller: Other,
    delivery: Delivery,
    body: (work: Work<Other>) => Promise<T>,
  ): Promise<T> {
    const { level, raised } = this.#unit;
    if (level === undefined) throw new Error("no transaction is open to enter");
    const before = raised.length;
    const work = new Work(this.#connections, caller, delivery, this.#unit, this.#at);
    let own: Raised[] = [];
    let answer: T;
    try {
      answer = await body(work);
    } finally {
      own = raised.splice(before);
    }
    await work.#deliver(own);
    return answer;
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
        if (caller === undefined) continue;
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
    return this.#asCaught(new Work(this.#connections, caller, this.#delivery, this.#unit, this.#at));
  }

  /** `other`, held by the same code, which may catch what a body on it throws. */
  #asCaught<Other>(other: Work<Other>): Work<Other> {
    other.#caught = this.#caught;
    return other;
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
      if (u.database === name)
        return this.#asCaught(new Work(this.#connections, this.caller, this.#delivery, u, at));
    const db = typeof this.#connections === "function" ? this.#connections(name) : undefined;
    if (db === undefined) throw new Error(`no database '${name}'`);
    let there = at.others.get(name);
    if (there === undefined) {
      there = unit(at.entry, name, db, undefined, at);
      at.others.set(name, there);
    }
    return this.#asCaught(new Work(this.#connections, this.caller, this.#delivery, there));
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

  /** Run `body` once the outermost transaction has settled, committed or not, and at
   *  once outside one.  It is handed nothing to read or write rows with, and its error
   *  is nobody's: it is for a copy kept elsewhere, as the by-id cache, which may
   *  forget a row only when everyone can read the new one. */
  async afterwards(body: () => Promise<void>): Promise<void> {
    const write = (): Promise<void> => body().catch(() => undefined);
    const within = this.#unit;
    if (within.level === undefined) return write();
    within.apart.push({ caller: undefined, write });
  }
}

// The types only: a `work` is made by an entry (`withWork`) or by a `work`.
export type { Handed as HandedWork, Work };

/** Where a reaction to an event runs: in an entry of its own on a connection, or in the
 *  transaction the relay settles the event's message in. */
export type ReactsOn = Db | Work<SystemScope>;

/** Whether that is the relay's transaction. */
export const isWork = (on: ReactsOn): on is Work<SystemScope> => on instanceof Work;

/** The whole `work` behind each one that was handed on. */
const wholes = new WeakMap<object, Work<unknown>>();

/** `work` for a hand-written body. */
export function handOn<Caller>(work: Work<Caller>): Handed<Caller> {
  const handed = new Handed(work.caller);
  wholes.set(handed, work);
  return handed;
}

/** The whole `work` behind one that was handed on.  Only a store or a gated function
 *  may import it, like `sqlOf`.
 *
 *  What `handOn` or an entry did not make is refused: a copy with another `caller`
 *  would be judged as somebody the request is not. */
export function own<Caller>(work: Handed<Caller>): Work<Caller> {
  const whole = Work.made(work) ?? wholes.get(work);
  if (whole === undefined)
    throw new Error("this `work` was made by hand: pass on the one the body was handed");
  return whole as Work<Caller>;
}

/** The entry `work` belongs to: the same object for every `work` of one request, one
 *  reaction or one run of a timer, whatever its transaction, database or caller. */
export const entryOf = (work: Handed<unknown>): object => Work.entry(own(work), "a row was used after the work it was loaded or made in ended");

/** Records that a store takes a row to write it in the transaction of `work`.  Outside one
 *  the write commits by itself, and there is nothing to record. */
export const noteStored = (work: Handed<unknown>): void => Work.noteStored(own(work));

/** Whether a store has taken a row in the transaction of `work`, which nobody else can read
 *  yet. */
export const hasStored = (work: Handed<unknown>): boolean => Work.hasStored(own(work));

/** Keeps `row`, as `table` holds it under `id`, for a later write of the same transaction;
 *  `undefined` forgets it.  What a savepoint keeps goes when it is rolled back.  Outside a
 *  transaction nothing is kept.
 *
 *  It says nothing of who may see the row, so it answers a read only behind one that asked
 *  the database. */
export const keep = (work: Handed<unknown>, table: string, id: string, row: unknown): void =>
  Work.keep(own(work), table, id, row);

/** What `keep` kept, or undefined. */
export const kept = (work: Handed<unknown>, table: string, id: string): unknown =>
  Work.kept(own(work), table, id);

/** Runs `undo` when the savepoint `work` stands in is rolled back, or one around that. */
export const onUndone = (work: Handed<unknown>, undo: () => void): void =>
  Work.onUndone(own(work), undo);

/** Whether the transaction of `work` is open.  What a request that only reads finds there
 *  is as old as its snapshot. */
export const hasOpened = (work: Handed<unknown>): boolean => Work.hasOpened(own(work));

/** Whether `work` stands in a transaction that may write.  A read claims its rows (`FOR
 *  UPDATE`) only there: outside a transaction the lock ends with the statement, and the
 *  database refuses it in a request that only reads, which is to see every row anyway. */
export const mayWrite = (work: Handed<unknown>): boolean => Work.mayWrite(own(work));

/** Runs `body` once the transaction `work` stands in has settled (`Work.afterwards`). */
export const afterwards = (work: Handed<unknown>, body: () => Promise<void>): Promise<void> => own(work).afterwards(body);
/** The body `work` was handed to: the same object for every `work` it makes for another
 *  caller, one of its own for a handler, which opens a transaction.  Undefined for code
 *  without an entry, whose `work` has no end. */
export const bodyOf = (work: Handed<unknown>): object | undefined =>
  entryOf(work) === NO_ENTRY ? undefined : Work.body(own(work));

/** Notes the calls that run in `body` (`bodyOf`) now, and answers whether one of them still
 *  does. */
export function callsRunning(body: object): () => boolean {
  const { calls } = body as Unit;
  const now = [...calls];
  return () => now.some((call) => calls.has(call));
}

/** Refuses an event raised after `work` ended: nobody would hear it. */
export const mayRaiseOn = (work: Handed<unknown>): void => void Work.entry(own(work), "an event was raised after the work of its handler ended");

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

/** Run a `route` that counts its caller before it writes (`counted`), around which
 *  `transact` opens the request's transaction.
 *
 *  The route starts on a `work` outside any transaction.  Once it has counted,
 *  `transact` opens the transaction and the same `work` stands in it.  A count taken
 *  inside would be lost on a rollback and would lock its counter row for the whole
 *  request; one on a second connection beside the transaction can exhaust the pool.  A
 *  route that ends without counting has its answer stored in a transaction all the
 *  same. */
export async function countsBefore<Caller>(
  work: Work<Caller>,
  transact: (route: (work: Work<Caller>) => Promise<void>) => Promise<void>,
  route: (work: Work<Caller>) => Promise<void>,
): Promise<void> {
  const { first, turn } = Work.turning(work);
  const entry = Work.entered(work);
  let done: Promise<void> | undefined;
  let opened: Promise<void> | undefined;
  entry.begin = () =>
    (opened ??= new Promise<void>((ready, failed) => {
      done = transact((inner) => {
        turn(inner);
        ready();
        return routed;
      });
      done.catch(failed);
    }));
  const routed = route(first);
  // The route's failure is the transaction's to report.
  await routed.catch(() => {});
  entry.begin = undefined;
  await (done ?? transact((inner) => {
    turn(inner);
    return routed;
  }));
}

/** Take a route's `count` ahead of the request's transaction when one is waiting for
 *  it, and as it stands otherwise. */
export async function counted(work: Handed<unknown>, count: () => Promise<void>): Promise<void> {
  await count();
  await Work.entered(own(work)).begin?.();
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

/** Refuses to commit what `within` has done when a call in it was not awaited, or when a
 *  body that joined it failed and somebody caught the error.  Ends it either way. */
async function stands(within: Unit): Promise<void> {
  if (await settle(within))
    throw new Error("a store call was not awaited, so its transaction was rolled back");
  if (within.failed !== undefined && !within.spoilt) throw new UndoneWork(within.failed.error);
  if (within.spoilt)
    throw new Error("a body failed in this transaction and its error was caught, so it was rolled back");
}

type Begin = (body: (tx: Db) => Promise<unknown>, options?: object) => Promise<unknown>;

/** drizzle's `transaction` and MikroORM's `transactional`: the same call, with
 *  the same level names; only the word for read-only differs, and each ignores the
 *  other's.  MikroORM hands every row a transaction read back to the
 *  manager it was opened on, so it is opened on a fork: the app's own manager would
 *  keep the rows of every request. */
function begin<T>(
  db: Db,
  how: { readonly level: string | undefined; readonly reads?: boolean } | undefined,
  body: (tx: Db) => Promise<T>,
): Promise<T> {
  const options =
    how?.level === undefined
      ? undefined
      : { isolationLevel: how.level, ...(how.reads ? { accessMode: "read only", readOnly: true } : {}) };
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

/** The `work` of code that no entry hands one to.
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

/** Code without an entry stands in this one. */
const NO_ENTRY = {};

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
    super(connections, undefined as Caller, delivery, unit(newEntry(NO_ENTRY), at.name, at.db), undefined, caller);
    this.#caller = caller;
    this.#open = (caller) => new Work(connections, caller, delivery, unit(newEntry(NO_ENTRY), at.name, at.db));
    this.#on = (name) => {
      if (name === at.name) return this;
      if (several === undefined) return this.#open(caller()).on(name);
      // Beside a body of one database, another's is its connection.
      const db = at.name === undefined ? several.own(name) : several.connection(name);
      return new Unbounded({ db, name }, caller, delivery, several);
    };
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

  override join<T>(
    body: (work: Work<Caller>) => Promise<T>,
    at?: string | { readonly unlessOpen: string },
  ): Promise<T> {
    return this.transaction(body, at);
  }

  override calling<T>(
    body: (work: Work<Caller>) => Promise<T>,
    at?: string | { readonly unlessOpen: string },
  ): Promise<T> {
    return this.#open(this.#caller()).calling(body, at);
  }

  override async request(): Promise<never> {
    throw new Error("a request is an entry: it has a `work` of its own");
  }

  override recording(body: (work: Work<Caller>) => Promise<void>): Promise<void> {
    return this.transaction(body);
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
