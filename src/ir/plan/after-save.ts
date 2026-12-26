// Which save each write of a handler body is announced after.
//
// A write's history row and log line follow the save that persists it, so a
// refused save leaves neither behind and a row's `after` is the saved state.
// Which save that is depends on where the write stands:
//
//   - saved by its own statement list (a loop body, a branch, the whole body):
//     announced right after that save;
//   - saved by an enclosing list (a loop calls an operation on a row loaded
//     ahead of it): the write may run any number of times before its one save,
//     so each run queues its announcement and the save drains the queue.  Such a
//     write's `after` is the state its own run left, never a later run's;
//   - saved only in arms of a following `match` (an operation whose result can
//     be an error): announced in each arm that saves it, and in no other.
//
// A write nothing saves is announced where it stands.

import type { WorkflowStmtIR } from "../types/loom-ir.js";
import { observedOperation } from "./handler-observation.js";
import { parentFirstSaves } from "./workflow-parent-saves.js";
import { nestedSaveScopes, type SaveEntry } from "./workflow-saves.js";

/** One save, and the writes announced after it, in source order. */
export interface AnnouncingSave {
  readonly writes: readonly WorkflowStmtIR[];
  /** Some write stands in a block nested in the save's list: every write of
   *  this save queues its announcement (they keep one order). */
  readonly queued: boolean;
  /** The last write has run whenever the save does.  One in a block that the save
   *  stands outside of (a loop's body, a branch) may not have. */
  readonly lastRan: boolean;
  /** Unique within the body. */
  readonly index: number;
}

export interface AnnouncementPlan {
  /** The saves `st` is announced after; empty when nothing saves it. */
  savesOf(st: WorkflowStmtIR): readonly AnnouncingSave[];
  /** The save `entry` the plan places ahead of a loop or branch. */
  early(entry: SaveEntry): AnnouncingSave | undefined;
  /** The save of `name` at the end of the statement list `body`. */
  atEnd(body: readonly WorkflowStmtIR[], name: string): AnnouncingSave | undefined;
  /** Whether the save `entry`, ahead of a loop or branch or at a list's end, has no
   *  write behind it: a domain service was handed the row since its last save, and no
   *  statement changed it (`parentFirstSaves`). */
  handedOnly(entry: SaveEntry): boolean;
  /** The saves whose announcements queue. */
  readonly queues: readonly AnnouncingSave[];
}

interface Scope {
  readonly body: readonly WorkflowStmtIR[];
  readonly saves: readonly SaveEntry[];
  readonly before: ReadonlyMap<number, readonly SaveEntry[]>;
  readonly remaining: readonly SaveEntry[];
  /** The enclosing list, and this list's statement in it. */
  readonly parent?: { readonly scope: Scope; readonly at: number };
}

interface Site {
  readonly writes: WorkflowStmtIR[];
  queued: boolean;
  lastRan: boolean;
  readonly index: number;
}

/** The announcement plan of a body whose end saves are `saves`. */
export function announcementPlan(
  body: readonly WorkflowStmtIR[],
  saves: readonly SaveEntry[],
): AnnouncementPlan {
  const early = new Map<SaveEntry, Site>();
  const ends = new Map<readonly WorkflowStmtIR[], Map<string, Site>>();
  const of = new Map<WorkflowStmtIR, Site[]>();
  const all: Site[] = [];
  const handed = new Set<SaveEntry>();
  const site = (): Site => {
    const s: Site = { index: all.length, lastRan: true, queued: false, writes: [] };
    all.push(s);
    return s;
  };
  const earlySite = (entry: SaveEntry): Site => {
    const s = early.get(entry) ?? site();
    early.set(entry, s);
    return s;
  };
  const endSite = (list: readonly WorkflowStmtIR[], name: string): Site => {
    const names = ends.get(list) ?? new Map<string, Site>();
    ends.set(list, names);
    const s = names.get(name) ?? site();
    names.set(name, s);
    return s;
  };

  /** The save of `name` in `scope` that follows its statement `at`. */
  const saveIn = (scope: Scope, at: number, name: string): Site | undefined => {
    for (const [index, entries] of scope.before) {
      const entry = entries.find((e) => e.name === name);
      if (entry && index > at) return earlySite(entry);
    }
    return scope.remaining.some((e) => e.name === name) ? endSite(scope.body, name) : undefined;
  };

  /** The lists nested in `stmts` that save `name`: the arms of the `match`
   *  over a call's result. */
  const armsSaving = (stmts: readonly WorkflowStmtIR[], name: string): Site[] =>
    stmts.flatMap((st) =>
      nestedSaveScopes(st).flatMap((s) =>
        s.saves.some((e) => e.name === name) ? [endSite(s.body, name)] : armsSaving(s.body, name),
      ),
    );

  const placeWrite = (st: WorkflowStmtIR, scope: Scope, at: number, name: string): void => {
    let sites: Site[] = [];
    for (let s = scope, i = at; ; s = s.parent.scope) {
      const found = saveIn(s, i, name);
      if (found) {
        if (s !== scope) found.queued = true;
        found.lastRan = s === scope;
        sites = [found];
        break;
      }
      if (!s.parent) break;
      i = s.parent.at;
    }
    if (sites.length === 0) sites = armsSaving(scope.body.slice(at + 1), name);
    for (const s of sites) s.writes.push(st);
    of.set(st, sites);
  };

  const walk = (
    list: readonly WorkflowStmtIR[],
    listSaves: readonly SaveEntry[],
    parent?: Scope["parent"],
  ): void => {
    const { before, handedOnly, remaining } = parentFirstSaves(list, listSaves);
    for (const e of handedOnly) handed.add(e);
    const scope: Scope = {
      before,
      body: list,
      remaining,
      saves: listSaves,
      ...(parent ? { parent } : {}),
    };
    list.forEach((st, at) => {
      const written = observedOperation(st);
      if (written) placeWrite(st, scope, at, written.subject);
      for (const nested of nestedSaveScopes(st)) walk(nested.body, nested.saves, { scope, at });
    });
  };
  walk(body, saves);

  return {
    atEnd: (list, name) => ends.get(list)?.get(name),
    early: (entry) => early.get(entry),
    handedOnly: (entry) => handed.has(entry),
    queues: all.filter((s) => s.queued),
    savesOf: (st) => of.get(st) ?? [],
  };
}
