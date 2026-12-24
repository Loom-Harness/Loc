// What a create written `ignoring X` / `ignoring *` takes over from the
// capability stamps.
//
// The clause skips the named capabilities' stamps for that one row, so every
// field they stamp (on create or on update) is supplied by the caller instead.
// The validator requires those fields and the emitters keep their values
// through the insert; both read them here.
//
// Only a capability's stamp can be named: an aggregate's own `stamp` block has
// no capability and always runs, and the tenant is set by
// `with currentTenant`, never dropped.

import { UNIGNORABLE_STAMP_CAPABILITY } from "../../util/unignorable-stamp.js";
import type { AggregateIR, BoundedContextIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";

export interface IgnoreStance {
  bypassAll?: boolean;
  bypassCaps?: readonly string[];
}

export function ignoresStamps(stance: IgnoreStance): boolean {
  return stance.bypassAll === true || (stance.bypassCaps?.length ?? 0) > 0;
}

/** The capabilities that stamp a field of `agg`, in first-declared order. */
export function stampingCapabilities(agg: AggregateIR): string[] {
  const names = new Set<string>();
  for (const s of agg.contextStamps ?? []) {
    for (const a of s.assignments) if (a.capability) names.add(a.capability);
  }
  return [...names];
}

/** The fields a create of `agg` under `stance` must supply itself. */
export function importedStampFields(agg: AggregateIR, stance: IgnoreStance): string[] {
  if (!ignoresStamps(stance)) return [];
  const named = stance.bypassAll ? stampingCapabilities(agg) : (stance.bypassCaps ?? []);
  const skipped = new Set(named.filter((c) => c !== UNIGNORABLE_STAMP_CAPABILITY));
  const fields = new Set<string>();
  for (const s of agg.contextStamps ?? []) {
    for (const a of s.assignments) {
      if (a.capability && skipped.has(a.capability)) fields.add(a.field);
    }
  }
  return [...fields];
}

/** Every field of `aggName` that some create in `ctx` supplies past a stamp —
 *  empty when no create of the aggregate ignores one. */
export function aggregateImportedFields(ctx: BoundedContextIR, agg: AggregateIR): string[] {
  const fields = new Set<string>();
  const visit = (statements: readonly WorkflowStmtIR[]): void => {
    for (const top of statements) {
      walkWorkflowStmtsDeep(top, (st) => {
        if (st.kind !== "factory-let" || st.aggName !== agg.name) return;
        for (const f of importedStampFields(agg, st)) fields.add(f);
      });
    }
  };
  for (const h of ctx.commandHandlers ?? []) visit(h.statements);
  for (const w of ctx.workflows ?? []) {
    for (const c of w.creates ?? []) visit(c.statements);
    for (const s of w.subscriptions ?? []) visit(s.statements);
  }
  return [...fields];
}
