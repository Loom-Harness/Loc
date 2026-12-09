// Where a workflow's command body writes: its ONE write point.
//
// A workflow body writes once.  Its state row, every aggregate change it makes
// and the outbox rows of its durable `emit`s commit together, in one
// transaction, at the write point; nothing is written before it, so a failure
// anywhere before the commit keeps nothing of the body's own.  What a body
// sends commits elsewhere: a lone `send` and a `step` block that commit on
// their own are child scopes with their own commit (`stepTransaction`), and
// they stay committed when the body later fails (their `undo` runs).
//
// Two modes reach that one write:
//
//   - `end` (a workflow without `transactional`): the body holds no
//     transaction.  It reads, decides and changes aggregates in memory; every
//     write it reaches before its end — a created parent saved ahead of the
//     loop that writes its children, the end of a loop iteration or branch
//     that changed a row, a delete — is STAGED in the order the body reaches
//     it.  The write point opens one short transaction, writes the staged
//     rows in that order (so a parent still precedes its children), then the
//     end saves, the audit rows, the state row, the lineage and the outbox
//     rows, and commits.
//   - `held` (a `transactional` workflow): the transaction is held from the
//     body's first read, at the workflow's isolation level; the body's writes
//     run in it where they are reached, and the write point is its commit.
//
// Either way the operations' events are buffered while the transaction is
// open and dispatched once it has committed, and the workflow's non-durable
// `emit`s go last.
//
// Durable runs will give each step block its own write point; the scope list
// (`workflowWriteScopes`) already names every child scope and the transaction
// it commits in, so a run's position can be recorded against it.

import type { BoundedContextIR, IsolationLevel, SystemIR, WorkflowIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { commandCreateCorrelationParam } from "../util/workflow-own-state.js";
import { parentFirstSaves } from "./workflow-parent-saves.js";
import { type PostBodyStep, postBodySteps } from "./workflow-post-body.js";
import { nestedSaveScopes } from "./workflow-saves.js";
import { type StepTransaction, stepTransaction, workflowSteps } from "./workflow-steps.js";
import { bodyIsolation, workflowRunsInTransaction } from "./workflow-transaction.js";

/** One step from the write point on, in the order every backend runs it.
 *  `staged-writes` writes, in the order the body staged them, the rows an
 *  `end`-mode body reached before its end; every other kind is the post-body
 *  step of the same name (`PostBodyStep`). */
export type WritePointStep = { readonly kind: "staged-writes" } | PostBodyStep;

/** The one point where a workflow's command body writes. */
export interface WritePoint {
  /** `end`: one short transaction opened at the write point; `held`: the
   *  transaction a `transactional` workflow holds from its first read. */
  readonly transaction: "end" | "held";
  /** The level a `held` transaction pins, or `undefined` for the connection
   *  default.  An `end` transaction always runs at the connection default. */
  readonly level?: IsolationLevel;
  /** True when the body reaches a write before its end, which an `end` body
   *  stages for the write point. */
  readonly stages: boolean;
  /** The steps from the write point on, in order.  An `end` body that writes
   *  nothing has no transaction, so no `commit`. */
  readonly steps: readonly WritePointStep[];
}

/** True when the body reaches a write before its end: a save the spine places
 *  ahead of a loop or branch (`parentFirstSaves`), a loop iteration's or a
 *  branch's end save, or a delete. */
export function bodyWritesBeforeEnd(wf: WorkflowIR): boolean {
  if (parentFirstSaves(wf.statements, wf.savesAtExit).before.size > 0) return true;
  let found = false;
  for (const st of wf.statements) {
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "repo-delete") found = true;
      if (nestedSaveScopes(n).some((scope) => scope.saves.length > 0)) found = true;
    });
  }
  return found;
}

/** The kinds of step that write inside the write point's transaction. */
const WRITES = new Set<WritePointStep["kind"]>([
  "staged-writes",
  "exit-saves",
  "audit-flush",
  "state-row-save",
  "provenance-flush",
  "durable-capture",
]);

/** The write point of the workflow's command body.  `ctx` is its owning
 *  context; `sys` resolves a `held` transaction's level from the context's
 *  state dataSource (without it only the workflow's own level is known).
 *  `durable` is the deployable's durable event set (`ChannelPlan.hostedDurable`);
 *  absent, the context's own durable channels decide the capture. */
export function workflowWritePoint(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  sys?: SystemIR,
  durable?: ReadonlySet<string>,
): WritePoint {
  if (workflowRunsInTransaction(wf, ctx)) {
    const level = bodyIsolation({ kind: "workflow", wf }, ctx, sys).level;
    return {
      transaction: "held",
      ...(level === undefined ? {} : { level }),
      stages: false,
      steps: postBodySteps(wf, ctx, true, durable),
    };
  }
  const stages = bodyWritesBeforeEnd(wf);
  const after = postBodySteps(wf, ctx, true, durable);
  const writes = stages || after.some((st) => WRITES.has(st.kind));
  const steps: WritePointStep[] = [
    ...(stages ? [{ kind: "staged-writes" as const }] : []),
    ...after.filter(
      (st) => writes || (st.kind !== "commit" && st.kind !== "aggregate-events-flush"),
    ),
  ];
  return { transaction: "end", stages, steps };
}

/** One scope of a workflow body that commits: the body itself, or a child
 *  step (a `step` block, or a lone `send`) and the transaction it commits in. */
export type WriteScope =
  | { readonly kind: "body"; readonly writePoint: WritePoint }
  | {
      readonly kind: "step";
      readonly name: string;
      /** A `step` block, or a lone `send`. */
      readonly form: "block" | "send";
      readonly transaction: StepTransaction;
    };

/** The scopes of the workflow's command body that commit, the body first and
 *  then its steps in source order.  A step that joins the body's transaction
 *  commits at the body's write point; a step that commits on its own is
 *  written before it, and stays written when the body later fails. */
export function workflowWriteScopes(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  sys?: SystemIR,
): WriteScope[] {
  const writePoint = workflowWritePoint(wf, ctx, sys);
  const body = bodyIsolation({ kind: "workflow", wf }, ctx, sys);
  const steps = workflowSteps(
    wf.statements,
    body.holdsTransaction,
    commandCreateCorrelationParam(wf) !== undefined,
  );
  return [
    { kind: "body", writePoint },
    ...steps.map(
      (s): WriteScope => ({
        kind: "step",
        name: s.name,
        form: s.kind,
        transaction: stepTransaction(s, body),
      }),
    ),
  ];
}
