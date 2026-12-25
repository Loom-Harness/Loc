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
// The types tell the rows apart where nobody writes around them.  An alias, an `any`
// or an array of the wider type does, and compiles, so the acts are recorded here as
// well, and a store takes a row by its record.

/** What a store may do with a row: `insert`, `save` or `remove` it. */
export type Passed = "new" | "changed" | "removed";

const passed = new WeakMap<object, Passed>();

/** The act that failed partway through changing a row. */
const partway = new WeakMap<object, string>();

/** The acts still running on a row, oldest first. */
const running = new WeakMap<object, string[]>();

/** Records that a row's gate has passed.  Only a gates module may import it. */
export function pass<Row extends object>(row: Row, as: Passed): Row {
  passed.set(row, as);
  return row;
}

/** Runs an act, which leaves its row changed, or new if it was.  Until it settles the
 *  row cannot be saved, so a call without `await` fails instead of storing the row as
 *  it was.  Only a gates module may import it. */
export function gatedAsync<Result>(
  row: object,
  act: string,
  run: () => Promise<Result>,
): Promise<Result> {
  const acts = running.get(row) ?? [];
  running.set(row, acts);
  acts.push(act);
  const result = run()
    .then((answer) => {
      if (passed.get(row) !== "new") passed.set(row, "changed");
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
    partway.set(row, act);
    throw err;
  }
}

/** Refuses a row a store may not take: an act is still running on it, one failed
 *  partway, or none made it what `as` says. */
export function assertPassed(row: object, as: Passed): void {
  const act = running.get(row)?.[0];
  if (act !== undefined) throw new Error(`${act} was not awaited before the row was saved`);
  const failed = partway.get(row);
  if (failed !== undefined)
    throw new Error(`${failed} failed partway through this row: load it again to change it`);
  const is = passed.get(row);
  if (is !== as)
    throw new Error(
      `a store takes a ${as} row, and this one is ${is ?? "as it was loaded"}: only the functions of its gates module change a row`,
    );
}

/** The new row is stored: the next act on it makes it a changed one. */
export function stored(row: object): void {
  passed.delete(row);
}
