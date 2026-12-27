// ---------------------------------------------------------------------------
// Per-aggregate DataSource resolution.
//
// Each system declares `dataSource X { for: <ctx>, kind: <state |
// eventLog | cache>, use: <storage>, … }`.  The
// emit-time question is: given an aggregate, WHICH dataSource binding
// carries its per-(context, kind) config (schema, tablePrefix, ttl,
// isolationLevel, readonly)?
//
// Rule:
//   - `stateBased`  aggregate → matching dataSource with `kind: state`
//   - `eventSourced` aggregate → matching dataSource with `kind: eventLog`
//   - aggregate without an explicit persistenceStrategy defaults to
//     `stateBased`.
//
// Returns `undefined` when no matching dataSource exists — the caller
// emits its existing default-shaped output (no schema, no prefix, …)
// so byte-identical behaviour holds for systems that haven't added
// any dataSource declarations.
// ---------------------------------------------------------------------------

import { snake } from "../../util/naming.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DataSourceIR,
  DataSourceKind,
  DeclaredSystemIR,
  EnrichedAggregateIR,
  IsolationLevel,
  ManualIndexIR,
  SavingShape,
  WorkflowIR,
} from "../types/loom-ir.js";
import type { OriginRef } from "../types/origin.js";

/** The dataSource kind an aggregate's truth kind reads from.  Identity:
 *  `persistedAs: …` values are the `kind` names (default `state`). */
export function dataSourceKindForAggregate(agg: EnrichedAggregateIR): DataSourceKind {
  return agg.persistedAs ?? "state";
}

/** True when the aggregate's primary truth is its event stream
 *  (`persistedAs: eventLog`).  Parallel to {@link dataSourceKindForAggregate}
 *  (the `state` default means anything not `eventLog` is stateful) but takes a
 *  bare `AggregateIR` so backend index gates can call it before enrichment.
 *
 *  The append-only `<agg>_events` `(stream_id, version)` PRIMARY KEY IS that
 *  aggregate's optimistic-concurrency control: two concurrent `save`s that both
 *  read `max(version)=N` and both insert `version=N+1` race, and the loser hits
 *  a Postgres unique-violation (SQLSTATE 23505).  Each backend maps that to
 *  409 Conflict — the event-sourced sibling of the `versioned` capability's
 *  guarded write (`aggregateIsVersioned`), so `hasVersioned || hasEventSourced`
 *  is the widened gate for the shared `ConcurrencyError` + 409 machinery. */
export function aggregateIsEventSourced(agg: AggregateIR): boolean {
  return agg.persistedAs === "eventLog";
}

/** Find the dataSource binding for an aggregate within its bounded
 *  context.  Returns `undefined` when:
 *    - the aggregate doesn't belong to the passed context, OR
 *    - no dataSource matches the (context, kind) pair.
 *
 *  Pure — does not consult the registry or any caches; the lookup is
 *  a single linear scan over `sys.dataSources`. */
export function resolveDataSourceForAggregate(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  sys: DeclaredSystemIR,
): DataSourceIR | undefined {
  // Guard: the aggregate must actually belong to the passed context.
  // The orchestrator threads (agg, ctx) pairs from its own loop, but
  // we keep the guard so callers from elsewhere (validators,
  // upcoming style-adapter rewires) stay correct.
  if (!ctx.aggregates.some((a) => a.name === agg.name)) return undefined;
  const kind = dataSourceKindForAggregate(agg);
  return sys.dataSources.find((d) => d.contextName === ctx.name && d.kind === kind);
}

/** Per-aggregate dataSource config after implicit defaults are folded
 *  in.  Returned by {@link resolveDataSourceConfig}; this is what every
 *  backend emitter (EF Core ToTable, Drizzle pgSchema, Ecto
 *  schema-prefix) should consume — not the raw `DataSourceIR`.
 *
 *  The defaulting rule that matters:
 *    - `schema:` omitted → defaults to `snake(context.name)`.  A
 *      bounded context lands in its own Postgres schema by default;
 *      explicit `schema: "..."` overrides for legacy-database mapping. */
export interface ResolvedDataSource {
  name: string;
  kind: DataSourceKind;
  /** Effective Postgres schema — never `undefined` when this
   *  configuration is returned at all.  Either the DSL `schema:` value
   *  verbatim, or `snake(context.name)` when DSL omitted it. */
  schema: string;
  tablePrefix?: string;
  /** The binding's manual `index: [...]` entries — the migration creates each,
   *  so an ORM schema that declares indexes declares them too. */
  manualIndexes?: readonly ManualIndexIR[];
}

/** Resolve the aggregate's dataSource and fold in implicit defaults.
 *  Returns `undefined` when no dataSource matches the (context, kind)
 *  pair — emitters fall back to their pre-dataSource default shape
 *  (no schema qualifier).  When a binding exists, `.schema` is always
 *  populated: either from DSL or defaulted to the snake-cased context
 *  name. */
