// Where a workflow's command body writes: its ONE write point.
//
// A workflow body writes once.  Its state row, every aggregate change it makes
// and the outbox rows of its durable `emit`s commit together, in one
// transaction, at the write point; nothing is written before it, so a failure
// anywhere before the commit keeps nothing of the body's own.  A command the
// body sends into its own database joins that transaction.
//
// Three modes reach that one write.  The keyword `transactional` picks the
// last one; without it the body picks:
//
//   - `end` (a body that sends no command into its database): the body holds no
//     transaction.  It reads, decides and changes aggregates in memory; every
//     write it reaches before its end — a created parent saved ahead of the
//     loop that writes its children, the end of a loop iteration or branch
//     that changed a row, a delete — is STAGED in the order the body reaches
//     it.  The write point opens one short transaction, writes the staged
//     rows in that order (so a parent still precedes its children), then the
//     end saves, the audit rows, the state row, the lineage and the outbox
//     rows, and commits.
//   - `from-send` (a body that sends such a command): the sent handler writes
//     where the body reaches the send, so the transaction opens there, at the
//     first top-level statement that holds one, and the rest of the body runs
//     in it.  The reads before it hold nothing.
//   - `held` (a `transactional` workflow, and a workflow that keeps a state
//     row): the transaction is held from the body's first read, at a
//     `transactional` workflow's isolation level; the body's writes
//     run in it where they are reached, and the write point is its commit.  A
//     body that both sends a command and changes aggregates itself is held too,
//     at the connection default: the handler must see the rows the body changed
//     before the send.  A body with a state row computes from the row it loads
//     and writes it whole, so two requests for one instance must take turns:
//     the load waits for the instance and the transaction keeps it.
//
// Either way the operations' events are buffered while the transaction is
// open and dispatched once it has committed, and the workflow's non-durable
// `emit`s go last.

import type { BoundedContextIR, IsolationLevel, SystemIR, WorkflowIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { parentFirstSaves } from "./workflow-parent-saves.js";
import { type PostBodyStep, postBodySteps } from "./workflow-post-body.js";
import { nestedSaveScopes } from "./workflow-saves.js";
import { type SendIR, sendsIn } from "./workflow-sends.js";
import { bodyIsolation, createHoldsTransaction, sendsQuery } from "./workflow-transaction.js";

/** One step from the write point on, in the order every backend runs it.
 *  `staged-writes` writes, in the order the body staged them, the rows an
 *  `end`-mode body reached before its end; every other kind is the post-body
 *  step of the same name (`PostBodyStep`). */
export type WritePointStep = { readonly kind: "staged-writes" } | PostBodyStep;

/** The one point where a workflow's command body writes. */
export interface WritePoint {
  /** `end`: one short transaction opened at the write point; `from-send`: one
   *  opened at the statement `opensAt`; `held`: one held from the body's first
   *  read. */
  readonly transaction: "end" | "from-send" | "held";
  /** `from-send` only: the index of the top-level statement the transaction
   *  opens before. */
  readonly opensAt?: number;
  /** The level a `transactional` workflow pins, or `undefined` for the
   *  connection default, at which every other body runs. */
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
 *  absent, the context's own durable channels decide the capture.  `joins`
 *  says whether a send lands in the body's own database; absent, every one
 *  does. */
export function workflowWritePoint(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  sys?: SystemIR,
  durable?: ReadonlySet<string>,
  joins: (send: SendIR) => boolean = () => true,
): WritePoint {
  const opensAt = wf.statements.findIndex((st) =>
    sendsIn([st]).some((send) => !sendsQuery(send, ctx) && joins(send)),
  );
  const changesRows = wf.savesAtExit.length > 0 || bodyWritesBeforeEnd(wf);
  const held = createHoldsTransaction(wf);
  if (!held && opensAt >= 0 && !changesRows) {
    return {
      transaction: "from-send",
      opensAt,
      stages: false,
      steps: postBodySteps(wf, ctx, true, durable, true),
    };
  }
  if (held || opensAt >= 0) {
    const level = bodyIsolation({ kind: "workflow", wf }, ctx, sys).level;
    return {
      transaction: "held",
      ...(level === undefined ? {} : { level }),
      stages: false,
      steps: postBodySteps(wf, ctx, true, durable, true),
    };
  }
  const stages = bodyWritesBeforeEnd(wf);
  const after = postBodySteps(wf, ctx, true, durable, true);
  const writes = stages || after.some((st) => WRITES.has(st.kind));
  const steps: WritePointStep[] = [
    ...(stages ? [{ kind: "staged-writes" as const }] : []),
    ...after.filter(
      (st) => writes || (st.kind !== "commit" && st.kind !== "aggregate-events-flush"),
    ),
  ];
  return { transaction: "end", stages, steps };
}
