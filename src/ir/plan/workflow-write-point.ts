// Where a workflow's command body writes: its ONE write point.
//
// A workflow body changes no aggregate itself (`loom.workflow-changes-aggregate`):
// it sends commands, and their handlers write.  What the body itself writes is
// its state row and the outbox rows of its durable `emit`s.  They commit
// together, in one transaction, at the write point.  A command the body sends
// into its own database joins that transaction.
//
// Three modes reach that one write.  The keyword `transactional` picks the
// last one; without it the body picks:
//
//   - `end` (a body that keeps no instance and sends no command into its database):
//     the body holds no transaction while it reads and decides.  The write point
//     opens one short transaction for the outbox rows, and commits.
//   - `from-send` (a body that sends such a command): the sent handler writes
//     where the body reaches the send, so the transaction opens there, at the
//     first top-level statement that holds one, and the rest of the body runs
//     in it.  The reads before it hold nothing.
//   - `held` (a `transactional` workflow, and one whose body loads the instance it
//     keeps): the transaction is held from the body's first read, at a
//     `transactional` workflow's isolation level, and the write point is its
//     commit.  A body with a state row computes from the row it loads and writes
//     it whole, so two requests for one instance must take turns: the load waits
//     for the instance and the transaction keeps it.
//
// Either way the operations' events are buffered while the transaction is
// open and dispatched once it has committed, and the workflow's non-durable
// `emit`s go last.

import type { BoundedContextIR, IsolationLevel, SystemIR, WorkflowIR } from "../types/loom-ir.js";
import { type PostBodyStep, postBodySteps } from "./workflow-post-body.js";
import { type SendIR, sendsIn } from "./workflow-sends.js";
import {
  bodyIsolation,
  createHoldsTransaction,
  sendsQuery,
  type TransactionBody,
  workflowTransactionBodies,
} from "./workflow-transaction.js";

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
  /** The steps from the write point on, in order.  An `end` body that writes
   *  nothing has no transaction, so no `commit`. */
  readonly steps: readonly PostBodyStep[];
}

/** The one step an `end` body can write with: a body that saves a state row
 *  loads its instance first, and so holds its transaction (`held`). */
const END_WRITE: PostBodyStep["kind"] = "durable-capture";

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
  const held = createHoldsTransaction(wf);
  if (!held && opensAt >= 0) {
    return {
      transaction: "from-send",
      opensAt,
      steps: postBodySteps(wf, ctx, true, durable, true),
    };
  }
  if (held) {
    const level = bodyIsolation({ kind: "workflow", wf }, ctx, sys).level;
    return {
      transaction: "held",
      ...(level === undefined ? {} : { level }),
      steps: postBodySteps(wf, ctx, true, durable, true),
    };
  }
  const after = postBodySteps(wf, ctx, true, durable, true);
  const writes = after.some((st) => st.kind === END_WRITE);
  const steps = after.filter(
    (st) => writes || (st.kind !== "commit" && st.kind !== "aggregate-events-flush"),
  );
  return { transaction: "end", steps };
}

/** The workflow's bodies that commit something: those that run inside a transaction
 *  (`workflowTransactionBodies`), and each command `create` that opens one where it
 *  writes.  Everything such a body does stands before its one commit, so an outside
 *  effect in it stays when the commit fails.  A body that writes nothing is not one. */
export function workflowCommitBodies(wf: WorkflowIR, ctx: BoundedContextIR): TransactionBody[] {
  const inside = workflowTransactionBodies(wf);
  const late = wf.creates
    .filter((c) => c.triggerKind !== "event" && !inside.some((b) => b.create === c))
    .filter((c) => {
      const point = workflowWritePoint({ ...wf, statements: c.statements }, ctx);
      return point.steps.some((step) => step.kind === "commit");
    })
    .map((c) => ({
      label: c.name ? `create ${c.name}` : "create",
      reaction: false,
      opensLate: true,
      create: c,
      statements: c.statements,
    }));
  return [...late, ...inside];
}