export function resolveDataSourceConfig(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  sys: DeclaredSystemIR,
): ResolvedDataSource | undefined {
  const ds = resolveDataSourceForAggregate(agg, ctx, sys);
  if (!ds) return undefined;
  return {
    name: ds.name,
    kind: ds.kind,
    schema: ds.schema ?? snake(ctx.name),
    tablePrefix: ds.tablePrefix,
    manualIndexes: ds.manualIndexes,
  };
}

/** The Postgres schema a bounded context's tables land in — the schema
 *  its aggregate tables already use, so context-owned tables that aren't
 *  tied to a single aggregate (a workflow's saga correlation-state /
 *  event-log table) sit beside them instead of leaking to `public`.
 *
 *  Resolution mirrors {@link resolveDataSourceConfig}: prefer the
 *  `state`-kind dataSource for the context, else any dataSource for it;
 *  `schema:` from the DSL wins, otherwise the `snake(ctx.name)` default —
 *  also for a context no dataSource binds (one with workflows or
 *  projections but no aggregate), so every table a context owns carries its
 *  schema and belongs to the context's migration chain.
 *
 *  Shared by the migrations builder and every backend's schema emitter so
 *  the migration DDL and each ORM mapping agree on the qualifier (a
 *  divergence here is a boot break, not a compile error). */
export function resolveContextSchema(ctx: BoundedContextIR, sys: DeclaredSystemIR): string {
  const forCtx = sys.dataSources.filter((d) => d.contextName === ctx.name);
  const ds = forCtx.find((d) => d.kind === "state") ?? forCtx[0];
  return ds?.schema ?? snake(ctx.name);
}

/** Effective saving shape for an aggregate's primary read model: the shape its
 *  `kind: state` binding names for it (the lowerer folds the binding's
 *  `shape: { Agg: … }` entry onto `savingShape`), else `relational`.
 *
 *  Pure.  `resolved` is the aggregate's resolved binding (or `undefined`
 *  when none is declared); the layout is already on the aggregate, so it is
 *  accepted only so call sites keep passing the binding they resolved. */
export function effectiveSavingShape(
  agg: EnrichedAggregateIR,
  _resolved?: Pick<ResolvedDataSource, "name">,
): SavingShape {
  return agg.savingShape ?? "relational";
}

/** Where a layout-caused diagnostic about `agg` points: the binding that wrote
 *  the aggregate's `shape:` (or `inheritanceUsing:`) entry, else `fallback` (no
 *  binding named it, so the cause is the default). */
export function layoutOrigin<T>(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  sys: DeclaredSystemIR,
  clause: "shape" | "inheritanceUsing",
  fallback: T,
): OriginRef | T {
  const ds = resolveDataSourceForAggregate(agg as EnrichedAggregateIR, ctx, sys);
  const written = clause === "shape" ? ds?.shapes : ds?.inheritanceLayouts;
  return (written && agg.name in written ? ds?.origin : undefined) ?? fallback;
}

/** Convenience predicate — true when the effective shape is the opaque
 *  whole-aggregate JSON document (`shape: document`, Marten-style).
 *  Kept as a thin derivation over {@link effectiveSavingShape} so the
 *  existing document-emit call sites read naturally. */
export function isDocumentShaped(
  agg: EnrichedAggregateIR,
  resolved?: Pick<ResolvedDataSource, "name">,
): boolean {
  return effectiveSavingShape(agg, resolved) === "document";
}

/** Convenience predicate — true when the effective shape is the queryable
 *  root row whose containments / reference-collections fold into JSONB
 *  columns (`shape: embedded`).  Thin derivation over
 *  {@link effectiveSavingShape}, mirroring {@link isDocumentShaped}. */
export function isEmbeddedShaped(
  agg: EnrichedAggregateIR,
  resolved?: Pick<ResolvedDataSource, "name">,
): boolean {
  return effectiveSavingShape(agg, resolved) === "embedded";
}

/** Resolve the effective transaction isolation level for a workflow.
 *
 *  The DSL has two surfaces that can set isolation:
 *    1. `workflow W transactional: <level>` — per-workflow override
 *    2. `dataSource X { for: ctx, kind: state, isolationLevel: <level> }`
 *       — per-context default for any transactional workflow in `ctx`
 *
 *  Resolution:
 *    - Workflow-level wins outright.
 *    - Otherwise, the state-kind dataSource for the workflow's context
 *      provides the default.
 *    - Otherwise, undefined — backend opens a transaction without an
 *      explicit level (connection default applies).
 *
 *  Only a `transactional` workflow pins a level; callers gate on
 *  `wf.transactional` themselves (`bodyIsolation`). */
export function resolveWorkflowIsolation(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  sys: Pick<DeclaredSystemIR, "dataSources">,
): IsolationLevel | undefined {
  return wf.isolation ?? stateIsolationLevel(ctx, sys);
}

/** The `isolationLevel:` of `ctx`'s state dataSource: the level of a
 *  `transactional` workflow or a command handler that names none. */
export function stateIsolationLevel(
  ctx: BoundedContextIR,
  sys: Pick<DeclaredSystemIR, "dataSources">,
): IsolationLevel | undefined {
  return sys.dataSources.find((d) => d.contextName === ctx.name && d.kind === "state")
    ?.isolationLevel;
}
