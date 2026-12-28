// ---------------------------------------------------------------------------
// Vanilla event-sourced emit — `persistedAs: eventLog` aggregates on the
// plain Phoenix + Ecto foundation (D-VANILLA-ES-HOME).  See
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/elixir-eventsourcing-vanilla-plan.md.
//
// This mirrors the cross-backend ES contract the Python/node/dotnet/java
// backends emit:
//
//   * the aggregate `<Agg>` is a plain in-memory struct (no state table —
//     its truth is the append-only event stream), so it serialises to exactly
//     the wire shape (id + properties + …), no Ecto timestamps;
//   * `<Agg>EventLog` is an Ecto schema over the shared `<agg>_events` table
//     (stream_id, version, type, data JSONB, occurred_at) that
//     `migrations-builder.ts` already emits;
//   * `<Agg>Fold` folds the stream — `apply_event/2` (one clause per declared
//     `apply(...)` applier) + `from_events/2` (fold-from-zero);
//   * `<Agg>Repository` loads+folds on read (`find_by_id` / `list`) and
//     appends gap-free versions on `append/2`; custom `find`s filter the
//     folded aggregates in memory (no queryable state columns);
//   * the command bodies (`create` / `operation`) are emit-only — they
//     produce events, the repository appends them, and the fold derives the
//     resulting state (the appliers own every state transition).
//
// The state-path emitters (schema / changeset / state repository) skip ES
// aggregates; the context module + controller branch per-aggregate (see
// `context-emit.ts` / `api-emit.ts`).
// ---------------------------------------------------------------------------

import {
  isTenantScopedStream,
  type StreamTenancy,
  streamTenancyFor,
} from "../../../ir/enrich/stream-tenancy.js";
import { findLadder, ladderPredicates } from "../../../ir/plan/gate-ladder.js";
import { eventLogTable, foldedEventNames } from "../../../ir/plan/index.js";
import { pageMethodName } from "../../../ir/plan/query-method.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  pagedReturn,
} from "../../../ir/stdlib/generics.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ChannelIR,
  EnrichedBoundedContextIR,
  EventIR,
  FindIR,
  InvariantIR,
  OperationIR,
  StmtIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { renderableHere } from "../../../ir/util/changeset-invariant-carrier.js";
import { branchesContain } from "../../../ir/util/if-normal-form.js";
import { byIdRouteFind, listReadFind } from "../../../ir/util/read-gates.js";
import { defaultSortOrder, sortableFields } from "../../../ir/util/sortable-fields.js";
import {
  elixirLocal,
  elixirOpAction,
  elixirString,
  escapeElixirIdent,
  snake,
  upperFirst,
} from "../../../util/naming.js";
import { domainFloorPointer } from "../../_i18n/domain-floor.js";
import { floorRuleText } from "../../_i18n/rule-text.js";
import { ELIXIR_RUNTIME as RT } from "../../_symbols/plan.js";
import { type ElixirChannelsCfg, elixirDispatchCall } from "../channels-emit.js";
import { contextHasDispatcher } from "../dispatch-emit.js";
import { opUsesCurrentUser } from "../domain/predicates.js";
import { contextFindFn, repositoryReadFn } from "../find-facade-name.js";
import { apiModule, areaNamespace, contextFile, webPlatformModule } from "../layout.js";
import {
  elixirPagedSort,
  elixirRuntimeKeySort,
  type RenderCtx,
  renderExpr,
} from "../render-expr.js";
import { strictIngressFields } from "../wire-policy-ex.js";
import { exLogInstantType } from "./codec-spelling-ex.js";
import {
  contextAliasLine,
  contextCallRef,
  denialOverrides,
  denialResponse,
  deniesAtWire,
  disallowedTerm,
  exRuleParams,
  opGuardEnsureClauses,
  opHasWireDenial,
  wireValidationResponse,
} from "./denial.js";
import { renderPageParamHelper } from "./find-controller.js";
import { foldStmtsUseParam, renderFoldStatement } from "./fold-stmt-emit.js";
import { effectiveGate, renderGateCondition } from "./gate.js";
import type { ElixirHelperUses } from "./helper-uses.js";
import { isOpTree, renderOpTree } from "./op-tree.js";
import { renderProblemVariantHelper } from "./operation-returns-emit.js";
import {
  renderPathIdCastPlug,
  renderRequiredParamsPlug,
  renderStrictParamsPlug,
  requiredWireParams,
} from "./problem-details-emit.js";
import {
  ectoStreamReadScope,
  renderSchemaReadScope,
  skipFiltersOption,
} from "./read-scope-emit.js";
import { withRecordsAlias } from "./records-emit.js";
import { stampPairsOf } from "./stamp-emit.js";
import { renderWireSerialize } from "./wire-serialize.js";

/** Truth-kind predicate — an aggregate whose persistence is its event log. */
export function isEventSourced(agg: AggregateIR): boolean {
  return agg.persistedAs === "eventLog";
}

/** Does any event-sourced aggregate in this context declare a command body
 *  (create / operation) with a `precondition` / `requires` guard, an operation
 *  with a `when` state gate, or an invariant its commands assert?  All four hoist
 *  to an `ensure/2` with-clause, so any of them drives whether the context module emits the private `ensure/2` helper
 *  (emitting it unused would fail `mix compile --warnings-as-errors`). */
export function esContextNeedsEnsure(ctx: BoundedContextIR): boolean {
  return (
    ctx.aggregates
      .filter(isEventSourced)
      .flatMap((agg) => [...(agg.creates ?? []), ...agg.operations])
      .some(
        (op) =>
          op.when !== undefined ||
          op.statements.some((s) =>
            branchesContain(s, (n) => n.kind === "precondition" || n.kind === "requires"),
          ),
      ) ||
    ctx.aggregates.some(
      (agg) => isEventSourced(agg) && esHasCommands(agg) && esEnforcedInvariants(agg).length > 0,
    )
  );
}

/** True when the ES aggregate has a command runner the invariants ride: a
 *  create, or a public operation (the context block's own filter). */
function esHasCommands(agg: AggregateIR): boolean {
  return (
    (agg.creates ?? []).length > 0 ||
    agg.operations.some((op) => op.visibility === "public" && !CRUD_OP_NAMES.has(op.name))
  );
}

/** One aggregate invariant as the event-sourced command path asserts it on the
 *  FOLDED state, after the command's events are applied and before they are
 *  appended — node's `_assertInvariants()` after the fold, and the same place
 *  .NET / java / python check it.  An invariant guards a TRANSITION, so a stored
 *  stream is never re-checked on load (RS-10).
 *
 *  `predicate` is the Elixir boolean (a guarded rule renders as the
 *  implication `not (guard) or (rule)`); `term` is the denial the runner
 *  short-circuits to.  The denial rides the `precondition_failed` rung, the
 *  domain floor (RS-15): 422 "Unprocessable Entity" with the rule's message as
 *  `detail`, which is what the other four backends' `DomainError` answers.  A
 *  NAMED rule carries its identity-key code and pointer in a map detail, so
 *  ProblemDetails adds the one `errors[]` entry the other backends' coded throw
 *  gets; an unnamed rule's detail is the generic `ruleText`, byte-identical to
 *  theirs. */
