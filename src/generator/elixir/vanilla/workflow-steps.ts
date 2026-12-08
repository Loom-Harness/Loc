// ---------------------------------------------------------------------------
// Workflow `send` and `step` -> plain Phoenix + Ecto.
//
// Every decision comes from the plan (`workflowSteps`: a step's mode and
// compensation; `sendPrincipal`: whose `currentUser` the dispatch is given):
//
//   own-commit  the unit runs in a transaction no transaction of this body
//               holds: `<App>.WorkflowSteps.transaction/1` opens
//               `PostCommit.transaction` around `Repo.transaction`.  A lone
//               send is one such transaction around its handler; a `step`
//               block is ONE, and every sent handler inside joins it, so the
//               block's events go out once it has committed and a failure
//               rolls the whole block back.
//   joins       the send / block runs inside the transaction the enclosing
//               scope holds: nothing commits here.
//
// A sent handler runs through its `run_in_tx/2` body, never its own
// `Repo.transaction`, because a rollback inside a nested Ecto transaction
// aborts the OUTER one.  `WorkflowSteps.join/1` holds a savepoint around it, so
// a handler that answers an expected failure undoes its own work and the
// caller's transaction survives; the effects it queued with `PostCommit` are
// dropped with it.
//
// `undo { … }` is pushed on the body's undo stack once its own-commit step has
// committed; `WorkflowSteps.undoable/2` runs the stack newest first when the
// body answers a failure.  Each undo runs in a transaction of its own and one
// that fails is logged `step_failed` while the rest still run.
// ---------------------------------------------------------------------------

import { sendsIn, type WorkflowStep, workflowSteps } from "../../../ir/plan/workflow-steps.js";
import type { ExprIR, FieldIR, WorkflowIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../../ir/util/walk.js";
import { renderPhoenixLogCall } from "../../_obs/render-phoenix.js";
import { ELIXIR_RUNTIME as RT } from "../../_symbols/plan.js";
import { platformModule } from "../layout.js";

/** `<App>.WorkflowSteps`: the transaction frames, log lines and undo stack. */
export function stepsModule(appModule: string): string {
  return `${appModule}.WorkflowSteps`;
}

/** The request a `send` constructs, and the bus entry that runs its handler. */
export interface SentRecordElixir {
  /** The context's `Bus` module. */
  readonly bus: string;
  /** The bus entry tag (`:ship_order`). */
  readonly tag: string;
  /** The record's fields, in declaration order. */
  readonly fields: readonly FieldIR[];
  /** The handler reads the caller (`current_user`). */
  readonly takesUser: boolean;
}

/** Resolves `<context>.<record>` to the request the record's handler takes;
 *  undefined when the record has no request record (a workflow `create`, or a
 *  `paged` handler). */
export type SentRecordResolver = (context: string, record: string) => SentRecordElixir | undefined;

export interface ElixirStepRendering {
  readonly workflow: string;
  readonly appModule: string;
  /** The step plan of the body being rendered, by statement. */
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  readonly records: SentRecordResolver;
  /** True when the body binds `current_user`, which a handler that reads the
   *  caller is given. */
  readonly bindsUser: boolean;
}

/** The step plan of one body. */
export interface BodySteps {
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  /** Some own-commit step carries `undo { … }`. */
  readonly hasUndo: boolean;
}

/** True when a body holds a workflow `send` or a `step` block. */
export function hasSendOrStep(statements: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send" || n.kind === "step") found = true;
    });
  return found;
}

/** The bodies of a workflow that run statements: the command `create`, the
 *  event-started `create`s and the `on` reactors. */
export function workflowBodies(wf: WorkflowIR): (readonly WorkflowStmtIR[])[] {
  return [
    wf.statements,
    ...(wf.creates ?? []).map((c) => c.statements),
    ...(wf.subscriptions ?? []).map((o) => o.statements),
  ];
}

/** True when some workflow of `contexts` holds a workflow `send` or a `step`
 *  block (`anyStep`: a `step` block only). */
export function contextsHoldSteps(
  contexts: readonly { readonly workflows: readonly WorkflowIR[] }[],
  anyStep = false,
): boolean {
  let found = false;
  for (const ctx of contexts)
    for (const wf of ctx.workflows)
      for (const body of workflowBodies(wf))
        for (const st of body)
          walkWorkflowStmtsDeep(st, (n) => {
            if (n.kind === "step" || (!anyStep && n.kind === "send")) found = true;
          });
  return found;
}

/** The plan of `statements`; undefined when the body holds no send or step.
 *  `holdsTransaction` is the body's own transaction (every step then joins it). */
export function bodySteps(
  wf: WorkflowIR,
  statements: readonly WorkflowStmtIR[],
  holdsTransaction: boolean,
): BodySteps | undefined {
  if (!hasSendOrStep(statements)) return undefined;
  const steps = workflowSteps(statements, holdsTransaction, wf.stateFields.length > 0);
  return {
    plan: new Map(steps.map((s) => [s.stmt, s])),
    hasUndo: steps.some((s) => s.mode === "own-commit" && s.compensation === "undo"),
  };
}

/** True when a reaction body sends to a handler that reads the caller: the
 *  reaction runs as the system principal (`sendPrincipal`), so that principal
 *  has to be bound. */
export function sendsNeedUser(
  statements: readonly WorkflowStmtIR[],
  records: SentRecordResolver,
): boolean {
  return sendsIn(statements).some((s) => records(s.context, s.record)?.takesUser === true);
}

