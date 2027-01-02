// An act on a row.  Every act is awaited: its gate may ask the database
// (`requires exists …`), now or once the model gains such a gate.
//
//   const once = await relabelNote(work, note, "x"); // gatedAsync inside
//   relabelNote(work, once, "y");                    // not awaited
//   await notes.save(once);                          // assertPassed inside
//
// `save` takes only what an act returned, so the compiler sees a forgotten
// `await` on the first act on a row; `save` itself sees one on a later act.
//
// The types tell the rows apart where nobody writes around them.  A value out of JSON, an
// untyped library or somebody else's alias does, and compiles.  So one record per row says
// what the gated functions made of it, and a store takes a row by that record.  It answers
// whether a gated function handed the row out, never whether the database holds it: a
// store only updates in `save` and only inserts in `insert`.
//
// The record also says in which entry (a request, a reaction, a run of a timer) a store
// loaded the row or a gate made it.  That was for the entry's own caller, so a row kept
// until a later entry is refused there, by its acts and by its stores.
//
// A body holds one copy of a row (`copyOf`): a second read answers the copy the first
// one made, whatever asked for it.  With two, each would be saved whole, and the later
// save would undo what was changed on the other.  A handler it sends to is a body of its
// own, so what the sender read before stays as it was.
//
// One entry can work in several tenants (`with currentTenant = …`), so a row that belongs
// to a tenant is changed and stored by a caller of that tenant only (`ownRow`).
import { copied } from "./changes";
import type { Acted, InstanceOf } from "./row";
import {
  afterwards,
  bodyOf,
  callsRunning,
  entryOf,
  type HandedWork,
  hasStored,
  noteStored,
  onUndone,
  type Work,
} from "./work";

/** What a store may do with a row: `insert`, `save` or `remove` it. */
export type Passed = "new" | "changed" | "removed";

interface RowRecord {
  /** The acts still running on the row, oldest first. */
  readonly acts: string[];
  /** The entry that loaded or made it. */
  readonly entry: object;
  /** Set on a row that belongs to a tenant. */
  readonly owner?: Owner | undefined;
  /** The caller the write rules of its aggregate admitted it for. */
  admits?: unknown;
  /** The body that loaded or made it, if one did. */
  readonly body: object | undefined;
  /** Undefined on a row as it was loaded, and "saved" once a changed one is stored. */
  passed?: Passed | "saved" | undefined;
  /** Stored since it was read: the database may have filled in columns. */
  behind?: boolean;
  /** Why nobody can use the row any more: the act that failed partway through changing it,
   *  or the store that failed to write it, or whose write was undone. */
  spent?: string;
  /** Whether a call that ran when the last good write ended still does.  It may be a read
   *  that found the row as it was before. */
  overlapped?: () => boolean;
  /** A store is writing the row.  A load still answers it: whether it is spent shows when
   *  the write has ended. */
  writing?: boolean;
  /** The work a store last took it on (`onceSettled`). */
  takenOn?: HandedWork<unknown>;
  /** The operation of the running act answered an error, and its changes are undone. */
  undone?: boolean;
  /** Lists the rows below the root, as a save writes them. */
  below?: RowsBelow | undefined;
  /** What `below` answered before the first change that is not stored yet. */
  before?: object | undefined;
}

/** Lists the rows of the parts and lists of a row. */
type RowsBelow = (row: never) => object;

interface Owner {
  /** The tenant the row names; empty on a row that is not stored yet. */
  readonly tenant: () => unknown;
  /** The one it was stored under when it was loaded; undefined until it is stored. */
  stored?: unknown;
  /** The tenants of the callers it was loaded or made for. */
  readonly takenIn: Set<string | null>;
  /** The write rules of its aggregate admit rows of another tenant; each act asks them
   *  (`mayWrite`). */
  readonly shared: boolean;
}

const records = new WeakMap<object, RowRecord>();

/** A store was handed a row no gated function made ready for it.  The code that wrote
 *  around them is wrong, not the request, so this is answered as a 500. */
class UngatedRow extends Error {
  constructor(message: string) {
    // The log line of a 500 holds the message alone.
    super(`${message} (UngatedRow)`);
    this.name = "UngatedRow";
  }
}

