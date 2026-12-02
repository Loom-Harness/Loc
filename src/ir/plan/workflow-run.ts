// A workflow run: the recorded path of a command body that commits more than
// once (`_workflow_run`, one row per run).
//
// A workflow's command `create` without `transactional` commits each step on
// its own (`workflowSteps`, mode `own-commit`) and then writes its own rows at
// its end (`workflowWritePoint`).  Between those commits the process can die.
// Such a body keeps a RUN: one row, written in the transaction of the first
// step that commits and advanced by compare-and-set in the transaction of each
// later one, so the row says exactly which steps committed:
//
//   * each step that commits on its own is a recorded step, numbered in source
//     order; a step reached through a branch or a loop iteration is recorded
//     as it is reached (`seq` counts the commits, the step list names them);
//   * when a step that carries `undo { … }` commits, the values its undo
//     reads from before the step (`undoInputs`) are saved with it, so the undo
//     can run after the request is gone;
//   * a query send commits nothing and is not a step of the run.
//
// The request runs the body as before: a failure after a committed step runs
// the undos newest first, inside the request, and each undo's transaction
// removes its step from the run.  The run ends `done` in the body's end
// write, or `failed` once the undos ran.
//
// A run whose lease expires — its process died — is claimed by the sweep of
// any instance.  A crashed command `create` is undone (row 406): the sweep
// runs the undos of the steps the run still lists, newest first, each in its
// own transaction with the step's removal, so a second crash resumes at the
// next undo and none runs twice.  An undo that keeps failing is retried by the
// one retry policy and then parks the run as `failed-to-undo`.
//
// Every backend renders these answers; none decides which bodies keep a run,
// which values an undo saves or how a run is claimed
// (`test/system/workflow-plan-census.test.ts`, rule `run`).

