// The rows below an aggregate's root (its parts and lists), kept within a transaction from one
// load to the next, which then reads only the root.
//
//   const kept = keptBelow(work, "Store.Order", id, version);                    // a load
//   keepLoaded(work, "Store.Order", id, version, kept, () => rowsBelow(order));  // its end
//   keepSaved(work, "Store.Order", id, version, rowsBelow(order));               // a save
//
// They must still be what the tables hold.  Two things prove it:
//
//   - The root has the version they were read with.  Every save raises it, so nobody has saved
//     the aggregate since.  Only an aggregate that `is optimisticallyConcurrent` has one; for
//     any other, `version` is undefined.
//   - They were read after this transaction saved the root.  Its row is locked until the
//     commit, and everybody who changes what is below writes the root first.
//
// A load always reads the root: the database says who may see the row, and which version it
// is.  It takes the rest from memory only as the database answered it before: once this
// transaction has changed a part, the next load reads the tables, because a column may store
// a value another way than the aggregate spelled it.  What a savepoint kept goes when it is
// rolled back (`keep` in `work.ts`), and so does its lock.
import {
  copied,
  same,
} from "./changes";
import {
  type HandedWork,
  keep,
  kept,
  mayWrite,
} from "./work";

interface Kept {
  /** The version of the root the rows were read with. */
  readonly version: number | undefined;
  /** This transaction has saved the root. */
  readonly locked: boolean;
  /** The rows as the database answered them, in its order; undefined where the next load has
   *  to read them. */
  readonly rows: object | undefined;
}

/** What a load finds kept. */
export interface KeptBelow<Rows> {
  readonly entry: Kept | undefined;
  /** The rows below the root, a copy of its own; undefined where the load reads them. */
  readonly rows: Rows | undefined;
}

const held = (work: HandedWork<unknown>, aggregate: string, id: string): Kept | undefined =>
  kept(work, aggregate, id) as Kept | undefined;

/** Whether the rows of `entry` are those of a root at `version`. */
const current = (entry: Kept | undefined, version: number | undefined): entry is Kept =>
  entry !== undefined && (version === undefined ? entry.locked : entry.version === version);

/** What is kept of a row whose root was just read at `version`. */
export function keptBelow<Rows>(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  version: number | undefined,
): KeptBelow<Rows> {
  const entry = held(work, aggregate, id);
  return { entry, rows: current(entry, version) ? (copied(entry.rows) as Rows) : undefined };
}

/** Keeps the `rows` a load has read below a root it read at `version`.  The root has to be read
 *  first: a save that commits between the two reads then shows as another version.  They are the
 *  rows as read, never those of a copy a body has changed.  `before` is what the load found
 *  kept; where a save has replaced that since, its rows stay. */
export function keepLoaded(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  version: number | undefined,
  before: KeptBelow<unknown>,
  rows: () => object,
): void {
  const locked = before.entry?.locked === true;
  if (before.rows !== undefined || !mayWrite(work) || (version === undefined && !locked)) return;
  if (held(work, aggregate, id) !== before.entry) return;
  keep(work, aggregate, id, { version, locked, rows: copied(rows()) } satisfies Kept);
}

/** Notes that a save has stored `rows` below a root it left at `version`. */
export function keepSaved(
  work: HandedWork<unknown>,
  aggregate: string,
  id: string,
  version: number | undefined,
  rows: object,
): void {
  const before = held(work, aggregate, id);
  const unchanged =
    current(before, version === undefined ? undefined : version - 1) && same(before.rows, rows);
  keep(work, aggregate, id, {
    version,
    locked: true,
    rows: unchanged ? before.rows : undefined,
  } satisfies Kept);
}
