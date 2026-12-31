// The rows below an aggregate's root (its parts and lists), kept from its load to its save,
// which then compares with them and reads no table again, and to the next load.
//
//   const kept = keptBelow(work, "Store.Order", id, xmin);                       // a load
//   keepLoaded(work, "Store.Order", id, xmin, kept, () => rowsBelow(order));     // its end
//   const { updated, rows } = await updateKept(work, "Store.Order", id, update); // a save
//   keepSaved(work, "Store.Order", id, rowsBelow(order));                        // its end
//
// They must still be what the tables hold.  Every save updates the root's row, which gives
// it a new `xmin`, the id Postgres keeps with each version of a row.  So an update that asks
// for the `xmin` of the load and finds its row proves that nobody saved the aggregate since.
//
// A row this transaction saved needs no such proof: it is locked until the commit.  What a
// savepoint kept goes when it is rolled back (`keep` in `work.ts`).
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
  type HandedWork,
  keep,
  kept,
  mayWrite,
} from "./work";

interface Kept {
  /** The version of the root the rows were read with; undefined for rows stored here. */
  readonly xmin: string | undefined;
  readonly rows: object;
  /** They are the rows as the database answered them, in its order. */
  readonly read: boolean;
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
  /** The rows the tables below the root still hold; undefined where the save has to read
   *  them. */
  readonly rows: Rows | undefined;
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

/** Keeps the `rows` a load has read below a root it read with `xmin`.  The root has to be read
 *  first: a save that commits between the two reads then shows as another `xmin`.  They are the
 *  rows as read, never those of a copy a body has changed.  `before` is what the load found
 *  kept; where a save has replaced that since, its rows stay. */
export function keepLoaded(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  xmin: string | undefined,
  before: KeptBelow<unknown>,
  rows: () => object,
): void {
  if (xmin === undefined || before.rows !== undefined || !mayWrite(work)) return;
  if (held(work, aggregate, id) !== before.entry) return;
  keep(work, aggregate, id, { xmin, rows: copied(rows()) as object, read: true } satisfies Kept);
}

/** Keeps the `rows` a save has just stored. */
export function keepSaved(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  rows: object,
): void {
  const before = held(work, aggregate, id);
  const unchanged = before?.read === true && same(before.rows, rows) ? before.rows : undefined;
  keep(work, aggregate, id, {
    xmin: undefined,
    rows: unchanged ?? (copied(rows) as object),
    read: unchanged !== undefined,
  } satisfies Kept);
}

/** Runs the `update` of a root, which answers how many rows it changed.  The first try asks
 *  for the `xmin` the kept rows were read with; when somebody has saved the aggregate since,
 *  or nothing is kept, it runs without. */
export async function updateKept<Rows>(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  update: (xmin: string | undefined) => Promise<number>,
): Promise<UpdatedRoot<Rows>> {
  const before = held(work, aggregate, id);
  if (before !== undefined) {
    const updated = await update(before.xmin);
    if (updated > 0) return { updated, rows: before.rows as Rows };
    keep(work, aggregate, id, undefined);
    if (before.xmin === undefined) return { updated, rows: undefined };
  }
  return { updated: await update(undefined), rows: undefined };
}
