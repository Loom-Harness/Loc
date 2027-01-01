// The parts and lists of an aggregate, kept from its load to its save and to the next load.
//
//   const kept = keptBelow(work, "Store.Order", id, xmin);                     // a load by id
//   const read = asRead(work, "Store.Order", order, xmin, rowsBelow, plainFields);
//   keepLoaded(work, "Store.Order", id, xmin, kept, read);                     // its end
//   const { updated, was } = await updateRoot(work, "Store.Order", order, rowsBelow, plainFields, update);
//   await keepSaved(work, "Store.Order", order, below, fields, xmin);          // a save
//
// A save knows what its own row held when it was loaded (`asRead`) and writes what differs,
// so it must not write beside a change it has never seen: two requests that each append a part
// to what they loaded would leave one of the two.  Every save updates the root's row, which
// gives it a new `xmin`, the id Postgres keeps with each version of a row.  So an update that
// asks for the `xmin` of the load and finds its row proves that nobody saved the aggregate
// since, and holds it locked until the commit.  Where somebody did:
//
//   - a save that changes a part or a list is refused (`LostRow`, a 409), and so is one whose
//     operation decided something by them (`judgedByLists`): the request can be sent again,
//     and then works on what is there;
//   - any other save writes the plain fields it has changed, and no more: the last write wins
//     for each, and whatever else the other one stored stays.  A whole stale row would take
//     back a total the other one stored beside its part.
//
// The `xmin` is that of the transaction, so it does not tell two saves of one transaction
// apart.  `stored` does: each save leaves another one.  It lasts as long as the transaction, so
// a save whose transaction ends with it reads the new `xmin` of its row.
//
// A load always reads the root: the database says who may see the row, and which version it
// is.  It takes the rest from memory only as the database answered it before: once this
// transaction has changed a part, the next load reads the tables, because a column may store
// a value another way than the aggregate spelled it.
import {
  same,
  written,
} from "./changes";
import {
  LostRow,
  noteRead,
  readOf,
  wasJudgedByLists,
} from "./gate";
import {
  endsWithBody,
  type HandedWork,
  hasOpened,
  keep,
  kept,
  mayWrite,
} from "./work";

interface Kept {
  /** The version of the root the rows were read with; undefined for rows stored here. */
  readonly xmin: string | undefined;
  /** Undefined once a save has left rows it has not seen. */
  readonly rows: object | undefined;
  /** They are the rows as the database answered them, in its order. */
  readonly read: boolean;
  /** The last save of the aggregate in this transaction. */
  readonly stored: object | undefined;
}

/** What one copy of an aggregate held when it was loaded or last saved. */
interface Read {
  /** The version of its root; undefined once this copy was saved in the open transaction. */
  readonly xmin: string | undefined;
  readonly below: object;
  /** Its plain fields: for each, or for several an invariant ties together, their columns. */
  readonly fields: readonly object[];
  readonly stored: object | undefined;
}

/** What a load finds kept. */
export interface KeptBelow<Rows> {
  readonly entry: Kept | undefined;
  /** The rows below the root, a copy of its own; undefined where the load reads them. */
  readonly rows: Rows | undefined;
}

/** What the UPDATE of a root came to. */
export interface UpdatedRoot<Rows> {
  /** How many rows it changed: none, when the row is gone or a condition of it failed. */
  readonly updated: number;
  /** The rows the tables below the root hold, as far as the save has to change them. */
  readonly was: Rows;
}

/** `value` as it is now: a list or a json value of it is still the aggregate's, and a body
 *  may change that in place. */
function copied(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return new Date(value);
  if (Array.isArray(value)) return value.map(copied);
  const plain = written(value);
  if (plain !== value) return copied(plain);
  return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, copied(held)]));
}

const held = (work: HandedWork<unknown>, aggregate: string, id: string): Kept | undefined =>
  kept(work, aggregate, id) as Kept | undefined;

/** What is kept of a row whose root was just read with `xmin`. */
export function keptBelow<Rows>(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  xmin: string | undefined,
): KeptBelow<Rows> {
  const entry = held(work, aggregate, id);
  const holds = entry?.read === true && xmin !== undefined && (entry.xmin ?? xmin) === xmin;
  return { entry, rows: holds ? (copied(entry.rows) as Rows) : undefined };
}