import { RUNTIME_TABLES } from "../../util/runtime-tables.js";
import type {
  BoundedContextIR,
  EnrichedBoundedContextIR,
  ExprIR,
  TypeIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { walkWorkflowStmtExprsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import { commandWorkflowsOf } from "../util/workflow-command-route.js";
import { nestedSaveScopes } from "./workflow-saves.js";
import { type SendIR, type StepBlockIR, workflowSteps } from "./workflow-steps.js";
import { workflowRunsInTransaction } from "./workflow-transaction.js";

// ---------------------------------------------------------------------------
// Which bodies keep a run, and its recorded steps
// ---------------------------------------------------------------------------

/** A value an undo reads from before its step: a parameter, a `let` (a send's
 *  result included), a match binding, or a state field. */
export interface UndoInput {
  readonly name: string;
  readonly source: "param" | "let" | "state";
  readonly type: TypeIR;
}

/** One step a run records: a `step` block or a lone command send that commits
 *  on its own. */
export interface RunStep {
  /** The block's name, or the record's name for a lone send. */
  readonly name: string;
  readonly form: "block" | "send";
  readonly compensation: "undo" | "final" | "none";
  /** What the step's undo reads from before the step, saved with the step
   *  when it commits.  Empty for a step without `undo`. */
  readonly undoInputs: readonly UndoInput[];
  readonly stmt: SendIR | StepBlockIR;
}

/** The run of a workflow's command body. */
export interface WorkflowRun {
  /** The recorded steps, in source order. */
  readonly steps: readonly RunStep[];
  /** What the sweep does with a run whose process died: a command `create`
   *  is undone (row 406). */
  readonly onCrash: "undo";
}

/** The run of the workflow's command `create`, or `undefined` when its body
 *  commits at most once: a `transactional` body, or one with no step that
 *  commits on its own.  `contexts` resolves a sent record's context, so a query
 *  send (it commits nothing) is not a step of the run. */
export function workflowRun(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): WorkflowRun | undefined {
  if (workflowRunsInTransaction(wf, ctx)) return undefined;
  const steps = workflowSteps(wf.statements, false, wf.stateFields.length > 0)
    .filter((s) => s.mode === "own-commit")
    .filter((s) => s.kind === "block" || !isQuerySend(s.stmt as SendIR, contexts));
  if (steps.length === 0) return undefined;
  return {
    steps: steps.map((s) => ({
      name: s.name,
      form: s.kind,
      compensation: s.compensation,
      undoInputs:
        s.kind === "block" && (s.stmt as StepBlockIR).compensation.kind === "undo"
          ? undoInputs(s.stmt as StepBlockIR, wf)
          : [],
      stmt: s.stmt,
    })),
    onCrash: "undo",
  };
}

/** True when `send` sends a `query`: it reads, commits nothing, and is no step
 *  of a run. */
export function isQuerySend(send: SendIR, contexts: readonly BoundedContextIR[]): boolean {
  const target = contexts.find((c) => c.name === send.context);
  return target?.payloads.some((p) => p.name === send.record && p.kind === "query") ?? false;
}

/** The values the undo of `step` reads from before the step, in first-read
 *  order: every parameter, `let`, match binding and state field its body
 *  reads that the undo body does not bind itself. */
export function undoInputs(step: StepBlockIR, wf: WorkflowIR): UndoInput[] {
  if (step.compensation.kind !== "undo") return [];
  const body = step.compensation.body;
  const bound = new Set<string>();
  for (const st of body)
    walkWorkflowStmtsDeep(st, (n) => {
      for (const name of boundNames(n)) bound.add(name);
    });
  const out = new Map<string, UndoInput>();
  const add = (e: ExprIR): void => {
    if (e.kind === "this") {
      throw new Error(
        `workflow ${wf.name}: the undo of step '${step.name}' reads the whole state; name its fields`,
      );
    }
    if (e.kind !== "ref" || bound.has(e.name) || out.has(e.name)) return;
    const source = REF_SOURCES.get(e.refKind);
    if (source === undefined) return;
    const type = source === "state" ? wf.stateFields.find((f) => f.name === e.name)?.type : e.type;
    if (type === undefined)
      throw new Error(
        `workflow ${wf.name}: undo input '${e.name}' of step '${step.name}' has no type`,
      );
    out.set(e.name, { name: e.name, source, type });
  };
  for (const st of body) walkWorkflowStmtExprsDeep(st, add);
  return [...out.values()];
}

/** The ref kinds an undo saves, by where the value comes from. */
const REF_SOURCES: ReadonlyMap<string, UndoInput["source"]> = new Map([
  ["param", "param"],
  ["let", "let"],
  ["match-binding", "let"],
  ["this-prop", "state"],
]);

/** The names a statement binds for the statements after it. */
function boundNames(n: WorkflowStmtIR): string[] {
  const named = n as { name?: unknown; result?: { name?: unknown } };
  const out: string[] = [];
  if (BINDERS.has(n.kind) && typeof named.name === "string") out.push(named.name);
  if (typeof named.result?.name === "string") out.push(named.result.name);
  return out;
}

/** The statement kinds whose `name` is a binding. */
const BINDERS: ReadonlySet<WorkflowStmtIR["kind"]> = new Set([
  "factory-let",
  "repo-let",
  "expr-let",
]);

// ---------------------------------------------------------------------------
// The run row
// ---------------------------------------------------------------------------

/** A run's status: `running` while the request or a sweep drives it,
 *  `undoing` once a sweep runs its undos, then `done`, `failed` (every undo
 *  ran) or `failed-to-undo` (an undo spent its attempts; older undos wait). */
export const RUN_STATUS = {
  running: "running",
  undoing: "undoing",
  done: "done",
  failed: "failed",
  failedToUndo: "failed-to-undo",
} as const;

/** One column of `_workflow_run`. */
export interface RunColumn {
  readonly name: string;
  readonly type: "uuid" | "text" | "json" | "int" | "datetime";
  /** True for a nullable column; a non-null one carries `default` unless every
   *  writer sets it. */
  readonly nullable: boolean;
  readonly default?: string;
}

/** The columns of `_workflow_run`, one row per run (row 368: not the
 *  workflow's state row). */
export const RUN_COLUMNS: readonly RunColumn[] = [
  { name: "id", type: "uuid", nullable: false },
  { name: "workflow", type: "text", nullable: false },
  /** `create`, or `on:<Event>`. */
  { name: "handler", type: "text", nullable: false },
  /** The tenant the run works for; null for a tenant-less run. */
  { name: "tenant", type: "text", nullable: true },
  /** Who started the run: the event origin it resumes as. */
  { name: "origin", type: "json", nullable: true },
  { name: "status", type: "text", nullable: false },
  /** `forward`, or `backward` once the run undoes. */
  { name: "direction", type: "text", nullable: false },
  /** The number of recorded steps that committed: the compare-and-set guard. */
  { name: "seq", type: "int", nullable: false, default: "0" },
  /** The committed steps still owed an undo or kept, oldest first:
   *  `[{ step, undo?: <saved inputs> }]`. */
  { name: "steps", type: "json", nullable: false },
  /** The failure that turned the run backward: `{ step, problem }`. */
  { name: "failure", type: "json", nullable: true },
  { name: "attempts", type: "int", nullable: false, default: "0" },
  { name: "lease_owner", type: "text", nullable: true },
  { name: "lease_until", type: "datetime", nullable: true },
  { name: "started_at", type: "datetime", nullable: false, default: "now()" },
  { name: "updated_at", type: "datetime", nullable: false, default: "now()" },
];

/** The partial index the sweep reads: only runs still in flight. */
export const RUN_LEASE_INDEX = {
  name: `${RUNTIME_TABLES.workflowRun}_lease_idx`,
  columns: ["lease_until"],
  predicate: `status in ('${RUN_STATUS.running}', '${RUN_STATUS.undoing}')`,
} as const;

/** The sweep's claim: the oldest in-flight run whose lease expired, taken by
 *  `owner` for `leaseMs` milliseconds (each a parameter spelling of the
 *  rendering backend), its attempt counted and its direction set backward.
 *  Returns the claimed row, or none. */
export function runClaimSql(owner: string, leaseMs: string): string {
  const t = RUNTIME_TABLES.workflowRun;
  return [
    `update ${t} set lease_owner = ${owner}, lease_until = now() + (${leaseMs} * interval '1 millisecond'),`,
    `attempts = attempts + 1, status = '${RUN_STATUS.undoing}', direction = 'backward', updated_at = now()`,
    `where id = (select id from ${t} where ${RUN_LEASE_INDEX.predicate} and lease_until < now()`,
    `order by lease_until limit 1 for update skip locked) returning *`,
  ].join(" ");
}
/** True when some workflow of `ctx` keeps a run: its deployable's database
 *  then holds `_workflow_run`. */
export function contextKeepsRuns(
  ctx: EnrichedBoundedContextIR,
  contexts: readonly BoundedContextIR[],
): boolean {
  return commandWorkflowsOf(ctx).some((wf) => workflowRun(wf, ctx, contexts) !== undefined);
}

/** The statements that change state or an aggregate BETWEEN the recorded
 *  steps of a body that keeps a run (row 668): after the first step that
 *  commits on its own, outside any step block.  A change before the first step
 *  is the body's own and is written at its end; a change inside a step is part
 *  of it.  In a loop that records a step, every change in the loop body follows
 *  the previous iteration's step.  Empty for a body that keeps no run. */
export function changesBetweenSteps(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): WorkflowStmtIR[] {
  const run = workflowRun(wf, ctx, contexts);
  if (run === undefined) return [];
  const recorded = new Set<WorkflowStmtIR>(run.steps.map((s) => s.stmt));
  const holdsStep = (stmts: readonly WorkflowStmtIR[]): boolean =>
    stmts.some((st) => {
      let found = false;
      walkWorkflowStmtsDeep(st, (n) => {
        if (recorded.has(n)) found = true;
      });
      return found;
    });
  const out: WorkflowStmtIR[] = [];
  let seen = false;
  const visit = (stmts: readonly WorkflowStmtIR[]): void => {
    for (const st of stmts) {
      if (recorded.has(st)) {
        seen = true;
        continue;
      }
      if (st.kind === "step") continue;
      if (seen && CHANGES.has(st.kind)) out.push(st);
      // Each branch starts where the statement does; afterwards a step was
      // seen when any branch saw one.  A loop body that records a step runs
      // after the previous iteration's step.
      const before = seen;
      let after = seen;
      for (const scope of nestedSaveScopes(st)) {
        seen = before || (scope.kind === "iteration" && holdsStep(scope.body));
        visit(scope.body);
        after = after || seen;
      }
      seen = after;
    }
  };
  visit(wf.statements);
  return out;
}

/** The statements that change state or an aggregate: a state assignment, an
 *  operation call on a loaded row, `Agg.create`, a delete. */
const CHANGES: ReadonlySet<WorkflowStmtIR["kind"]> = new Set([
  "assign",
  "op-call",
  "factory-let",
  "repo-delete",
]);
