// An act on a row.  Every act is awaited: its gate may ask the database
// (`requires exists …`), now or once the model gains such a gate.
//
//   const once = await relabelNote(caller, db, note, "x"); // gatedAsync inside
//   relabelNote(caller, db, once, "y");                    // not awaited
//   await notes.save(once);                                // assertSettled inside
//
// `save` takes only what an act returned, so the compiler sees a forgotten
// `await` on the first act on a row; `save` itself sees one on a later act.

/** The acts still running on a row, oldest first. */
const running = new WeakMap<object, string[]>();

/** Runs an act.  Until it settles its row cannot be saved, so a call without `await` fails instead of storing the row
 *  as it was.  Only a gates module may import it. */
export function gatedAsync<Result>(
  row: object,
  act: string,
  run: () => Promise<Result>,
): Promise<Result> {
  const acts = running.get(row) ?? [];
  running.set(row, acts);
  acts.push(act);
  const result = run().finally(() => acts.splice(acts.indexOf(act), 1));
  // The caller's `await` still sees a refusal; without one, `save` reports it.
  result.catch(() => {});
  return result;
}

/** Refuses a row with an act still running on it.  A store's `save` calls it. */
export function assertSettled(row: object): void {
  const act = running.get(row)?.[0];
  if (act !== undefined) throw new Error(`${act} was not awaited before the row was saved`);
}