const elsewhere = (what: string): UngatedRow =>
  new UngatedRow(
    `${what}: this row was not loaded or made in this request, or run of a reaction or a timer: load it again`,
  );

const tenantOf = (work: HandedWork<unknown>): string | null =>
  (work.caller as { tenant?: string | null } | null)?.tenant ?? null;

const ownerOf = (
  work: HandedWork<unknown>,
  row: object,
  field: PropertyKey | undefined,
  shared: boolean,
): Owner | undefined =>
  field === undefined
    ? undefined
    : { tenant: () => row[field as never], takenIn: new Set([tenantOf(work)]), shared };

/** Refuses a row of another tenant than the caller of `work` works in, and one that has
 *  been given another tenant since it was loaded.  A caller without a tenant, such as the
 *  system in a timer's tick, is held to the second alone. */
function ownRow(work: HandedWork<unknown>, { owner, passed }: RowRecord, what: string): void {
  const here = tenantOf(work);
  // The UPDATE leaves the column alone, but the row's events go where the row says it is.
  if (passed !== "new" && owner?.stored != null && owner.tenant() !== owner.stored)
    throw new UngatedRow(`${what}: a row stays with its tenant, and this one was given another`);
  if (owner === undefined || here === null) return;
  const named = owner.tenant();
  const fresh = passed === "new" || named == null || named === "";
  // An id reads the same in either case.
  if (!fresh && String(named).toLowerCase() === here.toLowerCase()) return;
  if ((fresh || owner.shared) && (owner.takenIn.has(here) || (fresh && owner.takenIn.has(null)))) return;
  throw new UngatedRow(
    `${what}: this row belongs to another tenant than the one the caller works in`,
  );
}

/** Refuses a row that is spent, or that a store is writing. */
function usable({ spent, writing }: RowRecord, what: string): void {
  if (spent !== undefined) throw new UngatedRow(`${what}: ${spent}`);
  if (writing) throw new UngatedRow(`${what}: a store is still writing this row, so await that first`);
}

/** The record of `row` for an act of `work`.  A row of another entry was read, and perhaps
 *  changed, by what somebody else is allowed. */
function heldBy(work: HandedWork<unknown>, row: object, act: string): RowRecord {
  const entry = entryOf(work);
  const record = records.get(row);
  if (record?.entry !== entry) throw elsewhere(act);
  ownRow(work, record, act);
  usable(record, act);
  return record;
}

/** The copies a body holds, by class and id.  Weakly: one the body has let go of holds
 *  nothing that is still to be saved. */
const copies = new WeakMap<object, Map<unknown, Map<string, WeakRef<object>>>>();

const idOf = (row: object): string => String((row as { id: unknown }).id);

function keep({ body }: RowRecord, row: object): void {
  if (body === undefined || !("id" in row)) return;
  let classes = copies.get(body);
  if (classes === undefined) {
    classes = new Map();
    copies.set(body, classes);
  }
  let ids = classes.get(row.constructor);
  if (ids === undefined) {
    ids = new Map();
    classes.set(row.constructor, ids);
  }
  ids.set(idOf(row), new WeakRef(row));
}

/** The copy of `row` that `body` holds already. */
const copyOf = <Row extends object>(body: object | undefined, row: Row): Row | undefined =>
  body && copies.get(body)?.get(row.constructor)?.get(idOf(row))?.deref() as Row | undefined;

/** The `work` of a read whose rows are copies apart. */
const aside = new WeakSet<object>();

/** `work` for a read of a row as the database holds it, beside the copy the body has
 *  changed: what an observer sees as the row before the write.  Only a store may
 *  import it. */
export function readingAside<Caller>(work: Work<Caller>): Work<Caller> {
  const apart = work.as(work.caller);
  aside.add(apart);
  return apart;
}

