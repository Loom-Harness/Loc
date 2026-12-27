// Whether a workflow's command body runs in one transaction, and the isolation
// level that transaction pins.
//
// Every block of a workflow is one transaction, with no keyword: what a command
// `create` writes, what it sends into its own database and its outbox rows
// commit together or not at all.  `transactional` says only WHEN that
// transaction opens (from the body's first read) and at which level; a live
// backend opens any other block's late (`workflowWritePoint`).
//
// A frozen backend has no late-opening transaction: there a body that must roll
// back as a whole (`workflowRollsBackAsOne`: it answers an expected failure,
// re-checks a held row's write scope or sends a command) runs in one from its
// start, as a `transactional` one does, and every other body still commits each
// save on its own, a listed known difference.
//
// The isolation level is the workflow's own `transactional: <level>`, else
// its context's state dataSource `isolationLevel:`.  It is the level of EVERY
// transaction a `transactional` workflow opens: its command `create`s and its
// reactions alike.  A workflow without `transactional` pins no level anywhere;
// its transactions run at the connection default.
//
// A command handler's level is its own `isolationLevel: <level>`, else its context's
// state dataSource `isolationLevel:`.  It applies when the handler commits
// alone: inside a workflow's transaction the handler runs at the level that
// transaction already has, and naming another is refused
// (`loom.workflow-send-isolation`).
//
// A reaction — an `on` reactor or an event-triggered `create` — always runs in
// one transaction, however the event arrived: a failed reaction leaves none of
// its effects (workflow.md § "Reactor failures"), so the saves a loop made
// before a later row failed roll back with it.  A durably delivered event is
// claimed in the consumer inbox inside that same transaction.  Events the
// reaction's saves raise are dispatched once it has committed.
//
// A command handler always runs in one transaction (D-HANDLER-TX): a failure
// part-way through its body — a loop that saved a row, then refused a later
// one — leaves none of its writes, on every backend.  An expected-failure
// `error` answer rolls it back too.  A resource call inside the handler runs
// inside that transaction, in statement order; its outside effect does not
// roll back with it.  A query handler writes nothing and needs none.
//
// A workflow-level `emit` of a DURABLE event type (one a `retention: log |
// work` channel carries) is owed exactly when the workflow's writes commit.
// When the body runs in a transaction, its outbox row is therefore written by
// that transaction, before the commit, and only the rest of the workflow's
// events are dispatched after it.  Written after the commit instead, a crash
// in between loses an event whose writes already committed.

