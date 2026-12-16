// The steps of a workflow body, and where each send is delivered
// (D-WORKFLOW-STEPS).
//
// A workflow body changes aggregates by SENDING commands to their handlers.
// Every send belongs to one step:
//
//   * a `step <name> { send … }` block is one step: its sends commit together,
//     in one transaction, at its closing brace;
//   * a send outside any block is a step of its own, named after its record:
//     it commits alone;
//   * in a body that holds a transaction — a `transactional` workflow's
//     command `create`, or a reaction (`bodyIsolation`) — every step JOINS
//     the body's one transaction instead, which commits at the body's end.
//
// Every transaction a step uses therefore runs at the level `bodyIsolation`
// gives its body (`stepTransaction`): a step that joins runs at the body's
// level, and a step that commits on its own exists only in a body that holds
// no transaction, which pins no level.
//
// A step that commits (it does not join) and that anything able to fail
// follows carries `undo { … }` or `final`; a step that joins rolls back with
// the body and needs neither.
//
// A send is delivered NOW (the handler runs in this request, on the
// deployable's connection) when the deployable hosts the record's context and
// that context keeps its state on the sending context's storage.  Anything
// else goes through the command OUTBOX: another deployable, or another storage
// of the same deployable.  The outbox is not built yet, so such a send is
// refused (`loom.workflow-send-outbox-unsupported`); inside a scope declared
// as one transaction (a step block, a `transactional` workflow) a send that
// cannot join is a compile error naming both storages
// (`loom.workflow-step-cross-storage`).
//
// A sent command's `requires` gate is checked against the workflow's caller
// for a body a command starts, and against the system principal for a
// reaction (an `on` reactor or an event-started `create`), which no caller
// started.
//
// Backends read these facts; none decides a step's mode or a send's delivery
// itself.

import type {
  BoundedContextIR,
  DeployableIR,
  IsolationLevel,
  StepCompensationIR,
  SystemIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { contextDatabase } from "../util/databases.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { sharesStorage, stateBinding } from "./gathered-read.js";
import { nestedSaveScopes } from "./workflow-saves.js";
import type { BodyIsolation } from "./workflow-transaction.js";

/** The member a failed named step adds to the failure's problem body
 *  (`"step": "<name>"`): the one spelling every backend writes. */
export const STEP_PROBLEM_MEMBER = "step";

export type SendIR = Extract<WorkflowStmtIR, { kind: "send" }>;
export type StepBlockIR = Extract<WorkflowStmtIR, { kind: "step" }>;

/** How a step's writes commit: on their own at the step's end, or by joining
 *  the transaction the whole body holds. */
export type StepMode = "own-commit" | "joins";

/** One step of a workflow body. */
export interface WorkflowStep {
  /** The block's name, or the record's name for a lone send. */
  readonly name: string;
  /** A lone `send` line, or a `step` block. */
  readonly kind: "send" | "block";
  readonly sends: readonly SendIR[];
  readonly mode: StepMode;
  /** The block's compensation; a lone send has none. */
  readonly compensation: StepCompensationIR["kind"];
  /** True for a block that commits on its own, carries neither `undo` nor
   *  `final`, and is followed by something able to fail. */
  readonly owesCompensation: boolean;
  /** The source statement. */
  readonly stmt: SendIR | StepBlockIR;
}

/** The transaction a step's sends run in, and the level it pins.
 *
 *  - `body`: the step joins the transaction its body holds, at the body's
 *    level (`undefined` is the connection default);
 *  - `enclosing-step`: the step sits inside a step block of a body that holds
 *    no transaction, and joins that block's own transaction, which pins no
 *    level;
 *  - `own`: the step commits on its own, at the connection default. */
export type StepTransaction =
  | { readonly kind: "body"; readonly level?: IsolationLevel }
  | { readonly kind: "enclosing-step" }
  | { readonly kind: "own" };

/** Which transaction `step` uses, given the transaction its body holds.  The
 *  step must come from `workflowSteps(statements, body.holdsTransaction, …)`
 *  over that same body: the body's transaction decides every step's mode. */
export function stepTransaction(step: WorkflowStep, body: BodyIsolation): StepTransaction {
  if (step.mode === "own-commit") return { kind: "own" };
  if (!body.holdsTransaction) return { kind: "enclosing-step" };
  return body.level === undefined ? { kind: "body" } : { kind: "body", level: body.level };
}

/** The sends a statement holds, at any depth, in source order. */
export function sendsIn(stmts: readonly WorkflowStmtIR[]): SendIR[] {
  const out: SendIR[] = [];
  for (const st of stmts)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send") out.push(n);
    });
  return out;
}

/** The steps of one body, in source order, at any depth: a step inside an
 *  `if`, a loop or a match arm is a step of the body too.  `holdsTransaction`
 *  is the body's own transaction (`bodyIsolation(…).holdsTransaction` for a
 *  workflow's command `create`): when it holds one, every step joins it.  A
 *  step inside another step joins that step's transaction, and a send inside a
 *  step is part of it, not a step of its own.  Sends in an `undo` body are the
 *  step's compensation, not steps. */
export function workflowSteps(
  statements: readonly WorkflowStmtIR[],
  holdsTransaction: boolean,
  stateful = false,
): WorkflowStep[] {
  const out: WorkflowStep[] = [];
  const visit = (stmts: readonly WorkflowStmtIR[], inStep: boolean, followed: boolean): void => {
    stmts.forEach((st, i) => {
      // Anything after this statement in its block, in an enclosing block, or
      // a later loop iteration can still fail once it has committed.
      const followedHere = followed || i < stmts.length - 1;
      const mode: StepMode = holdsTransaction || inStep ? "joins" : "own-commit";
      if (st.kind === "step") {
        out.push({
          name: st.name,
          kind: "block",
          sends: sendsIn(st.body),
          mode,
          compensation: st.compensation.kind,
          owesCompensation:
            mode === "own-commit" && st.compensation.kind === "none" && (followedHere || stateful),
          stmt: st,
        });
        visit(st.body, true, followedHere);
      } else if (st.kind === "send") {
        if (!inStep)
          out.push({
            name: st.record,
            kind: "send",
            sends: [st],
            mode,
            compensation: "none",
            owesCompensation: false,
            stmt: st,
          });
      } else {
        for (const scope of nestedSaveScopes(st))
          visit(scope.body, inStep, followedHere || scope.kind === "iteration");
      }
    });
  };
  visit(statements, false, false);
  return out;
}

/** The step blocks that must carry `undo { … }` or `final` (ruling 124): a
 *  block that commits on its own and that something able to fail follows — a
 *  later statement at any level, a later loop iteration, or the end write of
 *  a workflow that keeps state (`stateful`). */
export function stepsNeedingCompensation(
  statements: readonly WorkflowStmtIR[],
  holdsTransaction: boolean,
  stateful: boolean,
): StepBlockIR[] {
  return workflowSteps(statements, holdsTransaction, stateful)
    .filter((s) => s.owesCompensation)
    .map((s) => s.stmt as StepBlockIR);
}

/** Why a step or a body reaches a storage. */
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
  const own = stateBinding(deployable, sys, sender.name);
  const theirs = stateBinding(deployable, sys, send.context);
  if (own && theirs && sharesStorage(deployable, sys, sender.name, send.context) === false)
    return {
      kind: "own-database",
      database: contextDatabase(sys, deployable, send.context)?.name ?? theirs.storageName,
      storage: theirs.storageName,
      senderStorage: own.storageName,
    };
  return theirs ? { kind: "now", storage: theirs.storageName } : { kind: "now" };
}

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
export function stepStores(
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