export interface EsInvariantCheck {
  readonly predicate: string;
  readonly term: string;
  /** The plain message — what a pure-core raise carries. */
  readonly message: string;
}

/** The invariants this backend can evaluate against the in-memory folded struct.
 *
 *  The judgement is the changeset carrier's (`renderableHere`), with no field
 *  treated as opaque: an ES aggregate has no association to load, so a
 *  reference collection (`X id[]`) is the id list the fold built, readable like
 *  any other field.  What the judgement refuses (a domainService / resource
 *  call) is reported by `loom.elixir-invariant-unenforced` rather than dropped. */
function esEnforcedInvariants(agg: AggregateIR): InvariantIR[] {
  return (agg.invariants ?? []).filter((inv) => renderableHere(inv, new Set()));
}

export function esInvariantChecks(agg: AggregateIR, rc: RenderCtx): EsInvariantCheck[] {
  // `this-derived` reads inline their defining expression only when the render
  // context carries the aggregate's derived index.
  const ctx: RenderCtx = { ...rc, agg: { derived: agg.derived ?? [] } as RenderCtx["agg"] };
  return esEnforcedInvariants(agg).map((inv) => {
    const rule = renderExpr(inv.expr, ctx);
    const predicate = inv.guard ? `not (${renderExpr(inv.guard, ctx)}) or (${rule})` : rule;
    const message = floorRuleText(inv);
    const params = inv.message ? exRuleParams(inv, (e) => renderExpr(e, ctx)) : undefined;
    const term = inv.message
      ? `{:precondition_failed, %{detail: ${elixirString(message)}, code: ${elixirString(
          inv.message.key,
        )}, pointer: ${elixirString(domainFloorPointer(inv))}${params ? `, params: ${params}` : ""}}}`
      : `{:precondition_failed, ${elixirString(message)}}`;
    return { predicate, term, message };
  });
}

/** The private guard helper shared by the ES command runners in a context
 *  module.  `precondition`/`requires` lower to `:ok <- ensure(<cond>, <atom>)`
 *  with-clauses; a failed guard short-circuits the `with` to `{:error,atom}`. */
export function renderEnsureHelper(): string {
  return `  defp ensure(true, _reason), do: :ok
  defp ensure(false, reason), do: {:error, reason}`;
}

// ---------------------------------------------------------------------------
// File emit — struct + event-log schema + fold + repository, per ES aggregate.
// ---------------------------------------------------------------------------

export function emitVanillaEventSourcedFiles(
  appModule: string,
  ctx: BoundedContextIR,
  out: Map<string, string>,
  /** The context's Postgres schema for the shared `<ctx>_events` log's
   *  `@schema_prefix` (matches the migration `prefix:`); undefined ⇒ public. */
  ctxSchema?: string,
  /** Broker tee config (channels.md) — presence routes the append-time
   *  fan-out through `<App>.Platform.Channels.dispatch/2` instead of the local
   *  dispatcher, so ES-appended broker events publish like state-path ones. */
  channels?: ElixirChannelsCfg,
  /** Wired-but-foreign channels widening the dispatcher-existence check. */
  wiredForeignChannels: ChannelIR[] = [],
  /** The pure domain core spliced into each aggregate's struct module
   *  (`domain-core-emit.ts`'s `renderEventSourcedPureCore`); `[]` when no unit
   *  test reaches the aggregate. */
  pureCore: (agg: AggregateIR) => readonly string[] = () => [],
): void {
  const ctxModule = upperFirst(ctx.name);
  const appSnake = toAppSnake(appModule);
  const ctxSnake = snake(ctx.name);
  const eventsByName = new Map(ctx.events.map((e) => [e.name, e]));
  // The context's `Dispatcher` is only emitted when it has resolvable workflow
  // subscriptions; gate the append-time fan-out on its existence.
  const hasDispatcher = contextHasDispatcher(ctx as EnrichedBoundedContextIR, wiredForeignChannels);
  for (const agg of ctx.aggregates) {
    if (!isEventSourced(agg)) continue;
    const aggSnake = snake(agg.name);
    const base = contextFile(appSnake, ctxSnake, "").replace(/\/$/, "");
    out.set(`${base}/${aggSnake}.ex`, renderStructModule(appModule, ctxModule, agg, pureCore(agg)));
    out.set(
      `${base}/${aggSnake}_event_log.ex`,
      renderEventLogSchema(appModule, ctxModule, agg, ctxSnake, ctx.aggregates, ctxSchema),
    );
    out.set(`${base}/${aggSnake}_fold.ex`, renderFoldModule(appModule, ctxModule, agg));
    out.set(
      `${base}/${aggSnake}_repository.ex`,
      renderEsRepository(
        appModule,
        ctxModule,
        agg,
        eventsByName,
        customFindsOfAgg(ctx, agg).map((f) => ({
          ...f,
          name: pageMethodName(ctx, agg.name, f.name),
        })),
        hasDispatcher,
        channels,
        streamTenancyFor(agg, ctx.aggregates),
      ),
    );
  }
}

/** Custom `find`s declared on this aggregate's repository, minus the
 *  enrichment-synthesized `all` (the `list/0` CRUD seam covers it). */
export function customFindsOfAgg(ctx: BoundedContextIR, agg: AggregateIR): FindIR[] {
  const repo = (ctx.repositories ?? []).find((r) => r.aggregateName === agg.name);
  return (repo?.finds ?? []).filter((f) => f.name !== "all");
}

function toAppSnake(appModule: string): string {
  return appModule.replace(/([A-Z])/g, (_, c, i) => (i ? "_" : "") + c.toLowerCase());
}

/** Field names carried on the in-memory aggregate struct: `id`, then the
 *  declared properties, containments and derived values (never `inspect`). */
function structFields(agg: AggregateIR): string[] {
  return [
    "id",
    ...agg.fields.map((f) => f.name),
    ...agg.contains.map((c) => c.name),
    ...agg.derived.filter((d) => d.name !== "inspect").map((d) => d.name),
  ].map((n) => snake(n));
}

// --- `<Agg>` plain struct ---------------------------------------------------

function renderStructModule(
  appModule: string,
  ctxModule: string,
  agg: AggregateIR,
  pureCore: readonly string[],
): string {
  const moduleName = `${appModule}.${ctxModule}.${upperFirst(agg.name)}`;
  const fields = structFields(agg);
  const pureCoreBlock = pureCore.length > 0 ? `\n${pureCore.join("\n")}\n` : "";
  return `# Auto-generated.
defmodule ${moduleName} do
  @moduledoc "Event-sourced aggregate — in-memory state folded from its event stream (no state table)."
  defstruct [${[...fields.map((f) => `:${f}`), "__stream_version__: 0"].join(", ")}]
  @type t :: %__MODULE__{}
${pureCoreBlock}end
`;
}

// --- `<Agg>EventLog` Ecto schema over the shared `<ctx>_events` log ----------
//
// The per-context event log (event-log-architecture.md) collapses every ES
// stream in a context into ONE table; this aggregate's stream is the subset
// tagged `stream_type = "<Agg>"`.  The composite PK is `(stream_type,
// stream_id, version)`; `seq` is the DB-assigned bigserial cursor (never
// selected/inserted here — the fold reads by version, appends omit it).