/** Whether two copies hold the same.  An object without fields of its own, such as an
 *  instant, is compared as text. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a.constructor !== b.constructor) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  if (keys.length === 0) return Array.isArray(a) || String(a) === String(b);
  return keys.every((key) => Object.hasOwn(b, key) && same(a[key as never], b[key as never]));
}

/** Records that a store on `work` loaded `row`; `field` names its tenant.  Answers the
 *  copy the body holds of it: with its changes, where some are not stored yet, and as
 *  the database has it now, where the body stored it since.  A row somebody else
 *  changed in between is a new copy; whether the first can still be saved is for its store
 *  to say.  `below` lists the rows of its parts and lists, for the save (`rowsBefore`).
 *  Only a store may import it. */
export function asLoaded<Marked>(
  work: HandedWork<unknown>,
  row: (Marked | InstanceOf<Marked>) & object,
  field?: keyof InstanceOf<Marked>,
  shared = false,
  below?: (row: InstanceOf<Marked>) => object,
): Marked {
  const body = bodyOf(work);
  const alone = aside.has(work);
  const held = alone ? undefined : copyOf(body, row);
  const record = held && records.get(held);
  // What a read under way during a write found may be older than the copy.
  const older = record?.overlapped?.() === true;
  if (older && record?.spent !== undefined)
    throw new UngatedRow(`a call from before the last save of this row is still running, so this read may have found it as it was then: await that call. ${record.spent}`);
  // A spent one is no longer of use, and "load it again" is the way on.
  if (held !== undefined && record !== undefined && record.spent === undefined) {
    const settled = record.acts.length === 0 && (record.passed === undefined || record.passed === "saved");
    if (settled && record.behind && !older) {
      Object.assign(held, row);
      record.behind = false;
      record.below = below;
      record.before = undefined;
    }
    if (!settled || older || same(held, row)) {
      record.below ??= below;
      record.owner?.takenIn.add(tenantOf(work));
      if (record.owner !== undefined && settled) record.owner.stored = record.owner.tenant();
      return held as Marked;
    }
  }
  const made = { entry: entryOf(work), body, acts: [], owner: ownerOf(work, row, field, shared), below };
  if (made.owner !== undefined) made.owner.stored = made.owner.tenant();
  records.set(row, made);
  if (!alone) keep(made, row);
  return row as Marked;
}

/** Records that a row's gate has passed; `field` names the tenant of a new one.  Only a
 *  gates module may import it. */
export function pass<Marked>(
  work: HandedWork<unknown>,
  row: (Marked | InstanceOf<Marked>) & object,
  as: Passed,
  field?: keyof InstanceOf<Marked>,
  shared = false,
): Marked {
  if (as === "new")
    records.set(row, { entry: entryOf(work), body: bodyOf(work), acts: [], owner: ownerOf(work, row, field, shared), admits: work.caller, passed: as });
  else heldBy(work, row, `no gate makes it ${as}`).passed = as;
  return row as Marked;
}

/** The instance behind `row`, which can be changed.  Only a gates module and a store may
 *  import it. */
export const instanceOf = <Row>(row: Row): InstanceOf<Row> => row as InstanceOf<Row>;

/** `row` as the act that ran on it leaves it.  Only a gates module may import it. */
export const acted = <Taken, Fresh, Saved>(row: Taken): Acted<Taken, Fresh, Saved> =>
  row as Acted<Taken, Fresh, Saved>;

/** Records that the write rules admit `row` for the caller of `work`.  Only a store may
 *  import it. */
export function admitted<Row extends object>(work: HandedWork<unknown>, row: Row): Row {
  heldBy(work, row, "a store admits no such row").admits = work.caller;
  return row;
}

/** Asks the write rules about `row` before an act changes or removes it, however the body
 *  read it.  `ask` loads it by the store's `getById`, which throws "not found" for a row
 *  the caller may not write.  They are not asked about a row they admitted for this
 *  caller, or about one that is not stored yet.  Only a gates module may
 *  import it. */
export async function mayWrite(
  work: HandedWork<unknown>,
  row: object,
  act: string,
  ask: () => Promise<unknown>,
): Promise<void> {
  const record = heldBy(work, row, act);
  if (record.passed === "new" || record.admits === work.caller) return;
  await ask();
  record.admits = work.caller;
}

