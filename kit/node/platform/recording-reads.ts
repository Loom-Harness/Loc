// Reads that leave a record.  The serializer of an observed shape takes a
// `ServedRows` and names each row it serializes; the only way to hold one is
// inside `recordingReads`, which has the record written before it returns the
// answer.  So a route that answers an observed row without recording it does
// not compile, and one whose record fails does not answer.

import type { Wire } from "./wire";

/** A tagged field whose mask let the caller read it, with whose data it is.
 *  An empty one counts: that there is nothing is a fact about the person. */
export interface Disclosed {
  readonly field: string;
  readonly tags: readonly string[];
  /** The aggregate and the id of the row the value is about. */
  readonly of: readonly [type: string, id: string];
}

/** One row an answer holds. */
export interface ServedRow {
  readonly shape: string;
  readonly id: string;
  /** The names of the fields served.  One its mask hid from the caller is not;
   *  an empty one is. */
  readonly fields: readonly string[];
  readonly disclosed: readonly Disclosed[];
  /** The tenant the row belongs to, for a row of one. */
  readonly tenant?: string;
}

/** What a record is written on: the database handle and the events of the
 *  request, or of the transaction the read runs in.  Only a recorder looks
 *  inside. */
export interface ReadsAt {
  readonly db: object;
  readonly events: object;
}

/** Writes what a context's observers record of `rows`, the rows one answer
 *  serves.  `name` is the read that served them. */
export type Recorder = (at: ReadsAt, name: string, rows: readonly ServedRow[]) => Promise<void>;

class Served {
  private readonly rows = new Map<Recorder, Map<string, ServedRow>>();

  /** Name a row the answer holds.  A row it holds twice is recorded once, with
   *  all that was served of it. */
  add(recorder: Recorder, row: ServedRow): void {
    const rows = this.rows.get(recorder) ?? new Map<string, ServedRow>();
    this.rows.set(recorder, rows);
    const key = JSON.stringify([row.shape, row.id]);
    const seen = rows.get(key);
    rows.set(key, seen ? merged(seen, row) : row);
  }

  /** Name every row of `other` too. */
  addAll(other: Served): void {
    for (const [recorder, rows] of other.rows)
      for (const row of rows.values()) this.add(recorder, row);
  }

  async record(at: ReadsAt, name: string): Promise<void> {
    for (const [recorder, rows] of this.rows) await recorder(at, name, [...rows.values()]);
  }
}

function merged(a: ServedRow, b: ServedRow): ServedRow {
  const known = new Set(a.disclosed.map((d) => JSON.stringify(d)));
  return {
    ...a,
    fields: [...new Set([...a.fields, ...b.fields])],
    disclosed: [...a.disclosed, ...b.disclosed.filter((d) => !known.has(JSON.stringify(d)))],
  };
}

/** The rows one answer holds.  Only `recordingReads` makes one. */
export type ServedRows = Served;

/** Run `read`, record the rows its answer holds, then hand the answer back.
 *  Nothing is answered when the record fails: the request ends as an internal
 *  error. */
export async function recordingReads<T>(
  at: ReadsAt,
  name: string,
  read: (served: ServedRows) => Promise<T>,
): Promise<T> {
  const served = new Served();
  const answer = await read(served);
  try {
    await served.record(at, name);
  } catch (cause) {
    // Not the caller's fault, whatever an observer's body raised: never a 4xx.
    throw new Error(`the read ${name} was not recorded`, { cause });
  }
  return answer;
}

/** `T` without the mark that lets it be answered. */
type Unwired<T> = T extends Wire<infer U>
  ? U
  : T extends readonly (infer E)[]
    ? Unwired<E>[]
    : T;

/** Rows a reader serialized before its caller knows whether it answers them. */
export class HeldRows<T> {
  private readonly value: T;
  private readonly served: ServedRows;

  constructor(value: T, served: ServedRows) {
    this.value = value;
    this.served = served;
  }

  /** The rows for an answer, which names them. */
  answer(into: ServedRows): T {
    into.addAll(this.served);
    return this.value;
  }

  /** The rows for a body that computes on them and hands none of them on. */
  unanswered(): Unwired<T> {
    return this.value as Unwired<T>;
  }
}

/** What `read` serializes, held with the rows it names. */
export function heldRows<T>(read: (served: ServedRows) => T): HeldRows<T> {
  const served = new Served();
  return new HeldRows(read(served), served);
}

/** The disclosed values of `row`, one group per data subject; with `tags`, only
 *  the values that carry one of them. */
export function bySubject(
  row: ServedRow,
  tags?: readonly string[],
): { fields: string[]; subjectType: string; subjectId: string }[] {
  const groups = new Map<string, { fields: string[]; subjectType: string; subjectId: string }>();
  for (const { field, tags: carried, of } of row.disclosed) {
    if (tags && !tags.some((t) => carried.includes(t))) continue;
    const key = JSON.stringify(of);
    const group = groups.get(key) ?? { fields: [], subjectType: of[0], subjectId: of[1] };
    groups.set(key, group);
    if (!group.fields.includes(field)) group.fields.push(field);
  }
  return [...groups.values()];
}

/** A tagged field the caller could read, and the row it is about. */
export function disclosed(field: string, tags: readonly string[], of: Disclosed["of"]): Disclosed {
  return { field, tags, of };
}