function renderEventLogSchema(
  appModule: string,
  ctxModule: string,
  agg: AggregateIR,
  ctxSnake: string,
  pool: readonly AggregateIR[],
  ctxSchema?: string,
): string {
  const moduleName = `${appModule}.${ctxModule}.${upperFirst(agg.name)}EventLog`;
  // A tenant-scoped stream (`stream-tenancy.ts`) maps the log's tenant metadata
  // columns and hosts its tenancy scope here, so `Repo.prepare_query/3` scopes
  // every read of the stream.
  const tenancy = streamTenancyFor(agg, pool);
  const tenantFields = (tenancy?.metadata ?? [])
    .map((m) => `\n    field :${m.column}, :string`)
    .join("");
  const scopeBlock = tenancy
    ? renderSchemaReadScope(ectoStreamReadScope(agg, pool, `${appModule}.${ctxModule}`))
    : "";
  const table = eventLogTable(ctxSnake);
  // `@schema_prefix` targets the migration's `prefix:` schema; without it Ecto
  // queries `public.<ctx>_events` while the table was created under `<ctx>`.
  const prefixLine = ctxSchema ? `  @schema_prefix ${JSON.stringify(ctxSchema)}\n` : "";
  return `# Auto-generated.
defmodule ${moduleName} do
  @moduledoc false
  use Ecto.Schema

${prefixLine}  @primary_key false
  schema "${table}" do
    field :stream_type, :string, primary_key: true
    field :stream_id, :string, primary_key: true
    field :version, :integer, primary_key: true
    field :type, :string
    field :data, :map
    field :occurred_at, ${exLogInstantType()}
    field :seq, :integer${tenantFields}
  end
${scopeBlock}end
`;
}

// --- `<Agg>Fold` — apply_event/2 + from_events/2 ----------------------------

function renderFoldModule(appModule: string, ctxModule: string, agg: AggregateIR): string {
  const aggModule = `${appModule}.${ctxModule}.${upperFirst(agg.name)}`;
  const eventsModule = `${appModule}.${areaNamespace(ctxModule, "events")}`;
  const renderCtx: RenderCtx = {
    thisName: "state",
    contextModule: `${appModule}.${ctxModule}`,
  };
  // A `boxes += Box{…}` fold constructs a contained entity part; the fold
  // projects the part's wire shape into a plain map (no `%Ctx.Box{}` Ecto
  // schema exists on the ES path), so it needs to resolve the part by name.
  // Every entity part is declared at aggregate level, so `agg.parts` is flat.
  const foldOpts = { resolvePart: (name: string) => agg.parts.find((p) => p.name === name) };

  const clauses = (agg.appliers ?? []).map((ap) => {
    const usesParam = foldStmtsUseParam(ap.statements, ap.param, renderCtx, foldOpts);
    const bind = usesParam ? escapeElixirIdent(snake(ap.param)) : `_${snake(ap.param)}`;
    const body = ap.statements.map((s) => renderFoldStatement(s, renderCtx, foldOpts)).join("\n");
    return `  def apply_event(state, %${eventsModule}.${upperFirst(ap.event)}{} = ${bind}) do
${body}
    state
  end`;
  });
  // Total fallback so an unrecognised stored event is a clear runtime error
  // rather than a FunctionClauseError with no context.
  clauses.push(`  def apply_event(_state, ev) do
    raise ArgumentError, "no applier for event #{inspect(ev.__struct__)}"
  end`);

  return `# Auto-generated.
defmodule ${aggModule}Fold do
  @moduledoc false

  @spec from_events(binary(), [struct()]) :: ${aggModule}.t()
  def from_events(id, events) do
    folded = Enum.reduce(events, %${aggModule}{id: id}, fn ev, acc -> apply_event(acc, ev) end)
    # A stream is gap-free from 1, so the folded count IS its head version: the
    # expected version of this handle's next append (M-T6.98).
    %{folded | __stream_version__: length(events)}
  end

${clauses.join("\n\n")}
end
`;
}

// --- `<Agg>Repository` — load+fold reads, append writes ---------------------