/** Notes what `aggregate` holds as a load has just made it, before any body has seen it, and
 *  answers it.  `xmin` is the version its root was read with, and the root has to be read
 *  first: a save that commits before the rest is read then shows as another `xmin`. */
export function asRead<Aggregate extends object>(
  work: HandedWork<unknown>,
  name: string,
  aggregate: Aggregate & { readonly id: string },
  xmin: string | undefined,
  rowsBelow: (aggregate: Aggregate) => object,
  plainFields: (aggregate: Aggregate) => readonly object[],
): Aggregate {
  if (xmin === undefined) throw new Error(`${name} ${aggregate.id} was read without its xmin`);
  // A request that only reads saves nothing.
  if (hasOpened(work) && !mayWrite(work)) return aggregate;
  const below = copied(rowsBelow(aggregate)) as object;
  const fields = copied(plainFields(aggregate)) as object[];
  noteRead(aggregate, { xmin, below, fields, stored: held(work, name, aggregate.id)?.stored } satisfies Read);
  return aggregate;
}

/** Keeps the rows below the aggregate `read`, whose root a load has read with `xmin`, for the
 *  next load.  They are the rows as read, never those of a copy a body has changed.  `before`
 *  is what the load found kept; where a save has replaced that since, its rows stay. */
export function keepLoaded(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  xmin: string | undefined,
  before: KeptBelow<unknown>,
  read: object,
): void {
  if (xmin === undefined || before.rows !== undefined || !mayWrite(work)) return;
  if (held(work, aggregate, id) !== before.entry) return;
  const { below } = readOf(read) as Read;
  keep(work, aggregate, id, { xmin, rows: below, read: true, stored: before.entry?.stored } satisfies Kept);
}

/** Keeps the rows `below` and the `plain` fields of the `aggregate` a save has just stored.  `xmin` reads the version the
 *  root has now. */
export async function keepSaved(
  work: HandedWork<unknown>,
  name: string,
  aggregate: object & { readonly id: string },
  below: object,
  plain: readonly object[],
  xmin: () => Promise<string | undefined>,
): Promise<void> {
  const fields = copied(plain) as object[];
  const before = held(work, name, aggregate.id);
  const stored = {};
  if (overtaken.delete(aggregate)) {
    // Its parts are not those in the tables, so a later change of them is refused.
    noteRead(aggregate, { ...(readOf(aggregate) as Read), fields } satisfies Read);
    keep(work, name, aggregate.id, { xmin: undefined, rows: undefined, read: false, stored } satisfies Kept);
    return;
  }
  const unchanged = before?.read === true && same(before.rows, below) ? before.rows : undefined;
  const rows = unchanged ?? (copied(below) as object);
  keep(work, name, aggregate.id, { xmin: undefined, rows, read: unchanged !== undefined, stored } satisfies Kept);
  const read: Read = endsWithBody(work)
    ? { xmin: await xmin(), below: rows, fields, stored: undefined }
    : { xmin: undefined, below: rows, fields, stored };
  noteRead(aggregate, read);
}

/** The aggregates whose save is writing the plain fields alone. */
const overtaken = new WeakSet<object>();

/** What an UPDATE writes that takes back nothing of a save in between. */
export interface PlainWrite {
  /** The columns whose fields this copy has changed since it was loaded. */
  readonly changed: ReadonlySet<string>;
  /** The plain fields of the copy, by column. */
  readonly own: object;
}

/** What `aggregate` has changed of its plain `fields` since the load noted them. */
function plainWrite(read: Read, fields: readonly object[]): PlainWrite {
  const changed = fields.filter((field, at) => !same(read.fields[at], field));
  return { changed: new Set(changed.flatMap(Object.keys)), own: Object.assign({}, ...fields) as object };
}

/** Runs the `update` of the root of `aggregate`.  The first try asks for the version the aggregate was loaded with.
 *  Where that is gone, the second asks for none: it says whether the row is still there, and
 *  writes no more than `setOf` lets it. */
