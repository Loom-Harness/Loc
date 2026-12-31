// The sends of a workflow body, and where each is delivered.
//
// A workflow body changes aggregates by SENDING commands to their handlers.
// Every block is one transaction: in a `transactional` workflow's command
// `create`, and in a reaction (`bodyIsolation`), every send JOINS the body's
// transaction, which commits at the body's end.  A body that holds no
// transaction sends only queries, which commit nothing.
//
// A send is delivered NOW (the handler runs in this request, on the
// deployable's connection) when the deployable hosts the record's context and
// that context lives in the sending context's database.  Anything
// else goes through the command OUTBOX: another deployable, or another storage
// of the same deployable.  The outbox is not built yet, so such a send is
// refused (`loom.workflow-send-outbox-unsupported`); inside a `transactional`
// workflow a send that cannot join is a compile error naming both storages
// (`loom.workflow-step-cross-storage`).
//
// A sent command's `requires` gate is checked against the workflow's caller
// for a body a command starts, and against the system principal for a
// reaction (an `on` reactor or an event-started `create`), which no caller
// started.
//
// Backends read these facts; none decides a send's delivery itself.

import type { BoundedContextIR, DeployableIR, SystemIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { contextDatabase } from "../util/databases.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { stateBinding } from "./gathered-read.js";

export type SendIR = Extract<WorkflowStmtIR, { kind: "send" }>;

/** The sends a statement holds, at any depth, in source order. */
export function sendsIn(stmts: readonly WorkflowStmtIR[]): SendIR[] {
  const out: SendIR[] = [];
  for (const st of stmts)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send") out.push(n);
    });
  return out;
}

/** Why a body reaches a storage. */
export interface StoreReason {
  readonly kind: "own-state" | "send";
  /** The record sent, or the context whose state the body writes. */
  readonly via: string;
  /** The `resource` (dataSource) binding that puts it on that storage. */
  readonly resource: string;
}

/** Where a send is delivered from a deployable: `now`, on its own on another
 *  database of the deployable, or through the command outbox.
 *
 *  `own-database`: the target context keeps its state in another database of
 *  the same deployable.  The send runs as its own transaction there and
 *  commits by itself; it carries an effect key (`sendEffectStep`), and the
 *  handler's result is stored under that key in the target database's
 *  `sendResult` table, so a re-run of the body returns the stored result
 *  instead of running the handler again.  It cannot join a transaction of the
 *  sender (`loom.workflow-step-cross-storage`). */
export type SendDelivery =
  | { readonly kind: "now"; readonly storage?: string }
  | { readonly kind: "outbox"; readonly reason: "other-deployable" }
  | {
      readonly kind: "own-database";
      /** The database the target context's code runs on. */
      readonly database: string;
      readonly storage: string;
      readonly senderStorage: string;
    };

/** Where `send`, sent from a workflow of `sender` hosted by `deployable`, is
 *  delivered. */
export function sendDelivery(
  send: SendIR,
  sender: BoundedContextIR,
  deployable: DeployableIR,
  sys: SystemIR,
): SendDelivery {
  if (!deployable.contextNames.includes(send.context))
    return { kind: "outbox", reason: "other-deployable" };
  // By database, not by binding: a context that keeps no state binds none, and
  // its code runs on the deployable's first database.
  const own = contextDatabase(sys, deployable, sender.name);
  const theirs = contextDatabase(sys, deployable, send.context);
  if (own?.storage && theirs?.storage && own.name !== theirs.name)
    return {
      kind: "own-database",
      database: theirs.name,
      storage: theirs.storage,
      senderStorage: own.storage,
    };
  const storage = stateBinding(deployable, sys, send.context)?.storageName;
  return storage === undefined ? { kind: "now" } : { kind: "now", storage };
}

/** Whether a send from a workflow of `sender` commits in another database of
 *  `deployable` by itself, as a predicate over its sends. */
export const commitsApart =
  (sender: BoundedContextIR, deployable: DeployableIR, sys: SystemIR) =>
  (send: SendIR): boolean =>
    sendDelivery(send, sender, deployable, sys).kind === "own-database";

/** The step part of the effect key of a send to another database:
 *  `<Context>.<Record>` (`effectKeyOf`). */
export function sendEffectStep(send: Pick<SendIR, "context" | "record">): string {
  return `${send.context}.${send.record}`;
}

/** The workflow bodies of `ctx`: every `create` and every `on(…)`. */
function bodiesOf(ctx: BoundedContextIR): (readonly WorkflowStmtIR[])[] {
  return ctx.workflows.flatMap((wf) => [
    ...wf.creates.map((c) => c.statements),
    ...wf.subscriptions.map((s) => s.statements),
  ]);
}

/** True when a workflow body `deployable` hosts sends to another of its
 *  databases: every database of the deployable then keeps the `sendResult`
 *  table (the deployable chain goes in each). */
export function keepsSendResults(deployable: DeployableIR, sys: SystemIR): boolean {
  for (const sd of sys.subdomains)
    for (const ctx of sd.contexts) {
      if (!deployable.contextNames.includes(ctx.name)) continue;
      for (const body of bodiesOf(ctx))
        if (
          sendsIn(body).some((s) => sendDelivery(s, ctx, deployable, sys).kind === "own-database")
        )
          return true;
    }
  return false;
}

/** The storages one transaction scope reaches in `deployable`, each with the
 *  reasons: the sending context's own state when `ownState` (a `transactional`
 *  workflow writes its state row in the same transaction), and every send's
 *  target context's state.  More than one entry is a scope that cannot be one
 *  transaction (`loom.workflow-step-cross-storage`). */
export function sendStores(
  sends: readonly SendIR[],
  sender: BoundedContextIR,
  deployable: DeployableIR,
  sys: SystemIR,
  ownState: boolean,
): Map<string, StoreReason[]> {
  const out = new Map<string, StoreReason[]>();
  const add = (storage: string, reason: StoreReason) =>
    out.set(storage, [...(out.get(storage) ?? []), reason]);
  if (ownState) {
    const own = stateBinding(deployable, sys, sender.name);
    if (own) add(own.storageName, { kind: "own-state", via: sender.name, resource: own.name });
  }
  for (const s of sends) {
    if (!deployable.contextNames.includes(s.context)) continue;
    const ds = stateBinding(deployable, sys, s.context);
    if (ds)
      add(ds.storageName, { kind: "send", via: `${s.context}.${s.record}`, resource: ds.name });
  }
  return out;
}

/** Whose permissions a sent command's `requires` gate is checked against: the
 *  workflow's caller for a body a command starts, the system principal for a
 *  reaction. */
export function sendPrincipal(body: { readonly reaction: boolean }): "caller" | "system" {
  return body.reaction ? "system" : "caller";
}