function renderEsRepository(
  appModule: string,
  ctxModule: string,
  agg: AggregateIR,
  eventsByName: Map<string, EventIR>,
  finds: FindIR[],
  hasDispatcher: boolean,
  channels: ElixirChannelsCfg | undefined,
  tenancy: StreamTenancy | undefined,
): string {
  const aggPascal = upperFirst(agg.name);
  const aggModule = `${appModule}.${ctxModule}.${aggPascal}`;
  const eventsModule = `${appModule}.${areaNamespace(ctxModule, "events")}`;
  const contextModule = `${appModule}.${ctxModule}`;
  const logMod = `${aggModule}EventLog`;
  const foldMod = `${aggModule}Fold`;
  const repoMod = `${aggModule}Repository`;
  // Fan each appended event into the context Dispatcher so workflow saga /
  // channel handlers fire (the event-sourced analogue of the state path's
  // emit→PubSub).  Runs inside the append transaction, like the workflow
  // `emit` broadcast.  With channels wired the line becomes the broker tee
  // (which forwards non-broker events to the local dispatcher).
  const dispatchCall = elixirDispatchCall("ev", contextModule, hasDispatcher, channels, true);
  const dispatchLine = dispatchCall ? `\n\n        ${dispatchCall}` : "";

  // Event types that may appear in this aggregate's stream — its appliers'
  // event set (ES discipline: every emitted event has a matching applier).
  const eventNames = foldedEventNames(agg);
  const events = eventNames.map((n) => eventsByName.get(n)).filter((e): e is EventIR => !!e);

  const typeClauses = events
    .map(
      (e) =>
        `  defp event_type(%${eventsModule}.${upperFirst(e.name)}{}), do: ${JSON.stringify(e.name)}`,
    )
    .join("\n");
  const toDataClauses = events
    .map((e) => {
      const pairs = e.fields
        .map((f) => `${JSON.stringify(snake(f.name))} => e.${snake(f.name)}`)
        .join(", ");
      return `  defp event_to_data(%${eventsModule}.${upperFirst(e.name)}{} = e), do: %{${pairs}}`;
    })
    .join("\n");
  const fromRowClauses = events
    .map((e) => {
      const fields = e.fields
        .map((f) => `${snake(f.name)}: d[${JSON.stringify(snake(f.name))}]`)
        .join(", ");
      return `  defp row_to_event(%{type: ${JSON.stringify(e.name)}, data: d}), do: %${eventsModule}.${upperFirst(e.name)}{${fields}}`;
    })
    .join("\n");

  const findFns = finds.map((f) => renderEsFind(f, agg, aggModule, tenancy !== undefined));
  const findBlock = findFns.length > 0 ? `\n\n${findFns.join("\n\n")}` : "";
  // Short aliases used throughout the body — declaring an alias and then
  // referencing the fully-qualified name is an *unused alias*, which fails
  // `mix compile --warnings-as-errors`.
  const logShort = `${aggPascal}EventLog`;
  const foldShort = `${aggPascal}Fold`;
  // Every stream in the shared `<ctx>_events` log is tagged by owner; this
  // aggregate reads/appends only rows whose `stream_type` is its own name —
  // the correctness trap of a per-context log is that a sibling aggregate's
  // events must never fold into this stream.
  const streamType = JSON.stringify(agg.name);

  const txn = (indent: string, insertExtra: string, dispatch: string): string =>
    [
      `Repo.transaction(fn ->`,
      `  events`,
      `  |> Enum.with_index(prior + 1)`,
      `  |> Enum.each(fn {ev, version} ->`,
      `    Repo.insert_all(${logShort}, [`,
      `      %{`,
      `        stream_type: ${streamType},`,
      `        stream_id: id,`,
      `        version: version,`,
      `        type: event_type(ev),`,
      `        data: event_to_data(ev),`,
      `        occurred_at: DateTime.utc_now()${insertExtra}`,
      `      }`,
      `    ])${dispatch}`,
      `  end)`,
      `end)`,
      `|> case do`,
      `  {:ok, _} -> :ok`,
      `  {:error, reason} -> {:error, reason}`,
      `end`,
    ]
      .join("\n")
      .split("\n")
      .map((l) => (l === "" ? l : `${indent}${l}`))
      .join("\n");
  // A new stream is stamped from the principal; an append to an existing one
  // carries the loaded stream's tenant forward (never the caller's).  The
  // events' origin is their STREAM's tenant, so the dispatch runs in that
  // tenant's event-origin frame when the raising principal's differs.
  const appendBody = tenancy
    ? `    with {:ok, tenant} <- stream_tenant(prior, stream) do
${txn(
  "      ",
  tenancy.metadata.map((m) => `,\n        ${m.column}: tenant.${m.column}`).join(""),
  dispatchCall ? `\n\n    in_stream_origin(tenant, fn -> ${dispatchCall} end)` : "",
).replace(/^/, "")}
    end
`
    : `    ${txn("", "", dispatchLine).split("\n").join("\n    ")}\n`;
  const webModule = `${appModule}Web`;
  const tenancyHelpers = tenancy
    ? `

  defp adopt_stream_tenant(agg, %{${tenancy.metadata.map((m) => `${m.column}: ${m.column}`).join(", ")}}),
    do: %{agg | ${tenancy.metadata.map((m) => `${m.column}: ${m.column}`).join(", ")}}

  # A new stream (expected version 0) is stamped from the principal — the
  # capability's \`onCreate\` stamp; a principal without the tenant claim is
  # refused, as a \`tenantOwned\` table's insert refuses it.  An existing
  # stream's tenant is carried forward from the loaded handle.
  defp stream_tenant(0, _stream) do
    current_user = Process.get(:${RT.currentPrincipal})
${
  tenancy.stamp.length > 0
    ? stampPairsOf(agg, tenancy.stamp, contextModule, "id")
        .map(([f, v]) => `    ${f} = ${v}`)
        .join("\n")
    : ""
}

    if ${tenancy.metadata.map((m) => `${m.column} in [nil, ""]`).join(" or ") || "false"},
      do: {:error, :forbidden},
      else: {:ok, %{${tenancy.metadata.map((m) => `${m.column}: ${m.column}`).join(", ")}}}
  end

  defp stream_tenant(_prior, %{${tenancy.metadata.map((m) => `${m.column}: ${m.column}`).join(", ")}}),
    do: {:ok, %{${tenancy.metadata.map((m) => `${m.column}: ${m.column}`).join(", ")}}}${
      dispatchCall
        ? `

  defp in_stream_origin(tenant, fun) do
    origin = ${webModule}.Platform.Auth.current_event_origin()

    if origin != nil and origin["tenant"] == tenant.tenant_id do
      fun.()
    else
      ${webModule}.Platform.Auth.with_event_origin(
        %{
          "tenant" => tenant.tenant_id,
          "causedBy" => origin && origin["causedBy"]
        },
        fun
      )
    end
  end`
        : ""
    }`
    : "";

  return withRecordsAlias(
    appModule,
    `# Auto-generated.
defmodule ${repoMod} do
  @moduledoc false
  import Ecto.Query
  alias ${appModule}.Repo
  alias ${aggModule}
  alias ${logMod}
  alias ${foldMod}

  @spec list(${tenancy ? "keyword()" : ""}) :: {:ok, [${aggPascal}.t()]} | {:error, term()}
  def list${tenancy ? "(opts \\\\ [])" : ""} do
    aggregates =
      RepoRecords.all(
        from(r in ${logShort},
          where: r.stream_type == ^${streamType},
          order_by: [asc: r.stream_id, asc: r.version]
        )${tenancy ? ",\n        opts" : ""}
      )
      |> Enum.group_by(& &1.stream_id)
      |> Enum.map(fn {sid, rows} ->
        ${tenancy ? `sid\n        |> ${foldShort}.from_events(Enum.map(rows, &row_to_event/1))\n        |> adopt_stream_tenant(hd(rows))` : `${foldShort}.from_events(sid, Enum.map(rows, &row_to_event/1))`}
      end)

    {:ok, aggregates}
  end

  @spec find_by_id(binary()) :: {:ok, ${aggPascal}.t()} | {:error, :not_found}
  def find_by_id(id) when is_binary(id) do
    rows =
      RepoRecords.all(
        from(r in ${logShort},
          where: r.stream_type == ^${streamType} and r.stream_id == ^id,
          order_by: [asc: r.version]
        )
      )

    case rows do
      [] -> {:error, :not_found}
      ${tenancy ? `_ ->\n        {:ok,\n         id\n         |> ${foldShort}.from_events(Enum.map(rows, &row_to_event/1))\n         |> adopt_stream_tenant(hd(rows))}` : `_ -> {:ok, ${foldShort}.from_events(id, Enum.map(rows, &row_to_event/1))}`}
    end
  end

  @doc """
  Append \`events\` to the aggregate's stream after \`expected_version\` — the
  version the caller's handle was folded to (M-T6.98).  A handle some other
  append has moved past re-inserts a version that exists and loses on the
  (stream_type, stream_id, version) key: \`{:error, :conflict}\`, the RS-40 409.
  """
  @spec append(binary(), non_neg_integer(), [struct()]${tenancy ? ", map() | nil" : ""}) :: :ok | {:error, term()}
  def append(_id, _expected_version, []${tenancy ? ", _stream" : ""}), do: :ok

  def append(id, prior, events${tenancy ? ", stream" : ""}) when is_binary(id) and is_integer(prior) and is_list(events) do
${appendBody}  rescue
    e in Postgrex.Error ->
      # The (stream_id, version) PK rejected a duplicate append: the handle was
      # folded before another append landed (unique_violation, SQLSTATE 23505).  That IS the event
      # stream's optimistic-concurrency control — surface it as {:error, :conflict}
      # → HTTP 409 (parity with the \`versioned\` guarded write's stale-write).
      case e do
        %Postgrex.Error{postgres: %{code: :unique_violation}} -> {:error, :conflict}
        _ -> reraise(e, __STACKTRACE__)
      end
  end${findBlock}${tenancyHelpers}

${typeClauses}

${toDataClauses}

${fromRowClauses}
end
`,
  );
}

/** One in-memory custom find — load all + filter the folded aggregates.
 *  ES streams have no queryable state columns, so finds run client-side.
 *
 *  A `paged` find returns the same wire ENVELOPE every other shape does
 *  (`%{items, page, pageSize, total, totalPages}`) over the same
 *  `page`/`page_size`/`sort`/`dir` arity.  Dropping the carrier here did not
 *  merely lose paging: the controller's paged action calls
 *  `<find>_<agg>/5` unconditionally (`find-controller.ts`), so an ES aggregate
 *  with a `paged` find emitted a call to a function neither this module nor the
 *  context defdelegate defined — a `--warnings-as-errors` build failure, not a
 *  silent degradation. */