/** Runs an act, which leaves its row changed, or new if it was.  Until it settles the
 *  row cannot be saved, so a call without `await` fails instead of storing the row as
 *  it was.  Only a gates module may import it. */
export function gatedAsync<Result>(
  work: HandedWork<unknown>,
  row: object,
  act: string,
  run: () => Promise<Result>,
): Promise<Result> {
  const record = heldBy(work, row, act);
  const { acts } = record;
  acts.push(act);
  const result = run()
    .then((answer) => {
      if (record.passed !== "new" && !record.undone) record.passed = "changed";
      record.undone = false;
      return answer;
    })
    .finally(() => acts.splice(acts.indexOf(act), 1));
  // The caller's `await` still sees a refusal; without one, `save` reports it.
  result.catch(() => {});
  return result;
}

/** Runs the operation of an act whose gates have passed.  One that answers one of its
 *  `errors` leaves no trace: the row, which another read of the body may hold too, is as
 *  it was before.  One that throws may have assigned some of its fields, so its row is not
 *  stored any more.  Only a gates module may import it. */
export function change<Result>(
  row: object,
  act: string,
  operation: () => Result,
  errors: readonly string[] = [],
): Result {
  const record = records.get(row)!;
  if (record.below !== undefined) record.before ??= copied(record.below(row as never));
  const undo = errors.length > 0 ? undoOf(row) : undefined;
  try {
    const result = operation();
    if (undo !== undefined && errors.includes((result as { type: string }).type)) {
      undo();
      record.undone = true;
    }
    return result;
  } catch (err) {
    record.spent = `${act} failed partway through it: load it again to change it`;
    throw err;
  }
}

/** Notes what `row` and everything in it hold, and answers what puts that back.  In
 *  place, so that a part the body holds is still the row's. */
function undoOf(row: object): () => void {
  const were = new Map<object, object>();
  const note = (held: unknown): void => {
    if (typeof held !== "object" || held === null || were.has(held)) return;
    were.set(held, { ...held });
    Object.values(held).forEach(note);
  };
  note(row);
  return () => {
    for (const [held, was] of were) {
      if (Object.isFrozen(held)) continue;
      if (Array.isArray(held)) held.length = 0;
      for (const key of Object.keys(held)) if (!Object.hasOwn(was, key)) delete held[key as never];
      Object.assign(held, was);
    }
  };
}

/** Refuses a row of `aggregate` a store on `work` may not take: an act is still running on it,
 *  one failed partway, a save of it failed or was undone, none made it what `as` says, or its gates ran in another entry.
 *  Answers whether there is something to store: not on a row that is saved again with no
 *  act since, as where two reads answered one copy and the body saves both. */
export function assertPassed(
  work: HandedWork<unknown>,
  row: object,
  as: Passed,
  aggregate: string,
): boolean {
  const entry = entryOf(work);
  const record = records.get(row);
  const act = record?.acts[0];
  if (act !== undefined) throw new UngatedRow(`${act} was not awaited before the row was saved`);
  if (record !== undefined) usable(record, `a store does not take this ${aggregate}`);
  const again = as === "changed" && record?.passed === "saved";
  if (record?.passed !== as && !again)
    throw new UngatedRow(
      `a store takes a ${as} ${aggregate}, and this one is ${record?.passed ?? "as it was loaded"}: only the functions of its gates module change a row`,
    );
  if (record.entry !== entry) throw elsewhere(`a store does not take this ${aggregate}`);
  ownRow(work, record, `a store does not take this ${aggregate}`);
  if (again) return false;
  record.writing = true;
  // The write may succeed and be undone all the same, with a savepoint around it.
  onUndone(work, () => lost(record, as === "new"));
  noteStored(work);
  record.takenOn = work;
  return true;
}

/** What a row says is not in the database, so nobody goes on with it. */
function lost(record: RowRecord, fresh: boolean): void {
  record.spent = `its write failed or was undone: ${fresh ? "make a new one" : "load it again to change it"}`;
}

/** Waits for the `write` of a row a store took. */
async function written(row: object, write: Promise<void>): Promise<RowRecord> {
  const record = records.get(row)!;
  const fresh = record.passed === "new";
  try {
    await write;
    if (record.body !== undefined) record.overlapped = callsRunning(record.body);
  } catch (error) {
    lost(record, fresh);
    throw error;
  } finally {
    record.writing = false;
  }
  return record;
}