import type {
  BoundedContextIR,
  CommandHandlerIR,
  CreateIR,
  IsolationLevel,
  QueryHandlerIR,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { durableEventTypes } from "../util/channels.js";
import { resolveWorkflowIsolation, stateIsolationLevel } from "../util/resolve-datasource.js";
import { workflowEmits } from "../util/walk.js";
import { commandCreateEntryResult } from "../util/workflow-command-route.js";
import { commandCreateKeyParam } from "../util/workflow-own-state.js";
import { bodyWriteScopeGuards, writeScopeContext } from "../util/write-scope-guards.js";
import { sentRecord } from "./command-bus.js";
import { workflowClaims } from "./consumer-inbox.js";
import { type SendIR, sendsIn } from "./workflow-sends.js";

/** True when a command `create` holds its transaction from its first read, on a
 *  live backend: the workflow says `transactional`, or it keeps its instance,
 *  which a request loads and computes from before it writes the row back whole
 *  or appends to the stream. */
export function createHoldsTransaction(wf: WorkflowIR): boolean {
  return wf.transactional || commandCreateKeyParam(wf) !== undefined;
}

/** True when the workflow's command body holds one transaction from its start:
 *  the boundary a frozen backend renders.  A live backend reads
 *  `workflowWritePoint` instead. */
export function workflowRunsInTransaction(
  wf: WorkflowIR,
  ctx: BoundedContextIR | undefined,
): boolean {
  return wf.transactional || workflowRollsBackAsOne(wf, ctx);
}

/** True when a failure of the workflow's command `create` must undo writes it
 *  already made: it answers an expected failure (`T or E`), sends a command, or
 *  re-checks a held row's write scope.  Without `ctx` (no owning context known)
 *  a write-scope re-check cannot be seen. */
export function workflowRollsBackAsOne(wf: WorkflowIR, ctx: BoundedContextIR | undefined): boolean {
  if (commandCreateEntryResult(wf) !== undefined) return true;
  if (sendsIn(wf.statements).some((send) => !sendsQuery(send, ctx))) return true;
  return (
    ctx !== undefined &&
    bodyWriteScopeGuards(wf.statements, writeScopeContext(wf.statements, ctx)).length > 0
  );
}

/** True when `send` is known to send a `query`, which commits nothing.  A
 *  record of a context not in hand counts as a command. */
export function sendsQuery(send: SendIR, ctx: BoundedContextIR | undefined): boolean {
  return ctx?.name === send.context && sentRecord(ctx, send.record)?.kind === "query";
}

/** A body that may hold a database transaction: a workflow's command
 *  `create`, a reaction (an `on` reactor or an event-triggered `create`), or a
 *  routed command / query handler. */
export type TransactionScope =
  | { readonly kind: "workflow"; readonly wf: WorkflowIR }
  | { readonly kind: "reaction"; readonly wf: WorkflowIR }
  | { readonly kind: "command-handler"; readonly handler: CommandHandlerIR }
  | { readonly kind: "query-handler"; readonly handler: QueryHandlerIR };

/** Whether a body holds a transaction, and the isolation level it pins. */
export interface BodyIsolation {
  /** True when the body runs inside one database transaction. */
  readonly holdsTransaction: boolean;
  /** The level the transaction pins, or `undefined` for the connection
   *  default.  Only a body that holds a transaction has one. */
  readonly level?: IsolationLevel;
}

/** The transaction a body holds and its isolation level — the one answer every
 *  backend renders, so no backend decides a body's boundary or level itself.
 *
 *  - a workflow's command `create` holds one from its start when
 *    `workflowRunsInTransaction` says so; only a `transactional` workflow pins
 *    a level: its own `transactional: <level>`, else its owning context's state
 *    dataSource `isolationLevel:`;
 *  - a reaction always holds one; it runs at the workflow's level when the
 *    workflow is `transactional` (the same level as its command `create`),
 *    else at the connection default;
 *  - a command handler always holds one (D-HANDLER-TX), at its own
 *    `isolationLevel: <level>`, else its context's state dataSource
 *    `isolationLevel:`; a query handler writes nothing and holds none.
 *
 *  `ctx` is the body's OWNING context (a merged multi-context deployable's
 *  context is not); without `ctx` and `sys` only a workflow's own level is
 *  known. */
export function bodyIsolation(
  scope: TransactionScope,
  ctx?: BoundedContextIR,
  sys?: Pick<SystemIR, "dataSources">,
): BodyIsolation {
  switch (scope.kind) {
    case "workflow": {
      const wf = scope.wf;
      if (!workflowRunsInTransaction(wf, ctx)) return { holdsTransaction: false };
      return heldAt(wf.transactional ? workflowLevel(wf, ctx, sys) : undefined);
    }
    case "reaction": {
      const wf = scope.wf;
      return heldAt(wf.transactional ? workflowLevel(wf, ctx, sys) : undefined);
    }
    case "command-handler":
      return heldAt(
        scope.handler.isolation ?? (sys && ctx ? stateIsolationLevel(ctx, sys) : undefined),
      );
    case "query-handler":
      return { holdsTransaction: false };
    default: {
      const never: never = scope;
      return never;
    }
  }
}

/** Whether a handler names its level itself (`isolationLevel: …`).  One it only has from its
 *  data source is a default: sent from an open transaction, the handler runs at that
 *  one's level. */
export const namesIsolation = (h: CommandHandlerIR | QueryHandlerIR): boolean =>
  "isolation" in h && h.isolation !== undefined;

/** The level a `transactional` workflow pins on every transaction it opens. */
function workflowLevel(
  wf: WorkflowIR,
  ctx: BoundedContextIR | undefined,
  sys: Pick<SystemIR, "dataSources"> | undefined,
): IsolationLevel | undefined {
  return sys && ctx ? resolveWorkflowIsolation(wf, ctx, sys) : wf.isolation;
}

function heldAt(level: IsolationLevel | undefined): BodyIsolation {
  return level === undefined ? { holdsTransaction: true } : { holdsTransaction: true, level };
}

/** True when the workflow's command body runs in a transaction AND emits a
 *  durable event type, so the transaction must capture those events' outbox
 *  rows before it commits. */
export function workflowCapturesDurableEmits(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  durable: ReadonlySet<string> = durableEventTypes(ctx),
): boolean {
  return workflowRunsInTransaction(wf, ctx) && workflowEmitsDurable(wf, ctx, durable);
}

/** True when the workflow's command body emits a durable event type, whose
 *  outbox row is owed with the body's writes.  `durable` is the deployable's
 *  durable set (`ChannelPlan.hostedDurable`); absent, the event types the
 *  context's own `retention: log | work` channels carry. */
export function workflowEmitsDurable(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  durable: ReadonlySet<string> = durableEventTypes(ctx),
): boolean {
  return workflowEmits(wf.statements).some((st) => durable.has(st.eventName));
}

/** How a reaction (`on` reactor or event-triggered `create`) of `wf` runs:
 *  always in one transaction, claiming a durably delivered event in the
 *  consumer inbox inside it when the deployable delivers durably
 *  (`receivesDurable`). */
export interface ReactionBoundary {
  readonly transaction: true;
  readonly claimsInbox: boolean;
}

export function reactionBoundary(wf: WorkflowIR, receivesDurable: boolean): ReactionBoundary {
  return { transaction: true, claimsInbox: workflowClaims(wf, receivesDurable) };
}

/** The transaction scope of a routed handler, by its role. */
export function handlerScope(
  handler: CommandHandlerIR | QueryHandlerIR,
  role: "command" | "query",
): TransactionScope {
  return role === "command"
    ? { kind: "command-handler", handler: handler as CommandHandlerIR }
    : { kind: "query-handler", handler: handler as QueryHandlerIR };
}

/** One workflow body whose writes commit in a database transaction. */
export interface TransactionBody {
  /** How the author names the body: `create`, `create(<Event>)`, `on(<Event>)`. */
  readonly label: string;
  /** True for a reaction (`on` reactor, event-triggered `create`). */
  readonly reaction: boolean;
  /** True when the transaction opens only where the body writes (`WritePoint`), so
   *  what stands before that runs outside it, but still before the commit. */
  readonly opensLate?: boolean;
  /** The `create` declaring this body; unset on an `on` reactor. */
  readonly create?: CreateIR;
  readonly statements: readonly WorkflowStmtIR[];
  /** The event and its binding, for an `on` reactor. */
  readonly on?: { readonly event: string; readonly param: string };
}

/** The workflow's bodies that run inside a transaction: every reaction (an
 *  `on` reactor or an event-triggered `create`) always, and the command
 *  `create`s when they hold one (`createHoldsTransaction`): only then is an
 *  outside call in the body made while the transaction is open. */
export function workflowTransactionBodies(wf: WorkflowIR): TransactionBody[] {
  const out: TransactionBody[] = [];
  for (const c of wf.creates) {
    if (c.triggerKind === "event") {
      out.push({
        label: `create(${c.eventRef ?? "event"})`,
        reaction: true,
        create: c,
        statements: c.statements,
      });
    } else if (createHoldsTransaction(wf)) {
      out.push({
        label: c.name ? `create ${c.name}` : "create",
        reaction: false,
        create: c,
        statements: c.statements,
      });
    }
  }
  for (const s of wf.subscriptions ?? []) {
    out.push({
      label: `on(${s.event})`,
      reaction: true,
      statements: s.statements,
      on: { event: s.event, param: s.param },
    });
  }
  return out;
}