function renderEsFind(
  f: FindIR,
  agg: AggregateIR,
  aggModule: string,
  streamScoped: boolean,
): string {
  // A find whose \`ignoring\` clause drops the stream's tenancy loads unscoped.
  // The request actor rides the read's \`current_user:\` option (a nil actor falls
  // back to the ambient principal), as a principal-filtered state read does.
  const listOpts = streamScoped
    ? ["current_user: current_user", skipFiltersOption(f)].filter(Boolean).join(", ")
    : "";
  const listCall = `list(${listOpts})`;
  const actorParam = streamScoped ? ["current_user \\\\ nil"] : [];
  const fnName = snake(f.name);
  const argNames = f.params.map((p) => elixirLocal(p.name));
  const single = isSingleReturn(f.returnType);
  const ctx: RenderCtx = { thisName: "a", contextModule: aggModule };
  const pred = f.filter
    ? renderExpr(f.filter, ctx)
    : f.params
        .map((p) => `a.${snake(p.name)} == ${escapeElixirIdent(snake(p.name))}`)
        .join(" and ");
  // A filterless, param-less find (`find pick(): X`) has no predicate at all:
  // match every folded row rather than emitting `fn a ->  end` (a syntax
  // error) or `fn a -> true end` (an unused-variable warning, fatal under
  // `--warnings-as-errors`).
  const filterAll = pred ? `Enum.filter(all, fn a -> ${pred} end)` : "all";
  if (pagedReturn(f.returnType)) {
    // Same whitelist the relational/document builders order by; the folded
    // aggregate is a struct, so a whitelisted property reads off it directly
    // and anything else falls back to the stable `id` order.
    const sortArms = sortableFields(agg)
      .filter((wf) => wf !== "id")
      .map((wf) => `            "${wf}" -> Map.get(a, :${snake(wf)})`)
      .join("\n");
    const argList = [
      ...argNames,
      `page \\\\ ${PAGED_DEFAULT_PAGE}`,
      `page_size \\\\ ${PAGED_DEFAULT_PAGE_SIZE}`,
      `sort \\\\ "id"`,
      `dir \\\\ "asc"`,
      ...actorParam,
    ].join(", ");
    return `  def ${fnName}(${argList}) do
    {:ok, all} = ${listCall}
    matched = ${filterAll}

    total = length(matched)
    offset = (page - 1) * page_size

    sorted =
      ${elixirPagedSort(
        "matched",
        elixirRuntimeKeySort(
          "matched",
          `fn a ->
          case sort do
${sortArms}${sortArms ? "\n" : ""}            _ -> a.id
          end
        end`,
          "dir",
        ),
        sortableFields(agg),
        (defaultSortOrder(f.defaultSort) ?? []).map((t) => ({
          key: `fn a -> Map.get(a, :${snake(t.field)}) end`,
          desc: t.direction === "desc",
        })),
      )}

    {:ok,
     %{
       items: Enum.slice(sorted, offset, page_size),
       page: page,
       pageSize: page_size,
       total: total,
       totalPages: if(page_size > 0, do: ceil(total / page_size), else: 0)
     }}
  end`;
  }
  const reduce = single
    ? pred
      ? `{:ok, Enum.find(all, fn a -> ${pred} end)}`
      : "{:ok, List.first(all)}"
    : `{:ok, ${filterAll}}`;
  return `  def ${fnName}(${[...argNames, ...actorParam].join(", ")}) do
    {:ok, all} = ${listCall}
    ${reduce}
  end`;
}

function isSingleReturn(t: TypeIR): boolean {
  if (t.kind === "optional" && t.inner.kind === "entity") return true;
  return t.kind === "entity";
}

// ---------------------------------------------------------------------------
// Context-module block + controller for an ES aggregate.
// ---------------------------------------------------------------------------

const CRUD_OP_NAMES = new Set(["create", "update", "delete", "destroy", "list", "get"]);

/** The context-module block for one ES aggregate: create / get / list +
 *  one command runner per public non-CRUD operation + in-memory find
 *  delegates.  Mirrors the read function names the controllers/state path
 *  use (`create_<agg>` / `get_<agg>` / `list_<agg>s` / `<op>_<agg>`). */
export function renderEsContextBlock(
  appModule: string,
  ctxModule: string,
  ctx: BoundedContextIR,
  agg: AggregateIR,
  finds: FindIR[],
): string {
  const aggPascal = upperFirst(agg.name);
  const aggSnake = snake(agg.name);
  const facadeMod = `${appModule}.${ctxModule}`;
  const aggModule = `${facadeMod}.${aggPascal}`;
  const repoMod = `${aggModule}Repository`;
  const foldMod = `${aggModule}Fold`;
  const eventsModule = `${areaNamespace(facadeMod, "events")}`;

  const create = agg.creates?.[0];
  const createFn = create
    ? renderCommandRunner({
        kind: "create",
        op: create,
        agg,
        aggName: agg.name,
        aggSnake,
        aggModule,
        repoMod,
        foldMod,
        eventsModule,
      })
    : `  def create_${aggSnake}(_attrs), do: {:error, :not_constructible}`;

  const opFns = agg.operations
    .filter((op) => op.visibility === "public" && !CRUD_OP_NAMES.has(op.name))
    .map((op) =>
      renderCommandRunner({
        kind: "operation",
        op,
        agg,
        aggName: agg.name,
        aggSnake,
        aggModule,
        repoMod,
        foldMod,
        eventsModule,
      }),
    );

  const findLines = finds
    .filter((f) => f.name !== "all")
    .map((f) => {
      // Mirrors the non-ES delegate (`context-emit.ts`): a `paged` find carries
      // the carrier's `page`/`page_size`/`sort`/`dir` arity, which is the arity
      // the controller's paged action calls through.
      const pageArgs = pagedReturn(f.returnType)
        ? [
            `page \\\\ ${PAGED_DEFAULT_PAGE}`,
            `page_size \\\\ ${PAGED_DEFAULT_PAGE_SIZE}`,
            `sort \\\\ "id"`,
            `dir \\\\ "asc"`,
          ]
        : [];
      const actorArg = isTenantScopedStream(agg) ? ["current_user \\\\ nil"] : [];
      const args = [...f.params.map((p) => elixirLocal(p.name)), ...pageArgs, ...actorArg].join(
        ", ",
      );
      return `  defdelegate ${contextFindFn(ctx, f.name, agg.name)}(${args}), to: ${repoMod}, as: :${repositoryReadFn(ctx, agg.name, f.name)}`;
    });

  return `  # ${aggPascal} (event-sourced)
${createFn}
  defdelegate get_${aggSnake}(id), to: ${repoMod}, as: :find_by_id
  defdelegate list_${aggSnake}s(), to: ${repoMod}, as: :list
${findLines.length > 0 ? `${findLines.join("\n")}\n` : ""}${opFns.length > 0 ? `\n${opFns.join("\n\n")}\n` : ""}`;
}