/** `repository` for a hand-written body: the finds in `widened` answer the rows of every
 *  tenant, and only committed ones, so they refuse once the transaction has stored a row,
 *  which they would answer too.  A body in the model is held to the same order by the
 *  compiler. */
export function widenedFirst<Repository extends object>(
  work: HandedWork<unknown>,
  repository: Repository,
  widened: readonly (keyof Repository & string)[],
): Repository {
  const late: ReadonlySet<string | symbol> = new Set(widened);
  return new Proxy(repository, {
    get(target, name) {
      const member: unknown = Reflect.get(target, name, target);
      if (typeof member !== "function") return member;
      if (!late.has(name)) return member.bind(target);
      return async (...args: unknown[]): Promise<unknown> => {
        if (hasStored(work)) throw new LateWidenedRead(String(name));
        return member.apply(target, args);
      };
    },
  });
}

/** A find across tenants was called after its transaction had stored a row. */
class LateWidenedRead extends Error {
  constructor(find: string) {
    super(
      `${find} reads every tenant's committed rows, and this transaction has already stored a row: call it before the first write (LateWidenedRead)`,
    );
    this.name = "LateWidenedRead";
  }
}

/** Runs `body` once the transaction a store last took `row` in has settled, whether it
 *  committed or not. */
export function onceSettled(row: object, body: () => Promise<void>): Promise<void> {
  return afterwards(records.get(row)!.takenOn!, body);
}

/** The rows below the root of `row` as they were when it was loaded, or last stored, which its
 *  save compares with: it writes what this request changed, and leaves alone what another has
 *  added since.  Undefined where no act has changed the row.  Only a store may import it. */
export const rowsBefore = <Rows>(row: object): Rows | undefined =>
  records.get(row)?.before as Rows | undefined;

/** Notes that a store has written `row` and what is below it.  Only a store may import it. */
export function belowStored<Row extends object>(row: Row, below: (row: Row) => object): void {
  const record = records.get(row);
  if (record === undefined) return;
  record.below = below;
  record.before = undefined;
}

/** The tenant `row` was stored under when it was loaded, which its UPDATE and its DELETE
 *  name.  Only a store may import it. */
export function loadedTenant<T = string>(row: object): T {
  return records.get(row)!.owner!.stored as T;
}

/** The tenant `row` is stored under: the one it was loaded with, or `stamped`, the one the
 *  insert of a new row gave it.  Hand-written code can make the row itself say another, so
 *  its events are raised under this one.  Only a store may import it. */
export function storedTenant<T>(row: object, stamped: T): T {
  return (records.get(row)?.owner?.stored as T | undefined) ?? stamped;
}

/** A write matched no row: since `aggregate` was loaded, another request deleted it or
 *  moved it to another tenant.  It carries the SQLSTATE of the refusal the database itself
 *  gives a transaction whose row was changed under it, so it is answered as one
 *  (`refused-commit.ts`). */
export class LostRow extends Error {
  readonly code = "40001";

  constructor(aggregate: string, id: string) {
    super(`${aggregate} ${id} was deleted or moved to another tenant by another request`);
    this.name = "LostRow";
  }
}

/** Waits for the `write` of a new row, and answers it as a loaded one.  The next act on it
 *  makes it a changed one.  Only a store may import it. */
export async function stored<Marked>(row: object, write: Promise<void>): Promise<Marked> {
  const record = await written(row, write);
  record.passed = undefined;
  record.behind = true;
  if (record.owner !== undefined) record.owner.stored = record.owner.tenant();
  keep(record, row);
  return row as Marked;
}

/** Waits for the `write` of a changed row.  Until the next act there is nothing to save. */
export async function saved(row: object, write: Promise<void>): Promise<void> {
  const record = await written(row, write);
  record.passed = "saved";
  record.behind = true;
}

/** Waits for the `write` that removes a row. */
export async function removed(row: object, write: Promise<void>): Promise<void> {
  await written(row, write);
}
