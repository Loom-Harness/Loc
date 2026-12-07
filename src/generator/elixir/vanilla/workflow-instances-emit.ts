// ---------------------------------------------------------------------------
// Vanilla foundation — workflow-instance read endpoints (vanilla-foundation
// -tdd-plan.md; workflow-instance-visibility.md).
//
// This retires the deferred-Phoenix workflow-instance-views gap.  On
// `platform: elixir` a correlation-bearing workflow is observable as a
// plain Ecto read:
//
//   - saga-state Ecto schema — `dispatch-emit.ts`'s
//     `emitWorkflowStateSchemas`, called by the orchestrator (not here); plain
//     Ecto that agrees byte-for-byte with the saga table the migrations
//     builder derives.
//   - `<App>Web.<Api>.WorkflowInstancesController` — `GET /workflows/<snake>/
//     instances` (list) + `.../instances/:id` (by-id) reading that schema
//     via `<App>.Repo.all` / `.get`, projecting the cross-backend
//     `instanceWireShape` (camelCase keys ← snake struct fields).  A missing
//     id returns an RFC-7807 404 via the vanilla `ProblemDetails` module
//
// The 404 `detail` names the WORKFLOW (`"<Wf> <id> not found"`), not
// `"<Wf> instance <id> not found"` as it did until M-T6.31.  Elixir was the only
// backend spelling it that way; node and python already emitted the workflow
// name, on the reviewed RS-27 extension recorded in the Hono emitter ("a
// workflow INSTANCE read is addressed by id, so its 404 carries the same
// sentence the aggregate getById route does"), and .NET/java joined it in the
// same change.  A `detail` that differs per backend is exactly what RS-28
// closed on the aggregate read.
//
// This is the read-side analogue the visibility proposal promised.
// ---------------------------------------------------------------------------

import { instanceLadder, ladderPredicates } from "../../../ir/plan/gate-ladder.js";
import { observableWorkflows } from "../../../ir/plan/index.js";
import type { EnrichedBoundedContextIR, WorkflowIR } from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { upperFirst } from "../../../util/naming.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import type { ApiRoute } from "../api-emit.js";
import { stateModule } from "../dispatch-emit.js";
import {
  apiFile,
  apiModule,
  areaNamespace,
  contextFile,
  platformModule,
  webPlatformModule,
} from "../layout.js";
import { renderExpr } from "../render-expr.js";
import { denialOverrides, denialResponse } from "./denial.js";
import { effectiveGate } from "./gate.js";
import { renderPathIdCastPlug } from "./problem-details-emit.js";
import { renderWorkflowInstanceSerialize } from "./wire-serialize.js";

const N = DOMAIN_NAMES.elixir;

/** Emit the saga-state schema(s) + the `WorkflowInstancesController` for one
 *  context, returning the instance read routes (`GET /workflows/<snake>/
 *  instances[/:id]`).  Returns `[]` (and emits no controller) when the
 *  context has no observable workflow. */
