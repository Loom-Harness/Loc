// Which rows a body saves ahead of a nested statement, and what it then still
// owes at its end.  Two rules place such a save.
//
// PARENT FIRST: an aggregate the body creates, relative to the loops and
// branches that write rows referencing it.
// A body that creates an aggregate and then loops, creating rows that carry its
// id, writes the child rows inside the loop while the parent is still only in
// memory: a database enforcing the foreign key refuses the first child.  So a
// created aggregate is saved just before the first nesting statement that
// reads it and saves rows of its own — the parent exists by the time any child
// insert runs.  Every backend saves at that point; none decides it again.
//
// WITH: a `with currentUser = …` or `with currentTenant = …` block saves the rows
// it changes at its own end, under its own principal and tenant.  A row the body
// itself changed or created ahead of the block is therefore saved just before it,
// so that change is recorded, stamped and written as the one who made it.  For
// the same reason a list that holds such a block saves at its own end what it
// changed after the block: the list may be a loop's body, whose next turn enters
// the block again.
//
// Saving earlier moves the save, it does not repeat it: the exit (or branch
// end) save of a parent nothing changes afterwards is dropped.  A parent an
// operation changes after the loop keeps its exit save, which then writes the
// change.

import type { ExprIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { isGuardedCall } from "../util/effects.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { namesUsed } from "./workflow-names.js";
import { nestedSaveScopes, type SaveEntry } from "./workflow-saves.js";

/** What a statement list saves early and what it still saves at its end. */
export interface ParentFirstSaves {
  /** Statement index → the entries saved immediately before that statement. */
  readonly before: ReadonlyMap<number, readonly SaveEntry[]>;
  /** What the list saves at its end: its own end saves without those that an
   *  early save or a `with` block made needless, and what it changed after a
   *  `with` block that saves the same row. */
  readonly remaining: readonly SaveEntry[];
  /** Those of `before` and `remaining` that save a created row again only because a
   *  domain service was handed it since its last save: no statement of the body has
   *  changed it.  A target whose services cannot change a row has nothing to save. */
  readonly handedOnly: ReadonlySet<SaveEntry>;
}

/** True when `st` or anything nested in it saves rows of its own. */
function writesRows(st: WorkflowStmtIR): boolean {
  let found = false;
  walkWorkflowStmtsDeep(st, (s) => {
    if (nestedSaveScopes(s).some((scope) => scope.saves.length > 0)) found = true;
  });
  return found;
}

const isWith = (st: WorkflowStmtIR): boolean =>
  st.kind === "with-user" || st.kind === "with-tenant";

/** The saves the `with` blocks in `st` (itself or nested) stage, one per name. */
function savedByWith(st: WorkflowStmtIR): SaveEntry[] {
  const out = new Map<string, SaveEntry>();
  const visit = (s: WorkflowStmtIR): void => {
    for (const scope of nestedSaveScopes(s)) {
      if (isWith(s)) for (const e of scope.saves) if (!out.has(e.name)) out.set(e.name, e);
      scope.body.forEach(visit);
    }
  };
  visit(st);
  return [...out.values()];
}

/** True when `st` leaves `name` changed in memory and not saved: an operation
 *  called on it.  A nested body that saves it at its own end, as a branch, a
 *  `with` block and a list holding one do, leaves nothing; nor does a call whose
 *  result can be an error, which the arms of its `match` save. */
function leavesUnsaved(name: string, st: WorkflowStmtIR): boolean {
  if (st.kind === "op-call") return st.target === name && !isGuardedCall(st);
  const saves = (e: SaveEntry): boolean => e.name === name;
  return nestedSaveScopes(st).some(
    (scope) =>
      !scope.saves.some(saves) &&
      !scope.body.some((s) => savedByWith(s).some(saves)) &&
      scope.body.some((s) => leavesUnsaved(name, s)),
  );
}

/** True when `st` hands `name` to a domain service, at any depth. */
function passedToService(name: string, st: WorkflowStmtIR): boolean {
  let passed = false;
  walkWorkflowStmtsDeep(st, (s) => {
    if (s.kind !== "domain-service-call" || s.call.kind !== "call") return;
    if (s.call.args.some((a: ExprIR) => a.kind === "ref" && a.name === name)) passed = true;
  });
  return passed;
}

/** The early saves of one statement list, whose own end saves are `saves`. */
export function parentFirstSaves(
  body: readonly WorkflowStmtIR[],
  saves: readonly SaveEntry[],
): ParentFirstSaves {
  const creates = body.some((st) => st.kind === "factory-let");
  if (!creates && !body.some((st) => savedByWith(st).length > 0)) {
    return { before: new Map(), handedOnly: new Set(), remaining: saves };
  }
  const before = new Map<number, SaveEntry[]>();
  const bySave = new Map(saves.map((s) => [s.name, s]));
  const byWith = new Map(body.flatMap(savedByWith).map((e) => [e.name, e]));
  const names = new Set([...bySave.keys(), ...byWith.keys()]);
  const created = new Set<string>();
  const hoisted = new Set<string>();
  /** Created or changed since its last save, or handed to a service, which may have
   *  changed it. */
  const unsaved = new Set<string>();
  /** Of `unsaved`, those a statement of the body created or changed. */
  const written = new Set<string>();
  const handedOnly = new Set<SaveEntry>();
  body.forEach((st, i) => {
    const early = [...parentsReadBy(st, body.slice(0, i), hoisted, bySave), ...savedByWith(st)];
    for (const entry of early) {
      if (!unsaved.delete(entry.name)) continue;
      if (!written.delete(entry.name)) handedOnly.add(entry);
      hoisted.add(entry.name);
      before.set(i, [...(before.get(i) ?? []), entry]);
    }
    if (st.kind === "factory-let") {
      created.add(st.name);
      unsaved.add(st.name);
      written.add(st.name);
    }
    for (const name of names) {
      if (leavesUnsaved(name, st)) {
        unsaved.add(name);
        written.add(name);
      } else if (created.has(name) && passedToService(name, st)) {
        unsaved.add(name);
      }
    }
  });
  const placed = (name: string): boolean => hoisted.has(name) || byWith.has(name);
  const remaining = [
    ...saves.filter((s) => !placed(s.name) || unsaved.has(s.name)),
    ...[...byWith.values()].filter((e) => !bySave.has(e.name) && unsaved.has(e.name)),
  ];
  for (const e of remaining) if (placed(e.name) && !written.has(e.name)) handedOnly.add(e);
  return { before, handedOnly, remaining };
}

/** The aggregates `ahead` creates that `st` reads while saving rows of its own,
 *  and that no earlier statement had saved early (`hoisted`). */
function parentsReadBy(
  st: WorkflowStmtIR,
  ahead: readonly WorkflowStmtIR[],
  hoisted: ReadonlySet<string>,
  bySave: ReadonlyMap<string, SaveEntry>,
): SaveEntry[] {
  if (nestedSaveScopes(st).length === 0 || !writesRows(st)) return [];
  const read = namesUsed(st.kind === "for-each" ? st.body : bodiesOf(st));
  return ahead.flatMap((created) => {
    if (created.kind !== "factory-let" || hoisted.has(created.name)) return [];
    const entry = bySave.get(created.name);
    return entry && read.has(created.name) ? [entry] : [];
  });
}

/** What a body's own end still saves once the early saves are placed: the
 *  list a handler or reactor renders after its statements. */
export function savesOwedAtExit(
  body: readonly WorkflowStmtIR[],
  saves: readonly SaveEntry[],
): readonly SaveEntry[] {
  return parentFirstSaves(body, saves).remaining;
}

function bodiesOf(st: WorkflowStmtIR): WorkflowStmtIR[] {
  return nestedSaveScopes(st).flatMap((scope) => [...scope.body]);
}

/** `st` with each of its bodies' end saves reduced to what that body still
 *  owes after its early saves (`parentFirstSaves`); a statement that nests no
 *  body is returned as is. */
export function withParentFirstSaves(st: WorkflowStmtIR): WorkflowStmtIR {
  const left = (body: readonly WorkflowStmtIR[], saves: readonly SaveEntry[]): SaveEntry[] => [
    ...parentFirstSaves(body, saves).remaining,
  ];
  switch (st.kind) {
    case "for-each":
      return { ...st, savesPerIteration: left(st.body, st.savesPerIteration) };
    case "if-let":
    case "if":
      return {
        ...st,
        savesInThen: left(st.thenBody, st.savesInThen),
        savesInElse: left(st.elseBody ?? [], st.savesInElse),
      };
    case "variant-match":
      return {
        ...st,
        arms: st.arms.map((a) => ({ ...a, savesInArm: left(a.body, a.savesInArm) })),
        savesInElse: left(st.elseBody ?? [], st.savesInElse),
      };
    case "with-user":
    case "with-tenant":
      return { ...st, savesInScope: left(st.body, st.savesInScope) };
    case "precondition":
    case "requires":
    case "emit":
    case "factory-let":
    case "repo-let":
    case "expr-let":
    case "history-let":
    case "event-stream-let":
    case "instance-let":
    case "projection-let":
    case "assign":
    case "repo-run":
    case "op-call":
    case "repo-delete":
    case "resource-call":
    case "domain-service-call":
    case "fail":
    case "not-found":
    case "send":
      return st;
    default: {
      const _exhaustive: never = st;
      return _exhaustive;
    }
  }
}
/** A created aggregate whose write moves to its save point: the statement that
 *  creates it (`index`) and the statement it is written before (`before`), or
 *  `"exit"` for the end of the list. */
export interface DeferredCreate {
  readonly index: number;
  readonly name: string;
  readonly before: number | "exit";
}

/** The created aggregates of one statement list whose write belongs at the
 *  list's save point, not where the body creates them.
 *
 *  A body saves a created aggregate at its save point — just before the first
 *  loop or branch that reads it and writes rows of its own
 *  (`parentFirstSaves`), else at the list's end — so a guard that fails first
 *  leaves nothing.  A backend that persists a create where it is written moves
 *  the write to that point, unless a statement in between reads the aggregate
 *  (`trailing`: the expressions the list's result evaluates after it), which
 *  needs it stored sooner. */
export function deferredCreates(
  body: readonly WorkflowStmtIR[],
  saves: readonly SaveEntry[],
  trailing: readonly (ExprIR | undefined)[] = [],
): DeferredCreate[] {
  const { before } = parentFirstSaves(body, saves);
  const placedAt = new Map<string, number>();
  for (const [at, entries] of before) for (const e of entries) placedAt.set(e.name, at);
  const out: DeferredCreate[] = [];
  body.forEach((st, index) => {
    if (st.kind !== "factory-let" || !saves.some((s) => s.name === st.name)) return;
    const at = placedAt.get(st.name);
    const readBetween = namesUsed(body.slice(index + 1, at ?? body.length), at ? [] : trailing);
    if (readBetween.has(st.name)) return;
    out.push({ index, name: st.name, before: at ?? "exit" });
  });
  return out;
}
