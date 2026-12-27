// The order in which a list of saves writes its rows.
//
// Two requests that change the same two rows in opposite order each hold one row
// and wait for the other, and the database breaks the deadlock by refusing one of
// them.  So the loaded rows a list saves are written in the order of their ids,
// whatever order the body names them in.  A command handler changes one aggregate
// type, so an order among the rows of one type is all there is to decide.
//
//   - Created rows are inserted first, in the body's order: a later one may name an
//     earlier one, and a changed row may name a created one.
//   - An aggregate with a `unique` key keeps the body's order.  One row may give up
//     the value another takes, which works in one order only, and only the author
//     knows which.
//   - The events go out in the same two parts: those of the created rows, then those of
//     the changed ones, each in the body's order.  Ids are random, so events sent in id
//     order would leave in a different order each time.
//
// Three shapes can still deadlock, and then answer `CONCURRENT_WRITE`: a loop that
// saves a row in each turn, a save in the middle of a body, and one transaction
// over several sent commands.

import type { AggregateIR, BoundedContextIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { aggregatesHaveUniqueKeys } from "../util/aggregate-flags.js";
import { type AnnouncingSave, announcementPlan } from "./after-save.js";
import { LIVE_SAVES, parentFirstSaves } from "./workflow-parent-saves.js";
import { nestedSaveScopes, type SaveEntry } from "./workflow-saves.js";

type Create = Extract<WorkflowStmtIR, { kind: "factory-let" }>;

/** The create of the row `name` that the save `at` first stores.  A create is always
 *  among the writes of the save that stores its row (`announcementPlan`). */
export const firstStored = (at: AnnouncingSave, name: string): Create | undefined =>
  at.writes.find((w): w is Create => w.kind === "factory-let" && w.name === name);

/** A save, and what it stores. */
export interface PlacedSave {
  readonly save: SaveEntry;
  readonly at: AnnouncingSave;
}

/** One step of a list's saves: a single row, or loaded rows written together. */
export type SaveStep =
  | { readonly kind: "one"; readonly one: PlacedSave }
  | { readonly kind: "together"; readonly saves: readonly PlacedSave[] };

/** The steps that store `saves`, the rows one point of a body writes. */
export function saveSteps(
  saves: readonly PlacedSave[],
  aggregates: readonly AggregateIR[],
): SaveStep[] {
  const one = (save: PlacedSave): SaveStep => ({ kind: "one", one: save });
  const created = (s: PlacedSave): boolean => firstStored(s.at, s.save.name) !== undefined;
  const loaded = saves.filter((s) => !created(s));
  const type = loaded[0]?.save.aggName;
  const sameType =
    type !== undefined && loaded.length > 1 && loaded.every((s) => s.save.aggName === type);
  if (!sameType || aggregatesHaveUniqueKeys(aggregates.filter((a) => a.name === type)))
    return saves.map(one);
  return [...saves.filter(created).map(one), { kind: "together", saves: loaded }];
}

/** Whether some generated command handler of `ctx` writes rows of `aggregate`
 *  together, so that its repository needs the write for it. */
export function writesTogether(
  ctx: Pick<BoundedContextIR, "aggregates" | "commandHandlers">,
  aggregate: string,
): boolean {
  return (ctx.commandHandlers ?? []).some((h) => {
    if (h.extern) return false;
    const plan = announcementPlan(h.statements, h.savesAtExit, LIVE_SAVES);
    const together = (
      saves: readonly SaveEntry[],
      siteOf: (save: SaveEntry) => AnnouncingSave | undefined,
    ): boolean => {
      const placed = saves.flatMap((save): PlacedSave[] => {
        const at = siteOf(save);
        return at ? [{ save, at }] : [];
      });
      return saveSteps(placed, ctx.aggregates).some(
        (step) => step.kind === "together" && step.saves[0]?.save.aggName === aggregate,
      );
    };
    const inList = (list: readonly WorkflowStmtIR[], saves: readonly SaveEntry[]): boolean => {
      const { before, remaining } = parentFirstSaves(list, saves, LIVE_SAVES);
      return (
        together(remaining, (s) => plan.atEnd(list, s.name)) ||
        [...before].some(([at, early]) => together(early, (s) => plan.early(list[at]!, s.name))) ||
        list.some((st) => nestedSaveScopes(st).some((scope) => inList(scope.body, scope.saves)))
      );
    };
    return inList(h.statements, h.savesAtExit);
  });
}