// ---------------------------------------------------------------------------
// Controller for an ES aggregate — index/show/create + per-op member actions.
// Diverges from the state controller in two ways: no generic update/delete
// (operations are the only mutations), and command errors are atoms
// (`:precondition_failed` → 422, `:forbidden` → 403) rather than changesets.
// ---------------------------------------------------------------------------

export function renderEsController(
  appModule: string,
  api: string,
  ctxName: string,
  agg: AggregateIR,
  ctx: BoundedContextIR,
  uses: ElixirHelperUses,
): string {
  const aggPascal = upperFirst(agg.name);
  const aggSnake = snake(agg.name);
  const facadeMod = `${appModule}.${ctxName}`;
  // Fully qualified when `alias <App>.<Ctx>` would shadow the app module.
  const ctxModule = contextCallRef(appModule, ctxName);
  // `GET /<plural>/<find>` actions — event-sourced finds run load-all + filter.
  const findActions = renderPageParamHelper(agg, ctx);
  // The list and by-id reads' authorization gate — the aggregate's
  // `policy { read T requires … }` (`read-gates.ts`).  403 BEFORE the load,
  // with the same carrier + `detail` label the relational controller
  // (`api-emit.ts`) renders.
  const repo = (ctx.repositories ?? []).find((r) => r.aggregateName === agg.name);
  const gatedReadAction = (head: string, body: string, find: FindIR | undefined): string => {
    const gate = effectiveGate(ladderPredicates(findLadder(find))[0]);
    if (!gate) return `${head}\n${body}\n  end`;
    const cuBind = exprUsesCurrentUser(gate)
      ? "    current_user = Map.get(conn.assigns, :current_user)\n"
      : "";
    return `${head}
${cuBind}    if not (${renderGateCondition(gate, (g) => renderExpr(g, { thisName: "record", contextModule: facadeMod }))}) do
      ${denialResponse(
        "forbidden",
        JSON.stringify(`Forbidden: find ${find!.name}`),
        denialOverrides(ctx),
        `${webPlatformModule(`${appModule}Web`, "ProblemDetails")}`,
      )}
    else
${body}
    end
  end`;
  };

  // RS-13 — the 201 body is the ID ENVELOPE, not the serialized aggregate; see
  // the matching note in api-emit.ts.  The event-sourced controller shares the
  // divergence (and the fix) with the relational one.
  // Same principal pass-through as the operation actions below (F10): a
  // `create` whose guard reads `currentUser.<claim>` gets the parameter, and
  // must therefore also be HANDED it — the default `nil` would compile and
  // then deny every create at runtime on `nil.<claim>`.
  const createOp = (agg.creates ?? [])[0];
  const esCreateActor = createOp !== undefined && opUsesCurrentUser(createOp);
  const create =
    (agg.creates ?? []).length > 0
      ? `
  def create(conn, params) do
${esCreateActor ? "    current_user = Map.get(conn.assigns, :current_user)\n" : ""}    create_result(conn, ${ctxModule}.create_${aggSnake}(params${esCreateActor ? ", current_user" : ""}))
  end

  def create_result(conn, {:ok, record}) do
    conn
    |> put_status(201)
    |> json(%{"id" => record.id})
  end

  def create_result(conn, {:error, reason}), do: command_error(conn, reason)
`
      : "";

  const publicOps = agg.operations.filter(
    (op) => op.visibility === "public" && !CRUD_OP_NAMES.has(op.name),
  );
  const opActions = publicOps
    .map((op) => {
      const opSnake = snake(op.name);
      // The command result flows through a public `<op>_<agg>_result/2` rather
      // than a second `with`-clause + `else` arm: a guard-free op body infers
      // `{:ok, _}`-only, which would make the `{:error, reason}` else arm
      // "never match" under Elixir 1.18's --warnings-as-errors.  A public fn
      // keeps both arms at their full clause domain.
      const opResultFn = `${opSnake}_${aggSnake}_result`;
      // Pass the principal when the command reads it — the controller half of
      // F10.  Emitting the parameter without passing it would compile (the arg
      // defaults to nil) and then deny every request at runtime on `nil.role`,
      // which is worse than the compile error it replaced.
      const esOpActor = opUsesCurrentUser(op);
      const esCuBind = esOpActor ? "    current_user = Map.get(conn.assigns, :current_user)\n" : "";
      const esCallActor = esOpActor ? ", current_user" : "";
      return `
  def ${elixirOpAction(op.name)}(conn, %{"id" => id} = params) do
${esCuBind}    attrs = Map.drop(params, ["id"])

    with {:ok, record} <- ${ctxModule}.get_${aggSnake}(id) do
      ${opResultFn}(conn, ${ctxModule}.${opSnake}_${aggSnake}(record, attrs${esCallActor}))
    else
      {:error, :not_found} ->
        ProblemDetails.not_found_response(conn, "${aggPascal}", id)
    end
  end

  def ${opResultFn}(conn, {:ok, _updated}), do: send_resp(conn, 204, "")

  def ${opResultFn}(conn, {:error, reason}), do: command_error(conn, reason)`;
    })
    .join("\n");

  // `command_error/2` is only referenced from the create / operation error
  // branches — emit it only when one of those exists, else it's an unused
  // private function (fails `--warnings-as-errors`).
  const hasCommands = (agg.creates ?? []).length > 0 || publicOps.length > 0;
  // A `when`-gated operation short-circuits to `{:error, :disallowed}` → 409
  // Conflict (parity with the relational/Hono/​.NET/​Java/​Python state gate).  Only
  // emit the clause when some command carries a `when`, so it never shadows the
  // catch-all as dead code.
  const hasWhenGate = publicOps.some((op) => op.when !== undefined);
  const esOverrides = denialOverrides(ctx);
  const disallowedClause = hasWhenGate
    ? `  defp command_error(conn, {:disallowed, detail}) do
    ${denialResponse("disallowed", "detail", esOverrides)}
  end

`
    : "";
  // A precondition over an operation's own params answers the wire-validation
  // 422, its `errors[]` naming the param; only emitted when some operation
  // carries one, so it never shadows the catch-all as dead code.
  const wireDenialClause = publicOps.some(opHasWireDenial)
    ? `  defp command_error(conn, {:validation_failed, errors}) do
    ${wireValidationResponse()}
  end

`
    : "";
  const commandError = hasCommands
    ? `
${disallowedClause}${wireDenialClause}  defp command_error(conn, {:forbidden, detail}) do
    ${denialResponse("forbidden", "detail", esOverrides)}
  end

  # A tripped precondition names the predicate that failed, matching
  # node/dotnet/java/python byte-for-byte.  The catch-all below stays for an
  # untagged reason (a raise the domain core didn't type).
  defp command_error(conn, {:precondition_failed, detail}) do
    ${denialResponse("precondition", "detail", esOverrides)}
  end

  # A concurrent append lost the (stream_id, version) race — the append-only PK
  # rejected the duplicate (unique_violation, 23505), which the repository
  # rescued to {:error, :conflict}.  Map to the distinct 409 conflict responder
  # (parity with the \`versioned\` capability's stale-write → 409).
  defp command_error(conn, :conflict) do
    ProblemDetails.conflict_response(conn, "${agg.name}", conn.path_params["id"])
  end

  defp command_error(conn, _reason) do
    ${denialResponse("precondition", '"A precondition failed"', esOverrides)}
  end
`
    : "";

  // Shared error-variant responder — emitted iff a rendered section actually
  // CALLS it (usage-derived, like api-emit's: a declarative predicate drifts
  // from the render sites; the assembled sections cannot — CLAUDE.md: derive,
  // don't stamp).
  const problemVariant = [findActions, opActions, commandError].some((s) =>
    s.includes("problem_variant("),
  )
    ? `\n${renderProblemVariantHelper()}\n`
    : "";

  // §14: serialize the folded struct from the enriched `wireShape` (camelCase
  // keys, matching the relational REST path + every other backend) instead of a
  // raw `Map.from_struct` dump (snake_case).  The ES struct's fields are exactly
  // `snake(wireShape.name)` (`structFields`), so `renderWireSerialize`'s
  // `record.<snake>` reads line up.
  //
  // A reference collection (`X id[]`) rides the SAME projection here as on the
  // relational path — `renderWireSerialize` emits `__ref_ids(record.<field>)`
  // for it — but the two backends hold different values in that field, so the
  // helper differs.  Relationally the field is a loaded `many_to_many` assoc
  // (a list of target STRUCTS, possibly `%Ecto.Association.NotLoaded{}`), so
  // `api-emit`'s helper maps `& &1.id`.  An ES aggregate has no assoc at all:
  // the applier fold appends the id VALUE (`crewIds += e.sailor`), so the field
  // is already the id list the wire wants and the helper is the identity.
  // Emitting the relational helper here would crash (`&1.id` on a binary);
  // emitting neither is what kept these aggregates on the snake-cased raw dump.
  const wire = renderWireSerialize(agg, ctx, { contextModule: facadeMod });
  // Gated on the rendered text CALLING it, not on `hasRefColls`: the API-read
  // projection drops `access: internal`/`secret` fields, so a declared ref
  // collection may never reach the wire map — and an unreferenced private
  // helper fails `mix compile --warnings-as-errors`.
  const refIdsHelper = [wire.serialize, ...wire.helpers].some((t) => t.includes("__ref_ids("))
    ? [
        "  # An ES aggregate's `X id[]` field is folded IN MEMORY from the event",
        "  # stream, so it already holds the id list (no Ecto association to load).",
        "  defp __ref_ids(ids) when is_list(ids), do: ids",
        "  defp __ref_ids(_), do: []",
      ].join("\n")
    : "";
  const serializeBlock = [wire.serialize, ...wire.helpers, refIdsHelper]
    .filter((s) => s !== "")
    .join("\n\n");

  return `# Auto-generated.
defmodule ${apiModule(`${appModule}Web`, api, `${aggPascal}Controller`)} do
  use ${appModule}Web, :controller
${contextAliasLine(appModule, ctxName)}  alias ${webPlatformModule(`${appModule}Web`, "ProblemDetails")}

${renderPathIdCastPlug()}
${renderRequiredParamsPlug(new Map(publicOps.map((op) => [snake(op.name), requiredWireParams(op.params)])))}${renderStrictParamsPlug(new Map(publicOps.map((op) => [snake(op.name), strictIngressFields(op.params)])), uses)}
${gatedReadAction(
  `  def index(conn, _params) do`,
  `    with {:ok, records} <- ${ctxModule}.list_${aggSnake}s() do
      json(conn, Enum.map(records, &serialize/1))
    end`,
  listReadFind(repo),
)}

${gatedReadAction(
  `  def show(conn, %{"id" => id}) do`,
  `    case ${ctxModule}.get_${aggSnake}(id) do
      {:ok, record} ->
        json(conn, serialize(record))

      {:error, :not_found} ->
        ProblemDetails.not_found_response(conn, "${aggPascal}", id)
    end`,
  byIdRouteFind(repo),
)}
${findActions}
${create}${opActions}
${commandError}${problemVariant}
${serializeBlock}
end
`;
}

