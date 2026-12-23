// What a workflow body's reads return: the rows as the body has changed them.
//
// A workflow without `transactional` writes once, at its end
// (`workflowWritePoint`, transaction `end`): until then its changes live in
// memory and the database still holds the committed rows.  A read later in the
// same body nevertheless returns the body's own copy of a row it already read,
// changed, created or deleted:
//
//   * a row the body read before is the SAME copy, with every change the body
//     made to it, whether or not that change is staged yet;
//   * a row the body created and staged is found by its id;
//   * a row the body deleted reads as absent.
//
// So a body that reads a row again and changes it again writes both changes,
// once, at its end; it never writes a stale copy over its own earlier change.
// A `transactional` body needs none of this: it holds its transaction from the
// first read and reads its own writes from the database.
//
// Which repositories read through the body's copies is decided here: those of
// the aggregates an `end` body changes (an operation call on a loaded row,
// `Agg.create`, a delete).  A repository of an aggregate the body only reads
// returns the database's rows as they are.  Backends render the copies; none
// decides which repositories need them (`test/system/workflow-plan-census.test.ts`,
// rule `own-reads`).

import type { BoundedContextIR, SystemIR, WorkflowIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { workflowWritePoint } from "./workflow-write-point.js";

/** The aggregates whose repositories the workflow's command body reads
 *  through its own copies: the aggregates an `end` body changes, by name.
 *  Empty for a `transactional` body, and for a body that changes nothing. */
export function ownCopyAggregates(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  sys?: SystemIR,
): ReadonlySet<string> {
  if (workflowWritePoint(wf, ctx, sys).transaction !== "end") return new Set();
  const out = new Set<string>();
  for (const st of wf.statements)
    walkWorkflowStmtsDeep(st, (n) => {
      const agg = changedAggregate(n);
      if (agg !== undefined) out.add(agg);
    });
  return out;
}

/** The statements that change an aggregate: an operation call on a loaded
 *  row, `Agg.create`, a delete. */
const CHANGES: ReadonlySet<WorkflowStmtIR["kind"]> = new Set([
  "op-call",
  "factory-let",
  "repo-delete",
]);

/** The aggregate a statement changes, if it changes one. */
function changedAggregate(n: WorkflowStmtIR): string | undefined {
  return CHANGES.has(n.kind) && "aggName" in n ? n.aggName : undefined;
}