export function emitVanillaWorkflowInstances(
  appName: string,
  appModule: string,
  /** The api unit holding the controller. */
  api: string,
  ctx: EnrichedBoundedContextIR,
  out: Map<string, string>,
): ApiRoute[] {
  // The saga-state Ecto schemas this controller reads are NOT emitted here:
  // the orchestrator (`vanilla/index.ts`) emits them for every
  // correlation-bearing workflow WITH the context's `@schema_prefix`.  This
  // used to re-emit them without the prefix — a different file at the same
  // path, correct only because the prefixed write happened to run second
  // (surfaced by the write-once `EmissionSink`).

  const observable = observableWorkflows(ctx.workflows);
  if (observable.length === 0) return [];

  const contextModule = `${appModule}.${N.type(ctx.name)}`;
  out.set(
    contextFile(appName, N.stem(ctx.name), "workflow_instance_reads.ex"),
    renderInstanceReads(appModule, contextModule, observable),
  );
  const webModule = `${appModule}Web`;
  const actions = observable
    .map((wf) => renderInstanceActions(contextModule, wf, ctx))
    .join("\n\n");
  // One wire-shape serializer per workflow (`serialize_<wf>/1` + its value-object
  // helpers, suffixed per workflow); the shared `__decimal_num` /
  // `__money_round` helpers dedupe by their unsuffixed name.
  const serializers = new Map<string, string>();
  for (const wf of observable) {
    const s = renderWorkflowInstanceSerialize(wf, ctx);
    serializers.set(`serialize_${N.stem(wf.name)}`, s.serialize);
    for (const h of s.helpers) {
      const name = /defp (\w+)\(/.exec(h)?.[1] ?? h;
      if (!serializers.has(name)) serializers.set(name, h);
    }
  }

  out.set(
    apiFile(appName, api, "workflow_instances_controller.ex"),
    `# Auto-generated.
defmodule ${apiModule(webModule, api, "WorkflowInstancesController")} do
  use ${webModule}, :controller
  alias ${webPlatformModule(webModule, "ProblemDetails")}

  @moduledoc """
  Read-only HTTP entry points for running workflow instances (saga state),
  vanilla foundation.  Each action reads the workflow's persisted
  correlation-state Ecto schema via the app Repo and encodes the
  cross-backend wire shape (camelCase keys).
  """

${renderPathIdCastPlug()}

${actions}

${[...serializers.values()].join("\n\n")}
end
`,
  );

  const routes: ApiRoute[] = [];
  for (const wf of observable) {
    const slug = N.stem(wf.name);
    routes.push({
      method: "get",
      path: `/workflows/${slug}/instances`,
      controller: "WorkflowInstancesController",
      action: `:${slug}_instances`,
    });
    routes.push({
      method: "get",
      path: `/workflows/${slug}/instances/:id`,
      controller: "WorkflowInstancesController",
      action: `:${slug}_instance`,
    });
  }
  return routes;
}

/** The list + by-id actions for one observable workflow.  The read body
 *  diverges on `wf.eventSourced`: a state-based saga reads its `<Wf>State` Ecto
 *  schema through `<App>.Repo` (`all` / `get`), while an event-sourced workflow
 *  folds the per-correlation `<wf>_events` stream via `<Wf>Stream` —
 *  `list_instances/0` (load-all + group-by-stream_id + fold each, mirroring the
 *  ES-aggregate repository `list/0`) for LIST, `instance_by_id/1` (single-stream
 *  load + fold, nil if empty) for byId.  The serializer reads `record.<field>`
 *  identically on the Ecto row and the folded `<Wf>State` struct, so the wire
 *  keys, route paths, and action names stay identical to the state path. */
function renderInstanceActions(
  contextModule: string,
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
): string {
  const slug = N.stem(wf.name);
  // The row projects through `serialize_<wf>/1` (`renderWorkflowInstanceSerialize`)
  // — the per-type wire coercions, not a raw `row.<field>` dump.
  const ser = `serialize_${slug}`;
  // The instance-READ gate (`workflow X requires <expr>`) — 403 before the read
  // on BOTH actions, mirroring the projection controller's gate.  `current_user`
  // is bound only when the predicate reads it: an unused binding fails
  // `mix compile --warnings-as-errors`.
  const gate = ladderPredicates(instanceLadder(wf))[0];
  const effGate = effectiveGate(gate);
  const gateExpr = effGate ? renderExpr(effGate, { thisName: "record", contextModule }) : null;
  const cuBind =
    gate && exprUsesCurrentUser(gate)
      ? "    current_user = Map.get(conn.assigns, :current_user)\n"
      : "";
  const denial = denialResponse(
    "forbidden",
    JSON.stringify(`Forbidden: workflow ${wf.name} instances`),
    denialOverrides(ctx),
  );
  /** Wrap one action body in the gate, or return it unchanged when ungated
   *  (so an ungated workflow stays byte-identical). */
  const wrap = (head: string, body: string): string =>
    gateExpr
      ? `${head}
${cuBind}    if not (${gateExpr}) do
      ${denial}
    else
${body.replace(/^ {4}/gm, "      ")}
    end
  end`
      : `${head}
${body}
  end`;
  const reads = instanceReadsModule(contextModule);
  return `${wrap(
    `  @doc "GET /api/workflows/${slug}/instances"
  def ${slug}_instances(conn, _params) do`,
    `    data = Enum.map(${reads}.${instancesReaderName(wf)}(), &${ser}/1)
    json(conn, data)`,
  )}

${wrap(
  `  @doc "GET /api/workflows/${slug}/instances/:id"
  def ${slug}_instance(conn, %{"id" => id}) do`,
  `    case ${reads}.${instanceReaderName(wf)}(id) do
      nil ->
        ProblemDetails.not_found_response(conn, "${upperFirst(wf.name)}", id)

      row ->
        json(conn, ${ser}(row))
    end`,
)}`;
}

/** `<App>.<Ctx>.WorkflowInstanceReads` — the module holding each observable
 *  workflow's instance readers.  The instance routes and a handler body's
 *  `Wf.instances()` / `Wf.instance(k)` call the same functions, so the two
 *  reads have one implementation. */
export function instanceReadsModule(contextModule: string): string {
  return `${contextModule}.WorkflowInstanceReads`;
}

/** `<wf>_instances/0` — every instance of the workflow. */
export function instancesReaderName(wf: { name: string }): string {
  return `${N.stem(wf.name)}_instances`;
}

/** `<wf>_instance/1` — one instance by its correlation key, `nil` when absent. */
export function instanceReaderName(wf: { name: string }): string {
  return `${N.stem(wf.name)}_instance`;
}

/** The readers module for one context's observable workflows.  A state-based
 *  saga reads its `<Wf>State` Ecto schema through `<App>.Repo`; an
 *  event-sourced workflow folds its per-correlation stream through
 *  `<Wf>Stream`.  Both answer rows the serializer reads by field. */
function renderInstanceReads(
  appModule: string,
  contextModule: string,
  workflows: readonly WorkflowIR[],
): string {
  const fns = workflows.map((wf) => {
    const all = instancesReaderName(wf);
    const one = instanceReaderName(wf);
    if (wf.eventSourced) {
      const streamMod = `${areaNamespace(contextModule, "workflows")}.${N.type(wf.name)}Stream`;
      return `  @doc "Every ${wf.name} instance, folded from its event stream."
  def ${all}, do: ${streamMod}.list_instances()

  @doc "One ${wf.name} instance by its correlation key, or nil."
  def ${one}(id), do: ${streamMod}.instance_by_id(id)`;
    }
    const stateMod = stateModule(contextModule, wf);
    return `  @doc "Every ${wf.name} instance."
  def ${all}, do: ${platformModule(appModule, "RepoRecords")}.all(${stateMod})

  @doc "One ${wf.name} instance by its correlation key, or nil."
  def ${one}(id), do: ${platformModule(appModule, "RepoRecords")}.get(${stateMod}, id)`;
  });
  return `# Auto-generated.
defmodule ${instanceReadsModule(contextModule)} do
  @moduledoc """
  Reads of the context's running workflow instances (saga state), shared by
  the instance routes and the handler bodies that read them.
  """

${fns.join("\n\n")}
end
`;
}