/** The request map a send builds: its given fields, the declared default of an
 *  omitted one, `nil` for an omitted optional one — string-keyed, as the
 *  handler's `run_in_tx/2` reads it off the wire. */
export function sentRecordLiteral(
  st: Extract<WorkflowStmtIR, { kind: "send" }>,
  sent: SentRecordElixir,
  renderArg: (e: ExprIR) => string,
): string {
  const given = new Map(st.fields.map((f) => [f.name, f.value]));
  const parts = sent.fields.map((f) => {
    const v = given.get(f.name) ?? f.default;
    return `${JSON.stringify(f.name)} => ${v ? renderArg(v) : "nil"}`;
  });
  return `%{${parts.join(", ")}}`;
}

/** `lib/<app>/workflow_steps.ex`: the transaction frames of a step, its log
 *  lines, the savepoint a joined handler runs under, and the undo stack. */
export function renderWorkflowStepsModule(appModule: string): string {
  const failed = (error: string): string =>
    renderPhoenixLogCall("stepFailed", [
      { name: "workflow", valueExpr: "workflow" },
      { name: "step", valueExpr: "step" },
      { name: "error", valueExpr: error },
    ]);
  const committed = renderPhoenixLogCall("stepCommitted", [
    { name: "workflow", valueExpr: "workflow" },
    { name: "step", valueExpr: "step" },
  ]);
  return `# Auto-generated.
defmodule ${appModule}.WorkflowSteps do
  @moduledoc """
  The transaction frames of a workflow \`send\` and \`step\`, their log lines and
  the undo stack of a body.
  """

  require Logger
  alias ${platformModule(appModule, "PostCommit")}
  alias ${appModule}.Repo

  @undos :${RT.stepUndos}

  @doc """
  Run \`fun\` in one transaction of its own, with a post-commit buffer: what it
  announces goes out once the transaction committed.  \`fun\` answers
  \`{:ok, value}\` to commit and \`{:error, reason}\` to roll back.
  """
  def transaction(fun) when is_function(fun, 0) do
    PostCommit.transaction(fn ->
      Repo.transaction(fn ->
        case fun.() do
          {:ok, value} -> value
          {:error, reason} -> Repo.rollback(reason)
        end
      end)
    end)
  end

  @doc """
  Run a sent handler's body inside the transaction already open.  An answer of
  \`{:error, _}\` rolls back to a savepoint taken on entry, so the handler undoes
  its own work only and the caller's transaction survives, and drops the effects
  the handler queued.
  """
  def join(fun) when is_function(fun, 0) do
    point = "step_#{System.unique_integer([:positive])}"
    queued = PostCommit.mark()
    Repo.query!("SAVEPOINT #{point}")

    case fun.() do
      {:error, _} = failed ->
        Repo.query!("ROLLBACK TO SAVEPOINT #{point}")
        Repo.query!("RELEASE SAVEPOINT #{point}")
        PostCommit.rewind(queued)
        failed

      answer ->
        Repo.query!("RELEASE SAVEPOINT #{point}")
        answer
    end
  end

  @doc """
  A handler's \`T or E\` answer as the value a \`match\` reads: the success variant
  bare, an \`error\` variant as \`{:error, tag, data}\`.  Any other failure stays a
  failure.
  """
  def variant({:ok, {_tag, value}}), do: {:ok, {:ok, value}}
  def variant({:error, {:variant, tag, data}}), do: {:ok, {:error, tag, data}}
  def variant(other), do: other

  @doc """
  Run one step.  A step that commits on its own logs step_committed; a failure
  is logged, and one inside a named step block carries the name of the block
  (the innermost wins).
  """
  def step(workflow, step, commits, named, run) when is_function(run, 0) do
    case run.() do
      {:ok, _} = answer ->
        if commits do
          ${committed}
        end

        answer

      {:error, reason} ->
        ${failed("inspect(reason)")}
        {:error, if(named, do: tag_step(reason, step), else: reason)}
    end
  end

  defp tag_step({:step_failed, _, _} = reason, _step), do: reason
  defp tag_step(reason, step), do: {:step_failed, step, reason}

  @doc "Push the undo of a step that has committed on the body's stack."
  def undo(step, run) when is_function(run, 0) do
    case Process.get(@undos) do
      nil ->
        :ok

      stack ->
        Process.put(@undos, [{step, run} | stack])
        :ok
    end
  end

  @doc """
  Run a body with an undo stack.  When the body answers a failure (or raises),
  the undos of the steps that committed run newest first.
  """
  def undoable(workflow, fun) when is_function(fun, 0) do
    outer = Process.get(@undos)
    Process.put(@undos, [])

    try do
      case fun.() do
        {:error, _} = failed ->
          run_undos(workflow)
          failed

        answer ->
          answer
      end
    catch
      kind, reason ->
        stacktrace = __STACKTRACE__
        run_undos(workflow)
        :erlang.raise(kind, reason, stacktrace)
    after
      if outer == nil, do: Process.delete(@undos), else: Process.put(@undos, outer)
    end
  end

  # Newest first; an undo that fails is logged and the rest still run.
  defp run_undos(workflow) do
    stack = Process.get(@undos) || []
    Process.put(@undos, [])

    Enum.each(stack, fn {step, undo} ->
      try do
        case undo.() do
          {:error, reason} ->
            ${failed("inspect(reason)")}

          _ ->
            :ok
        end
      rescue
        e ->
          ${failed("Exception.message(e)")}
      end
    end)
  end
end
`;
}
