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
// One entry can work in several tenants (`with currentTenant = …`), so a row that belongs
// to a tenant is changed and stored by a caller of that tenant only (`ownRow`).
import {
  afterwards,
  entryOf,
  type HandedWork,
  hasStored,
  noteStored,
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
  /** Undefined on a row as it was loaded. */
  passed?: Passed | undefined;
  /** The act that failed partway through changing the row. */
  partway?: string;
  /** The work a store last took it on (`onceSettled`). */
  takenOn?: HandedWork<unknown>;
}

interface Owner {
  /** The tenant the row names; empty on a row that is not stored yet. */
  readonly tenant: () => unknown;
  /** The tenant of the caller it was loaded or made for. */
  readonly takenIn: string | null;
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

const ownerOf = <Row extends object>(
  work: HandedWork<unknown>,
  row: Row,
  field: keyof Row | undefined,
  shared: boolean,
): Owner | undefined =>
  field === undefined
    ? undefined
    : { tenant: () => row[field], takenIn: tenantOf(work), shared };

/** Refuses a row of another tenant than the caller of `work` works in.  A caller without a
 *  tenant, such as the system in a timer's tick, is held to none. */
function ownRow(work: HandedWork<unknown>, { owner, passed }: RowRecord, what: string): void {
  const here = tenantOf(work);
  if (owner === undefined || here === null) return;
  const named = owner.tenant();
  const fresh = passed === "new" || named == null || named === "";
  // An id reads the same in either case.
  if (!fresh && String(named).toLowerCase() === here.toLowerCase()) return;
  if ((fresh || owner.shared) && (owner.takenIn === here || (fresh && owner.takenIn === null))) return;
  throw new UngatedRow(
    `${what}: this row belongs to another tenant than the one the caller works in`,
  );
}

/** The record of `row` for an act of `work`.  A row of another entry was read, and perhaps
 *  changed, by what somebody else is allowed. */
function heldBy(work: HandedWork<unknown>, row: object, act: string): RowRecord {
  const entry = entryOf(work);
  const record = records.get(row);
  if (record?.entry !== entry) throw elsewhere(act);
  ownRow(work, record, act);
  return record;
}

/** Records that a store on `work` loaded `row`; `field` names its tenant.  Only a store may
 *  import it. */
export function asLoaded<Row extends object>(
  work: HandedWork<unknown>,
  row: Row,
  field?: keyof Row,
  shared = false,
): Row {
  records.set(row, { entry: entryOf(work), acts: [], owner: ownerOf(work, row, field, shared) });
  return row;
}

/** Records that a row's gate has passed; `field` names the tenant of a new one.  Only a
 *  gates module may import it. */
export function pass<Row extends object>(
  work: HandedWork<unknown>,
  row: Row,
  as: Passed,
  field?: keyof Row,
  shared = false,
): Row {
  if (as === "new")
    records.set(row, { entry: entryOf(work), acts: [], owner: ownerOf(work, row, field, shared), admits: work.caller, passed: as });
  else heldBy(work, row, `no gate makes it ${as}`).passed = as;
  return row;
}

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
      if (record.passed !== "new") record.passed = "changed";
      return answer;
    })
    .finally(() => acts.splice(acts.indexOf(act), 1));
  // The caller's `await` still sees a refusal; without one, `save` reports it.
  result.catch(() => {});
  return result;
}

/** Runs the operation of an act whose gates have passed.  One that throws may have
 *  assigned some of its fields, so its row is not stored any more.  Only a gates module
 *  may import it. */
export function change<Result>(row: object, act: string, operation: () => Result): Result {
  try {
    return operation();
  } catch (err) {
    records.get(row)!.partway = act;
    throw err;
  }
}

/** Refuses a row of `aggregate` a store on `work` may not take: an act is still running on it,
 *  one failed partway, none made it what `as` says, or its gates ran in another entry. */
export function assertPassed(
  work: HandedWork<unknown>,
  row: object,
  as: Passed,
  aggregate: string,
): void {
  const entry = entryOf(work);
  const record = records.get(row);
  const act = record?.acts[0];
  if (act !== undefined) throw new UngatedRow(`${act} was not awaited before the row was saved`);
  if (record?.partway !== undefined)
    throw new UngatedRow(
      `${record.partway} failed partway through this ${aggregate}: load it again to change it`,
    );
  if (record?.passed !== as)
    throw new UngatedRow(
      `a store takes a ${as} ${aggregate}, and this one is ${record?.passed ?? "as it was loaded"}: only the functions of its gates module change a row`,
    );
  if (record.entry !== entry) throw elsewhere(`a store does not take this ${aggregate}`);
  ownRow(work, record, `a store does not take this ${aggregate}`);
  noteStored(work);
  record.takenOn = work;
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

/** The new row is stored: the next act on it makes it a changed one. */
export function stored(row: object): void {
  records.get(row)!.passed = undefined;
}