interface CommandCtx {
  kind: "create" | "operation";
  op: OperationIR;
  /** The aggregate whose invariants the folded state is checked against. */
  agg: AggregateIR;
  /** The aggregate's DECLARED name — used verbatim in the `when`-gate denial
   *  message so it reads identically to the other four backends (RS-17). */
  aggName: string;
  aggSnake: string;
  aggModule: string;
  repoMod: string;
  foldMod: string;
  eventsModule: string;
}

/** A command runner — reads params, evaluates guards, builds the emitted
 *  events, appends them, and returns the folded state.  Create generates the
 *  new id; an operation receives the (already folded) aggregate. */
function renderCommandRunner(c: CommandCtx): string {
  const opSnake = snake(c.op.name);
  const fnName = c.kind === "create" ? `create_${c.aggSnake}` : `${opSnake}_${c.aggSnake}`;

  const idExpr = c.kind === "create" ? "id" : "state.id";
  const exprCtx: RenderCtx = {
    thisName: "state",
    contextModule: c.aggModule.split(".").slice(0, -1).join("."),
    ...(c.kind === "create" ? { idLocal: "id" } : {}),
  };

  // Param reads — the JSON body key is the param name as authored (camelCase
  // by DSL convention, matching the cross-backend wire); the Elixir local is
  // its snake form.
  const paramReads = c.op.params.map(
    (p) => `    ${elixirLocal(p.name)} = Map.get(attrs, ${JSON.stringify(p.name)})`,
  );
  if (c.kind === "create") paramReads.push("    id = UUIDv7.generate()");

  // with-clauses: guards + the `events` binding + the append.
  const clauses: string[] = [];
  // The `when` canCommand state gate (criterion.md use site 2) evaluates against
  // the already-folded `state` BEFORE the command emits — a false predicate
  // short-circuits the `with` to `{:error, {:disallowed, msg}}` → 409
  // (`command_error`), the message naming the op + aggregate (RS-17).
  // Only an operation carries `when` (a create has no prior state to gate on).
  if (c.kind === "operation" && c.op.when) {
    clauses.push(
      `:ok <- ensure(${renderExpr(c.op.when, exprCtx)}, ${disallowedTerm(c.aggName, c.op)})`,
    );
  }
  // The statements of one straight-line path, sorted the way an ES command
  // reads them: guards gate, `let`s bind, `emit`s become the event list.  The
  // ES command discipline refuses mutation (`assign` / `add` / `remove`) and
  // impure `call`s, so nothing else carries an effect here.  An `if` reaching
  // this sort decides nothing per path (its branches hold no guard and no
  // `emit` — `op-tree.ts` splits every one that does), so it renders nothing.
  // A messaged precondition the request cannot check (it reads the folded
  // state) answers the domain floor WITH its `errors[]` entry — the coded map
  // the relational operation path and the ES invariants carry, and what the
  // other four backends send.
  const params = new Set(c.op.params.map((p) => p.name));
  //
  // An operation's guard renders exactly as the relational operation's does,
  // so a precondition over its own params answers the wire-validation 422 with
  // its `errors[]` entry.  A create's controller has no wire-validation arm, so
  // its wire-rung guard keeps the domain floor.
  const guardClauses = (s: Extract<StmtIR, { kind: "precondition" | "requires" }>): string[] =>
    opGuardEnsureClauses(
      s,
      c.kind === "operation" || !deniesAtWire(s, params) ? params : undefined,
      (e) => renderExpr(e, exprCtx),
    );
  const letLine = (s: Extract<StmtIR, { kind: "let" }>): string =>
    `    ${escapeElixirIdent(snake(s.name))} = ${renderExpr(s.expr, exprCtx)}`;
  const sortPath = (stmts: readonly StmtIR[]) => {
    const guards: string[] = [];
    const lets: string[] = [];
    const eventStructs: string[] = [];
    for (const s of stmts) {
      switch (s.kind) {
        case "precondition":
        case "requires":
          guards.push(...guardClauses(s));
          break;
        case "let":
          lets.push(letLine(s));
          break;
        case "emit": {
          const fields = s.fields
            .map((f) => `${snake(f.name)}: ${renderExpr(f.value, exprCtx)}`)
            .join(", ");
          eventStructs.push(`%${c.eventsModule}.${upperFirst(s.eventName)}{${fields}}`);
          break;
        }
        case "variant-match":
          // Refused at phase ⑦ by `loom.elixir-match-stmt-unsupported#event-sourced`.
          throw new Error(
            "platform: elixir — a statement 'match' reached the event-sourced command emitter; " +
              "it is refused at validation (loom.elixir-match-stmt-unsupported).",
          );
        case "call":
        case "expression":
        case "return":
          // Refused at phase ⑦ by
          // `loom.target-unsupported#event-sourced-command-statement`: the
          // runner appends events only, so the statement has nowhere to go.
          throw new Error(
            `platform: elixir — a '${s.kind}' statement reached the event-sourced command emitter; ` +
              "it is refused at validation (loom.target-unsupported).",
          );
        case "if":
          // Split into one runner tail per path by `renderOpTree`; each leaf
          // path comes back through here without its `if`.
          break;
        case "assign":
        case "add":
        case "remove":
          // Refused by the event-sourcing discipline
          // (`loom.event-sourced-direct-mutation`).
          break;
        case "append":
          // Phase ⑦ refuses an `observe` member on this target.
          throw new Error(
            "internal: an `append` statement reached a frozen emitter; phase ⑦ refuses `observe` on this target",
          );
        case "for-each":
          // Phase ⑦ refuses a `for` in an operation on this target.
          throw new Error("internal: a `for` in an operation reached a frozen emitter");
        default: {
          const _exhaustive: never = s;
          void _exhaustive;
        }
      }
    }
    return { guards, lets, eventStructs };
  };

  // The returned state carries the stream version the append moves it to, so
  // the same handle can be saved again (an operation's fold starts from the
  // handle's own version; a create's `from_events` counts its events).
  const fold =
    c.kind === "create"
      ? `${c.foldMod}.from_events(id, events)`
      : `Enum.reduce(events, %{state | __stream_version__: state.__stream_version__ + length(events)}, fn ev, acc -> ${c.foldMod}.apply_event(acc, ev) end)`;
  // Expected-version append (M-T6.98): the version THIS handle was folded to —
  // 0 for a fresh stream — not a `max(version)` re-read at append time, which
  // let a handle loaded before another append keep a decision taken on its
  // stale fold.
  const expectedVersion = c.kind === "create" ? "0" : "state.__stream_version__";
  // The aggregate's invariants are asserted on the FOLDED state, before the
  // append: a command whose events would leave the aggregate invalid is refused
  // and nothing reaches the log.  With no invariant the fold stays after the
  // append, so such a runner's output does not change.
  const invariants = esInvariantChecks(c.agg, { ...exprCtx, thisName: "folded" });
  const newState = invariants.length > 0 ? "folded" : fold;
  /** The `events = […]` binding, the fold + invariant checks and the append —
   *  the tail every path ends in. */
  const appendClauses = (eventStructs: readonly string[]): string[] => [
    `events = [${eventStructs.join(", ")}]`,
    ...(invariants.length > 0
      ? [
          `folded = ${fold}`,
          ...invariants.map((inv) => `:ok <- ensure(${inv.predicate}, ${inv.term})`),
        ]
      : []),
    // A tenant-scoped stream passes the loaded state (nil on create) so the
    // append stamps or copies the stream's tenant.
    `:ok <- ${c.repoMod}.append(${idExpr}, ${expectedVersion}, events${
      isTenantScopedStream(c.agg) ? `, ${c.kind === "create" ? "nil" : "state"}` : ""
    })`,
  ];
  const withBlock = (clauses: readonly string[], body: readonly string[]): string[] => [
    `    with ${clauses.join(",\n         ")} do`,
    ...body,
    "    end",
  ];

  let preamble: string;
  let bodyLines: string[];
  if (!isOpTree(c.op.statements)) {
    const path = sortPath(c.op.statements);
    clauses.push(...path.guards, ...appendClauses(path.eventStructs));
    preamble = [...paramReads, ...path.lets].join("\n");
    bodyLines = withBlock(clauses, [`      {:ok, ${newState}}`]);
  } else {
    // A command whose `if` decides which events to emit, or which guard to
    // check, renders one complete runner tail per path (`op-tree.ts`).
    // Every `let` binds ahead of the guards that may read it, as in the linear
    // runner: the top-level ones in the preamble, a branch's own at the head
    // of its branch.
    const root = sortPath(c.op.statements);
    const rootLets = new Set(c.op.statements.filter((s) => s.kind === "let"));
    const ownLets = (stmts: readonly StmtIR[]): string[] =>
      stmts.flatMap((s) => (s.kind === "let" && !rootLets.has(s) ? [letLine(s)] : []));
    const tree = renderOpTree(c.op.statements, {
      renderStmt: () => "",
      renderCond: (e) => renderExpr(e, exprCtx),
      guardClauses: (guards) => guards.flatMap(guardClauses),
      leadLines: ownLets,
      renderLeaf: (path) =>
        withBlock(appendClauses(sortPath(path).eventStructs), [`      {:ok, ${newState}}`]),
    }).filter((l) => l !== "");
    clauses.push(...root.guards);
    preamble = [...paramReads, ...root.lets].join("\n");
    bodyLines =
      clauses.length > 0
        ? withBlock(
            clauses,
            tree.map((l) => (l === "" ? l : `  ${l}`)),
          )
        : tree;
  }

  // `attrs` is only read when the command has params (via `Map.get(attrs, …)`);
  // a param-less command (e.g. `create open()` / `operation close()`) leaves it
  // unused, which fails `--warnings-as-errors` — bind `_attrs` there.
  const attrsArg = c.op.params.length > 0 ? "attrs" : "_attrs";
  // A `requires currentUser.…` guard renders `current_user.<claim>` into the
  // `with` chain, so the function must BIND it — same `current_user \\ nil`
  // trailing arg the relational (`context-emit.ts`) and document paths take.
  // Without it the emitted module failed `undefined variable "current_user"`
  // on the crossing `versioned` x `eventLog` x `requires` (pairwise F10): the
  // ES command emitter was the one command path that never grew the parameter.
  const actorArg = opUsesCurrentUser(c.op) ? ", current_user \\\\ nil" : "";
  const head =
    c.kind === "create"
      ? `  def ${fnName}(${attrsArg}${actorArg}) do`
      : `  def ${fnName}(%${c.aggModule}{} = state, ${attrsArg}${actorArg}) do`;

  return `${head}
${preamble}${preamble ? "\n" : ""}${bodyLines.join("\n")}
  end`;
}
