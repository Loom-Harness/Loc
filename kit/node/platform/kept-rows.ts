// The rows below an aggregate's root (its parts and lists), kept from its load to its save,
// which then compares with them and reads no table again, and to the next load.
//
//   const kept = keptBelow(work, "Store.Order", id, rowVersion);                    // a load
//   keepLoaded(work, "Store.Order", id, rowVersion, kept, () => rowsBelow(order));  // its end
//   const rows = keptAt(work, "Store.Order", id, expected);                      // a save
//   keepSaved(work, "Store.Order", id, expected + 1, rowsBelow(order));          // its end
//
// They must still be what the tables hold.  Every save raises the version of the root's row
// (`row_version`) and finds it only at the version it expects.  So a save that found its row
// at the version the rows were kept with knows that nobody saved the aggregate since, and the
// row is locked from there to the commit.  What a savepoint kept goes when it is rolled back
// (`keep` in `work.ts`).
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
  /** The version of the root the rows belong to. */
  readonly rowVersion: number;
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

/** What is kept of a row whose root was just read at `rowVersion`. */
export function keptBelow<Rows>(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  rowVersion: number,
): KeptBelow<Rows> {
  const entry = held(work, aggregate, id);
  const holds = entry?.read === true && entry.rowVersion === rowVersion;
  return { entry, rows: holds ? (copied(entry.rows) as Rows) : undefined };
}

/** Keeps the `rows` a load has read below a root it read at `rowVersion`.  The root has to be read
 *  first: a save that commits between the two reads then shows as another version.  They are the
 *  rows as read, never those of a copy a body has changed.  `before` is what the load found
 *  kept; where a save has replaced that since, its rows stay. */
export function keepLoaded(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  rowVersion: number,
  before: KeptBelow<unknown>,
  rows: () => object,
): void {
  if (before.rows !== undefined || !mayWrite(work)) return;
  if (held(work, aggregate, id) !== before.entry) return;
  keep(work, aggregate, id, { rowVersion, rows: copied(rows()) as object, read: true } satisfies Kept);
}

/** The rows the tables below a root hold, for a save that has just found it at `rowVersion`;
 *  undefined where the save has to read them. */
export function keptAt<Rows>(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  rowVersion: number,
): Rows | undefined {
  const entry = held(work, aggregate, id);
  return entry?.rowVersion === rowVersion ? (entry.rows as Rows) : undefined;
}

/** Keeps the `rows` a save has just stored, whose root is at `rowVersion` now. */
export function keepSaved(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  rowVersion: number,
  rows: object,
): void {
  const before = held(work, aggregate, id);
  const unchanged = before?.read === true && same(before.rows, rows) ? before.rows : undefined;
  keep(work, aggregate, id, {
    rowVersion,
    rows: unchanged ?? (copied(rows) as object),
    read: unchanged !== undefined,
  } satisfies Kept);
}
