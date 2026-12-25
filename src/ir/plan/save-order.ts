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
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { type AnnouncingSave, announcementPlan } from "./after-save.js";
import { parentFirstSaves } from "./workflow-parent-saves.js";
import { nestedSaveScopes, type SaveEntry } from "./workflow-saves.js";

/** Whether the save of the row `name` that `at` describes is the one that first
 *  stores it: `creates` holds the statement that creates each created row. */
export function firstStores(
  at: AnnouncingSave | undefined,
  name: string,
  creates: ReadonlyMap<string, WorkflowStmtIR>,
): boolean {
  const create = creates.get(name);
  return create !== undefined && (at === undefined || at.writes.includes(create));
}

/** One step of a list's saves: a single row, or loaded rows written together. */
export type SaveStep =
  | { readonly kind: "one"; readonly save: SaveEntry }
  | { readonly kind: "together"; readonly saves: readonly SaveEntry[] };

/** The steps that store `saves`, the rows one point of a body writes.  `inserts`:
 *  the save is the one that first stores its row (`firstStores`). */
export function saveSteps(
  saves: readonly SaveEntry[],
  aggregates: readonly AggregateIR[],
  inserts: (save: SaveEntry) => boolean,
): SaveStep[] {
  const one = (save: SaveEntry): SaveStep => ({ kind: "one", save });
  const loaded = saves.filter((s) => !inserts(s));
  const type = loaded[0]?.aggName;
  const sameType =
    type !== undefined && loaded.length > 1 && loaded.every((s) => s.aggName === type);
  if (!sameType || aggregatesHaveUniqueKeys(aggregates.filter((a) => a.name === type)))
    return saves.map(one);
  return [...saves.filter(inserts).map(one), { kind: "together", saves: loaded }];
}

/** Whether some generated command handler of `ctx` writes rows of `aggregate`
 *  together, so that its repository needs the write for it. */
export function writesTogether(
  ctx: Pick<BoundedContextIR, "aggregates" | "commandHandlers">,
  aggregate: string,
): boolean {
  return (ctx.commandHandlers ?? []).some((h) => {
    if (h.extern) return false;
    const plan = announcementPlan(h.statements, h.savesAtExit);
    const creates = new Map<string, WorkflowStmtIR>();
    for (const st of h.statements)
      walkWorkflowStmtsDeep(st, (s) => {
        if (s.kind === "factory-let") creates.set(s.name, s);
      });
    const together = (
      saves: readonly SaveEntry[],
      at: (save: SaveEntry) => AnnouncingSave | undefined,
    ): boolean =>
      saveSteps(saves, ctx.aggregates, (s) => firstStores(at(s), s.name, creates)).some(
        (step) => step.kind === "together" && step.saves[0]?.aggName === aggregate,
      );
    const inList = (list: readonly WorkflowStmtIR[], saves: readonly SaveEntry[]): boolean => {
      const { before, remaining } = parentFirstSaves(list, saves);
      return (
        together(remaining, (s) => plan.atEnd(list, s.name)) ||
        [...before.values()].some((early) => together(early, plan.early)) ||
        list.some((st) => nestedSaveScopes(st).some((scope) => inList(scope.body, scope.saves)))
      );
    };
    return inList(h.statements, h.savesAtExit);
  });
}
