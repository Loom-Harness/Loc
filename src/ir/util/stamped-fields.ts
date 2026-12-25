import type { ContextStampIR } from "../types/loom-ir.js";

/** A persist the lifecycle stamps run on. */
export type StampPersist = "insert" | "update";

/** The stamp events one persist applies — THE decision every backend reads.
 *  An INSERT applies `stamp onCreate` only; an UPDATE applies `stamp onUpdate`
 *  only.  A stamp meant for both is written as two blocks (`timestamped` / `attributed`'s
 *  `updatedAt` is assigned in `onCreate` and again in `onUpdate`). */
export function stampEventsFor(persist: StampPersist): readonly ContextStampIR["event"][] {
  return persist === "insert" ? ["create"] : ["update"];
}

/** Every field a lifecycle stamp writes on INSERT — the `onCreate` targets.
 *  The factory leaves them to the stamp, so a create input need not supply
 *  them and a server-owned column carrying one is not unconstructible.  An
 *  `onUpdate` target is not here: a fresh row does not run that stamp, so the
 *  field needs its own default, optionality or an `onCreate` assignment. */
export function stampedFields(agg: {
  contextStamps?: readonly ContextStampIR[];
}): ReadonlySet<string> {
  const events = stampEventsFor("insert");
  return new Set(
    (agg.contextStamps ?? [])
      .filter((s) => events.includes(s.event))
      .flatMap((s) => s.assignments.map((a) => a.field)),
  );
}
