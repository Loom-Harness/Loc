// ---------------------------------------------------------------------------
// Workflow `send` -> plain Phoenix + Ecto.
//
// A send runs the record's handler inside the transaction the body holds, and
// the body's own commit makes it durable.  `sendPrincipal` says whose
// `currentUser` the dispatch is given.
//
// A sent handler runs through its `run_in_transaction/2` body, never its own
// `Repo.transaction`, because a rollback inside a nested Ecto transaction
// aborts the OUTER one.  `WorkflowSends.join/1` holds a savepoint around it, so
// a handler that answers an expected failure undoes its own work and the
// caller's transaction survives; the effects it queued with `PostCommit` are
// dropped with it.
// ---------------------------------------------------------------------------

import { sendsIn } from "../../../ir/plan/workflow-sends.js";
import type { ExprIR, FieldIR, WorkflowIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../../ir/util/walk.js";
import { platformModule } from "../layout.js";

/** `<App>.WorkflowSends`: the savepoint a joined handler runs under. */
export function sendsModule(appModule: string): string {
  return `${appModule}.WorkflowSends`;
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

export interface ElixirSendRendering {
  readonly appModule: string;
  readonly records: SentRecordResolver;
  /** True when the body binds `current_user`, which a handler that reads the
   *  caller is given. */
  readonly bindsUser: boolean;
}

/** True when a body holds a workflow `send`. */
export function hasSend(statements: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send") found = true;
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

/** True when some workflow of `contexts` holds a workflow `send`. */
export function contextsHoldSends(
  contexts: readonly { readonly workflows: readonly WorkflowIR[] }[],
): boolean {
  let found = false;
  for (const ctx of contexts)
    for (const wf of ctx.workflows)
      for (const body of workflowBodies(wf))
        for (const st of body)
          walkWorkflowStmtsDeep(st, (n) => {
            if (n.kind === "send") found = true;
          });
  return found;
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
 *  handler's `run_in_transaction/2` reads it off the wire. */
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

/** `lib/<app>/workflow_sends.ex`: the savepoint a joined handler runs under. */
export function renderWorkflowSendsModule(appModule: string): string {
  return `# Auto-generated.
defmodule ${appModule}.WorkflowSends do
  @moduledoc """
  The savepoint a workflow \`send\` runs its handler under, and the reading of a
  handler's \`T or E\` answer.
  """

  alias ${platformModule(appModule, "PostCommit")}
  alias ${appModule}.Repo

  @doc """
  Run a sent handler's body inside the transaction already open.  An answer of
  \`{:error, _}\` rolls back to a savepoint taken on entry, so the handler undoes
  its own work only and the caller's transaction survives, and drops the effects
  the handler queued.
  """
  def join(fun) when is_function(fun, 0) do
    point = "send_#{System.unique_integer([:positive])}"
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
end
`;
}