export async function updateRoot<Aggregate extends object, Rows extends object>(
  work: HandedWork<unknown>,
  name: string,
  aggregate: Aggregate & { readonly id: string },
  rowsBelow: (aggregate: Aggregate) => Rows,
  plainFields: (aggregate: Aggregate) => readonly object[],
  update: (xmin: string | undefined, plain: PlainWrite | undefined) => Promise<number>,
): Promise<UpdatedRoot<Rows>> {
  const read = readOf(aggregate) as Read | undefined;
  if (read === undefined) throw new Error(`${name} ${aggregate.id} was loaded without its version, so it cannot be saved`);
  const below = rowsBelow(aggregate);
  const decided = sentByLists(work, name, aggregate.id, read) || wasJudgedByLists(aggregate);
  if (held(work, name, aggregate.id)?.stored === read.stored) {
    const updated = await update(read.xmin, undefined);
    if (updated > 0) return { updated, was: read.below as Rows };
  }
  const updated = await update(undefined, plainWrite(read, plainFields(aggregate)));
  if (updated > 0) {
    // The transaction is undone with this error, and the second try with it.
    if (decided || !same(read.below, below)) throw new LostRow(name, aggregate.id);
    overtaken.add(aggregate);
  }
  return { updated, was: below };
}

/** What the UPDATE of a root sets: `row`, or of it what a `plain` write may.  That is the
 *  columns this copy has changed, and with them those the store fills in itself, such as who
 *  changed the row when: they are not what the copy says.  A copy that changed nothing sets
 *  its `id` alone.  `always` is a column every save counts up. */
export function setOf<Row extends object>(
  row: Row,
  plain: PlainWrite | undefined,
  always?: keyof Row & string,
): Partial<Row> {
  if (plain === undefined) return row;
  const { changed, own } = plain;
  const written = ([column, value]: [string, unknown]): boolean =>
    column === "id" ||
    column === always ||
    changed.has(column) ||
    (changed.size > 0 && Object.hasOwn(own, column) && !same(Reflect.get(own, column), value));
  return Object.fromEntries(Object.entries(row).filter(written)) as Partial<Row>;
}

/** Refuses to remove `aggregate` where that was decided by its parts or lists and somebody has
 *  saved it since it was loaded.  `xmin` reads the version its root has now, and locks it; a
 *  row that is gone is left to the DELETE. */
export async function removeAsRead(
  work: HandedWork<unknown>,
  name: string,
  aggregate: object & { readonly id: string },
  xmin: () => Promise<string | undefined>,
): Promise<void> {
  const read = readOf(aggregate) as Read | undefined;
  const sent = read !== undefined && sentByLists(work, name, aggregate.id, read);
  if (!sent && !wasJudgedByLists(aggregate)) return;
  if (read === undefined) throw new Error(`${name} ${aggregate.id} was loaded without its version, so it cannot be removed`);
  const now = await xmin();
  if (now === undefined) return;
  const moved = held(work, name, aggregate.id)?.stored !== read.stored || (read.xmin !== undefined && read.xmin !== now);
  if (moved) throw new LostRow(name, aggregate.id);
}

const seenAs = (name: string): string => `${name} seen`;

/** Says that the workflow that loaded `aggregate` decides by its parts or lists what it sends.
 *  The handler it sends to loads a copy of its own, so the version is kept for that one. */
export function sendsByLists(
  work: HandedWork<unknown>,
  name: string,
  aggregate: (object & { readonly id: string }) | null | undefined,
): void {
  const read = aggregate ? (readOf(aggregate) as Read | undefined) : undefined;
  if (aggregate && read?.xmin !== undefined) keep(work, seenAs(name), aggregate.id, read.xmin);
}

/** Whether a workflow around this one decided by the parts or lists of the row that `read` is a
 *  copy of.  Refuses the write where that copy is newer than the one the workflow saw, unless
 *  this transaction has saved the row in between: it is locked since. */
function sentByLists(work: HandedWork<unknown>, name: string, id: string, read: Read): boolean {
  const seen = kept(work, seenAs(name), id);
  if (seen === undefined || read.stored !== undefined) return false;
  if (read.xmin !== seen) throw new LostRow(name, id);
  return true;
}
