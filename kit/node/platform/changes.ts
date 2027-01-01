// Auto-generated.
// What a save has to write: the rows an aggregate holds, compared with the stored ones.

/** The difference between the stored rows of one table and the ones an aggregate holds. */
export interface Changes<Stored, Row> {
  readonly added: Row[];
  readonly changed: Row[];
  readonly removed: Stored[];
}

/** `value` as `JSON.stringify` reads it: a date or a decimal is its text. */
export const written = (value: unknown): unknown => {
  if (value === null || typeof value !== "object") return value ?? null;
  return "toJSON" in value && typeof value.toJSON === "function" ? value.toJSON() : value;
};

/** `value` as it is now: a list or a json value of it is still the aggregate's, and a body
 *  may change that in place. */
export function copied<T>(value: T): T;
export function copied(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return new Date(value);
  if (Array.isArray(value)) return value.map((entry: unknown) => copied(entry));
  const plain = written(value);
  if (plain !== value) return copied(plain);
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, copied(entry)]));
}

/** The entries of an object that reach the database: a json column drops an `undefined`. */
const held = (value: object): [string, unknown][] =>
  Object.entries(value).filter(([, entry]) => entry !== undefined);

/** Whether two column values are stored alike.  A value the driver spells another way than
 *  the aggregate counts as different, which costs a write and never loses one. */
export function same(a: unknown, b: unknown): boolean {
  const [one, other] = [written(a), written(b)];
  if (one === other) return true;
  if (one === null || other === null || typeof one !== "object" || typeof other !== "object") {
    return false;
  }
  if (Array.isArray(one) !== Array.isArray(other)) return false;
  if (Array.isArray(one) && Array.isArray(other)) {
    return one.length === other.length && one.every((entry, at) => same(entry, other[at]));
  }
  const entries = held(one);
  const theirs = new Map(held(other));
  return (
    entries.length === theirs.size &&
    entries.every(([key, entry]) => theirs.has(key) && same(entry, theirs.get(key)))
  );
}

/** Whether the stored row already holds every column `row` writes. */
const holds = (stored: object, row: object): boolean =>
  Object.entries(row).every(([column, value]) => same(Reflect.get(stored, column), value));

/** Compares the rows of one table by their key.  The stored ones are a list the driver read, or
 *  the one a load kept, whose columns may have narrower types. */
export function changes<Stored extends readonly object[], Row extends object>(
  stored: Stored,
  rows: readonly Row[],
  storedKey: (row: Stored[number]) => string,
  key: (row: Row) => string,
): Changes<Stored[number], Row> {
  const before = new Map(stored.map((row) => [storedKey(row), row]));
  const kept = new Set(rows.map(key));
  const added: Row[] = [];
  const changed: Row[] = [];
  for (const row of rows) {
    const was = before.get(key(row));
    if (!was) added.push(row);
    else if (!holds(was, row)) changed.push(row);
  }
  return { added, changed, removed: stored.filter((row) => !kept.has(storedKey(row))) };
}

/** Of `owners`, which are stored and hold one part of a kind each, those whose part the save
 *  changes, replaces, adds or removes.  The save reads what they hold by now, because another
 *  request may have put another part in the place of this one, and an owner would end up with
 *  two.  Every other owner is left alone. */
export function changedOwners<Row extends object>(
  before: readonly Row[],
  rows: readonly Row[],
  ownerOf: (row: Row) => string,
  owners: readonly string[],
): string[] {
  const was = new Map(before.map((row) => [ownerOf(row), row]));
  const is = new Map(rows.map((row) => [ownerOf(row), row]));
  return owners.filter((owner) => !same(was.get(owner), is.get(owner)));
}

/** The ids of the parts a save builds on: those in `before` it changes, or stores something
 *  below (`owners` are the owners of what it adds).  They have to be there still. */
export function builtOn<Row extends { readonly id: string }>(
  before: readonly Row[] | undefined,
  rows: readonly Row[],
  owners: readonly string[],
): string[] {
  const was = new Map(before?.map((row) => [row.id, row]));
  const hold = new Set(owners);
  return rows
    .filter((row) => {
      const stored = was.get(row.id);
      return stored !== undefined && (hold.has(row.id) || !holds(stored, row));
    })
    .map(({ id }) => id);
}

interface Element {
  readonly parentId: string;
}

const byOwner = <Row extends Element>(rows: readonly Row[]): Map<string, Row[]> => {
  const lists = new Map<string, Row[]>();
  for (const row of rows) {
    const list = lists.get(row.parentId);
    if (list) list.push(row);
    else lists.set(row.parentId, [row]);
  }
  return lists;
};

/** Compares the rows of a table whose elements have no key of their own: a list that differs
 *  is replaced whole, also one that was empty, because another request may have filled it
 *  since.  `owners` are the ids of the stored rows the lists belong to.  Both sides are
 *  ordered by position. */
export function changedLists<Row extends Element>(
  stored: readonly Element[],
  rows: readonly Row[],
  owners: readonly string[],
): { readonly replaced: string[]; readonly added: Row[] } {
  const before = byOwner(stored);
  const after = byOwner(rows);
  const equal = (owner: string): boolean => {
    const [was, is] = [before.get(owner) ?? [], after.get(owner) ?? []];
    return was.length === is.length && is.every((row, at) => holds(was[at]!, row));
  };
  return {
    replaced: owners.filter((owner) => !equal(owner)),
    added: [...after].flatMap(([owner, list]) => (equal(owner) ? [] : list)),
  };
}

/** The parameters Postgres takes in one statement. */
const MAX_PARAMETERS = 65_535;

/** How many of `rows` one statement takes: a row sends a parameter per column, an id one. */
const batchSize = (rows: readonly unknown[]): number => {
  const [row] = rows;
  const columns = typeof row === "object" && row !== null ? Object.keys(row).length : 1;
  return Math.min(500, Math.floor(MAX_PARAMETERS / Math.max(columns, 1)));
};

/** `rows` in slices small enough for one statement's parameter limit; no slice
 *  for no rows, so an empty collection sends nothing. */
export function batches<T>(rows: readonly T[], size = batchSize(rows)): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < rows.length; at += size) out.push(rows.slice(at, at + size));
  return out;
}
