import { jsGlobal, tsImportSlot } from "../../../generator/_imports/ts.js";
import { numericKindOf } from "../../../generator/_numeric/codec.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { renderHonoLogCall } from "../../../generator/_obs/render-hono.js";
import {
  camelId,
  DOMAIN_NAMES,
  opProjection,
  tsProjectionFind,
  tsTableConst,
} from "../../../generator/_symbols/plan.js";
import {
  FILE_REF_ZOD,
  isNullishZod,
  nullishZod,
  tsIntegerRange,
} from "../../../generator/typescript/codec-spelling.js";
import {
  mikroBypassedFilters,
  whereToMikroFilter,
} from "../../../generator/typescript/emit/mikroorm.js";
import {
  hiddenKey,
  type PortSourceRead,
  readPortRef,
  rowsMethod,
  sourceMethod,
} from "../../../generator/typescript/emit/read-port.js";
import {
  authModule,
  barrel,
  NODE_MODULES,
  repositoryModule,
} from "../../../generator/typescript/layout.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import {
  isInstantWireType,
  RAW_INSTANT,
  renderRawInstantHelper,
} from "../../../generator/typescript/raw-row-wire.js";
import { renderTsExpr } from "../../../generator/typescript/render-expr.js";
import {
  DRIZZLE_INTRINSIC_SQL,
  drizzleScopeCall,
  drizzleScopeFnName,
  type FilterBypass,
  lowerToDrizzle,
} from "../../../generator/typescript/repository-find-predicate.js";
import {
  canonicalIsoExpr,
  wireProjectionValue,
} from "../../../generator/typescript/repository-wire-builder.js";
import { T, T as TS, TT } from "../../../generator/typescript/ts-symbols.js";
import { servesDerivedRoute } from "../../../ir/plan/derived-surface.js";
import {
  type GatheredSource,
  joinedMembers,
  maskCovers,
  type ProducerReadContract,
  producerReadContract,
} from "../../../ir/plan/gathered-read.js";
import { projectionQueryParams } from "../../../ir/plan/index.js";
import type { ReadMask } from "../../../ir/plan/mask-points.js";
import { projectionReadTakesCurrentUser } from "../../../ir/plan/read-principal.js";
import { queryProjectionRouteStatuses } from "../../../ir/plan/read-route-status.js";
import { rowScopeDiscriminator } from "../../../ir/plan/row-scope.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  ProjectionAggregateIR,
  ProjectionIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import {
  isQueryTimeProjection,
  queryProjectionUsesCurrentUser,
} from "../../../ir/types/loom-ir.js";
import { projectionSourceTable } from "../../../ir/util/inheritance.js";
import { joinReadFieldNames } from "../../../ir/util/join-read.js";
import {
  type AggregateSelect,
  aggregateCoercion,
  GROUP_KEY_TRANSFORM_INTRINSIC,
  type GroupKey,
  type GroupKeySelect,
  groupedAggregates,
  groupKeyOf,
  wholeTableAggregates,
} from "../../../ir/util/projection-aggregate.js";
import type { ProjectionColumn } from "../../../ir/util/projection-column.js";
import {
  aggregateArgColumn,
  flatColumnKey,
  sqlColumnName,
} from "../../../ir/util/projection-column.js";
import {
  collectReachableTypes,
  enumPool,
  valueObjectPool,
} from "../../../ir/util/reachable-types.js";
import { mapExprChildren, walkExprDeep } from "../../../ir/util/walk.js";
import {
  reasonPhrase,
  wireCode,
  wireFixedDetail,
  wireStatus,
  wireTitle,
} from "../../../ir/util/wire-policy.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { snake } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { requiredParam, wireToDomainExpr, zodFor } from "./routes-builder.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// Hono query-time projection routes emission (read-path-architecture.md
// rev.13, § "projection generalises").
//
// A QUERY-TIME projection (`from <Agg> [as a] where … join … select …`, no
// `on(e)` folds) is the always-current read model of the query-time projection
// read.  It reads live — the repository synthesises
// a parameterless `repo.<projName>()` find from the projection's `where`
// (repository-builder.ts), the route bulk-loads every `join` follow
// (`query.auxiliaries`) through the followed aggregate's repository, and
// projects each row through the `select` expressions (rewriting `X id` follows
// to the loaded-alias map).
//
// One file per context — `http/projections.ts` — mounted under `/projections`
// in `http/index.ts` (the folded projection
// read model keeps its own by-key route elsewhere).  Every backend emits the
// query-time projection read; node was the first.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The persistence-adapter seam (M-T6.23).
//
// Three of the four query-projection shapes read the SOURCE TABLE directly
// rather than through a repository — a whole-table aggregation, a grouped
// aggregation, and a raw-table (`from <Workflow>` / `from <Projection>`) source
// — because the whole point of an aggregation is that it pushes DOWN to SQL and
// materialises no rows.  Those three are the only adapter-divergent part:
//
//   drizzle   db.select({...}).from(schema.orders).where(<drizzle expr>)
//             …aggregates via drizzle's count()/sum(); rows come back keyed by
//             the select alias, numerics as strings.
//   mikroorm  db.createQueryBuilder(OrderRow, "o").select([raw("…")]).where(
//             <FilterQuery>) — the aggregate/grouping expressions are SQL
//             fragments, and the WHERE reuses `whereToMikroFilter` (the same
//             lowering every mikro find uses) rather than growing a second
//             predicate→SQL renderer.
//
// The FOURTH shape (repository-sourced: `repo.<projName>()` + `findManyByIds`
// joins + `toWire`) is adapter-neutral already — the mikro repository emitter
// synthesises the very same projection find (`synthProjectionFinds`), so those
// route bodies are byte-identical between adapters and are not part of the seam.
//
// All four are ported.  A FIFTH shape needs its mikro arm added in the SAME
// change as the emit: a fall-through here lands the drizzle branch's
// `db.select().from(schema.…)` in an EntityManager file with no `schema`
// import — a generate-then-broken-build, which is worse than an honest gate.
//
// One MikroORM constraint shapes the emission: a `raw()` fragment is
// SINGLE-USE per query ("Trying to modify a raw query fragment that was already
// used"), so a computed grouping key that appears in SELECT, GROUP BY and ORDER
// BY is emitted as three separate `raw()` calls of the same SQL text.
// ---------------------------------------------------------------------------

/** The internal-error text for a projection `where` that reached emission
 *  without lowering to Drizzle.  The IR validator rejects a non-queryable
 *  projection `where` (`loom.projection-where-not-queryable`, the twin of the
 *  find/retrieval gates), so this is unreachable from valid input — and it is a
 *  THROW rather than a silent `where: undefined` because dropping the filter
 *  would serve every row of the table from a route the author scoped. */
/** Resolves one aggregation argument to the physical column it names. */
type ColumnOf = (arg: ExprIR) => ProjectionColumn;

function unloweredWhere(projName: string): string {
  return (
    `internal: where-clause for projection '${projName}' could not lower to Drizzle, ` +
    "but the validator should have caught this. Please file a bug."
  );
}

/** The import line the mikroorm-only imports are spliced after. */
const DISPATCHER_IMPORT = `import { type DomainEventDispatcher } from "${barrel("events")}";`;

export function buildQueryProjectionsFile(
  ctx: EnrichedBoundedContextIR,
  /** `persistence: mikroorm` — read the direct-table shapes through the
   *  EntityManager's QueryBuilder instead of Drizzle (M-T6.23).  Default
   *  false keeps the Drizzle output byte-identical. */
  usingMikro = false,
  /** Each projection's gathered read (`gatheredRead`): the sources it reads,
   *  with the producer's read contract a read of each must apply. */
  readsOf: (p: ProjectionIR) => readonly GatheredSource[] = () => [],
  /** The database a projection's reads run on, on a deployable keeping state
   *  in several (`ownHandle`); absent with one. */
  databaseOf: (p: ProjectionIR) => string | undefined = () => undefined,
  /** Receives the query of each projection whose `from` source lives in another
   *  database: the producer's read port runs it (`emit/read-port.ts`). */
  portSources: PortSourceRead[] = [],
): string {
  const projections = (ctx.projections ?? []).filter(isQueryTimeProjection);
  if (projections.length === 0) return "";

  const enumValues = new Map(enumPool(ctx).map((e) => [e.name, e.values] as const));

  // Foreign aggregates touched: the query source (for its repo + Response) and
  // every `join` follow target (for its repo).  A WORKFLOW source reads the
  // saga-state table directly, and a PROJECTION source reads the folded
  // `<Proj>Row` read-model table directly — both without a repository, so
  // neither contributes here.
  const sourceAggs = new Set<string>();
  const followAggs = new Set<string>();

  // A read through another context's port names nothing of that context here.
  const ported = (p: ProjectionIR, role: GatheredSource["role"], aggregate: string): boolean =>
    readsOf(p).some(
      (s) => s.role === role && s.aggregate.name === aggregate && s.form === "readPort",
    );
  for (const p of projections) {
    if (
      p.query?.source &&
      !isRawTableSource(p.query.sourceKind) &&
      !ported(p, "from", p.query.source)
    )
      sourceAggs.add(p.query.source);
    for (const aux of p.query?.auxiliaries ?? [])
      if (!ported(p, "join", aux.aggName)) followAggs.add(aux.aggName);
  }
  // Pre-compute each raw-table-sourced projection's read (table + Drizzle
  // `where`) — a WORKFLOW source reads its persisted saga-state table, a
  // PROJECTION source reads the SOURCE projection's folded `<Proj>Row` read-model
  // table (named `schema.<stem(plural(source))>`, exactly as the folded
  // projection emitter in projection-builder.ts creates it).  Accumulate the
  // Drizzle operators the filter needs so the import line below can list them.
  // `lowerToDrizzle` takes the BARE table name and prepends `schema.` on the
  // column refs itself.
  const rawDrizzleOps = new Set<string>();
  const rawReads = new Map<string, { table: string; where?: string }>();
  for (const p of projections) {
    if (!isRawTableSource(p.query?.sourceKind) || !p.query?.source) continue;
    const tableBare = tsTableConst(p.query.source);
    let where: string | undefined;
    if (p.query.filter) {
      const lowered = lowerToDrizzle(p.query.filter, tableBare, ctx);
      if (!lowered) throw new Error(unloweredWhere(p.name));
      where = lowered.expr;
      for (const op of lowered.ops) rawDrizzleOps.add(op);
    }
    rawReads.set(p.name, { table: `schema.${tableBare}`, where });
  }
  // Aggregation reads — whole-table singletons AND grouped (`group by`)
  // projections: the table is queried DIRECTLY (not through the repository —
  // the point of the shape is to never materialise rows), so the projection's
  // `where` lowers to SQL here exactly as a raw-table source's does.  Also
  // collects the drizzle aggregate functions the routes will call, so the
  // `drizzle-orm` import below lists them.
  //
  // Deliberately covers EVERY source kind, including the raw-table ones.  The
  // route emitter takes the aggregate branches before the raw-table branch, so
  // skipping workflow/projection sources here would emit their aggregation with
  // the `where` silently dropped — a wrong answer rather than a broken build.
  // Both paths name the table identically (`tsTableConst(source)`), so one
  // lowering serves both.
  //
  // The source aggregate's CAPABILITY filters (`softDeletable`'s
  // `!this.isDeleted`, `tenantOwned`'s `this.tenantId == currentUser.<claim>`)
  // are ANDed in alongside the projection's own `where`.  They were not, and
  // that was a SILENT WRONG ANSWER rather than a broken build: the
  // repository-sourced arm gets them for free (it reads through the synthesised
  // find, which applies them), so a `count()` over the same aggregate answered
  // a DIFFERENT number than its `.all` — soft-deleted rows counted, foreign
  // tenants' rows counted.  A read's `ignoring *` / `ignoring <Cap>` drops the
  // capability-origin predicates it names, exactly as on the repository arm.
  const aggWheres = new Map<string, string | undefined>();
  // The scope helpers the direct-table arms call — imported from `db/read-scopes`.
  const scopeFns = new Set<string>();
  for (const p of projections) {
    const grouped = groupedAggregates(p);
    const aggregates = grouped?.aggregates ?? wholeTableAggregates(p);
    if (!aggregates || !p.query?.source) continue;
    // A query the producer's port runs imports nothing here.
    const inPort = ported(p, "from", p.query.source);
    const ops = inPort ? new Set<string>() : rawDrizzleOps;
    for (const s of aggregates) ops.add(s.aggregate.op);
    // A COMPUTED grouping key (`group by o.placedAt.startOfDay()`) renders
    // through the Drizzle intrinsic snippets, which build a `sql` template.
    if ((grouped?.groupBy ?? []).some((e) => groupKeyOf(e)?.transform)) ops.add("sql");
    const { table } = directSourceTable(p, ctx);
    const parts: string[] = [];
    // The source aggregate's read scope: a TPH (`sharedTable`) concrete shares its
    // root's table, so its `kind` scope keeps every sibling's rows out of the
    // aggregate; a projection `from <TPH base>` applies every concrete's own
    // restrictions, kind-guarded; the capability / tenancy / deny filters apply
    // as on the repository arm.  All of it is the source's generated scope
    // helper (`db/read-scopes.ts`), called with the read's `ignoring` clause.
    if (p.query.filter) {
      const lowered = lowerToDrizzle(p.query.filter, table, ctx);
      if (!lowered) throw new Error(unloweredWhere(p.name));
      parts.push(lowered.expr);
      for (const op of lowered.ops) ops.add(op);
    }
    const scopeCall = scopeCallFor(p, ctx);
    if (scopeCall) {
      parts.push(scopeCall.call);
      if (!inPort) scopeFns.add(scopeCall.fn);
    }
    // The producer's read gate on another context's source: a refused caller
    // reads none of its rows.
    const sourceGate = sourceContract(readsOf(p))?.gate;
    if (sourceGate) {
      parts.push(`${renderTsExpr(sourceGate)} ? undefined : sql\`false\``);
      ops.add("sql");
    }
    if (parts.length === 0) aggWheres.set(p.name, undefined);
    else if (parts.length === 1) aggWheres.set(p.name, parts[0]);
    else {
      ops.add("and");
      aggWheres.set(p.name, `and(${parts.join(", ")})`);
    }
  }
  // MikroORM WHERE lowering for the same direct-table shapes: a FilterQuery
  // object built by the shared `whereToMikroFilter` (the lowering every mikro
  // find already uses), keyed per projection.  Only the projection's OWN filter
  // is spelled here: the source aggregate's read scope (its capability filters,
  // tenancy and — for a TPH source — the discriminator and the subtypes' guarded
  // filters) is declared on the source's `EntitySchema`, so the ORM applies it
  // to the `em.find`, and `qb.applyFilters` to a QueryBuilder read.  `ignoring`
  // is the names of the schema filters this read's `ignoring` clause switches off.
  const mikroReads = new Map<string, MikroProjectionRead>();
  if (usingMikro) {
    for (const p of projections) {
      const f = p.query?.filter;
      const agg = projectionSourceAggregate(p, ctx);
      const ignoring = agg
        ? mikroBypassedFilters(agg, ctx.aggregates, projectionBypass(p)).map(
            (n) => `${JSON.stringify(n)}: false`,
          )
        : [];
      mikroReads.set(p.name, {
        where: f ? mikroFilterFor(f, p, ctx) : undefined,
        scoped: agg !== undefined,
        ignoring: ignoring.length > 0 ? ignoring.join(", ") : undefined,
      });
    }
  }
  const allAggs = new Set([...sourceAggs, ...followAggs]);
  const usesEvents =
    projections.some((p) => (p.query?.auxiliaries.length ?? 0) > 0) || sourceAggs.size > 0;

  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  lines.push(`import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";`);
  lines.push(
    `import { frameworkProblemBody, newApp, problemParams } from "${NODE_MODULES.problemDetails}";`,
  );
  lines.push(`import { HTTPException } from "hono/http-exception";`);
  lines.push(
    `import { DomainError, AggregateNotFoundError, ForbiddenError, ExternHandlerError } from "${NODE_MODULES.errors}";`,
  );
  lines.push(DISPATCHER_IMPORT);
  // Under mikroorm the direct-table shapes need the Row entity classes + `raw`;
  // the repository-sourced shape needs neither.  Both are body-scan-gated in
  // `buildQueryProjectionsFile`'s tail.
  if (!usingMikro) {
    lines.push(`import type { NodePgDatabase } from "drizzle-orm/node-postgres";`);
  }
  // `schema` is normally needed only for `NodePgDatabase<typeof schema>` — a
  // TYPE position — but the two paths that query a table DIRECTLY (a raw-table
  // source, and a whole-table aggregation) name `schema.<table>` as a VALUE.
  // A type-only import makes that `TS1361: 'schema' cannot be used as a value`,
  // which no test caught because no `.ddd` in the repo exercises either path.
  // A value import satisfies the type position too, so this is a widening;
  // projections that need neither keep the type-only import byte-for-byte.
  const schemaAsValue =
    rawReads.size > 0 ||
    projections.some((p) => aggWheres.has(p.name) && !ported(p, "from", p.query!.source!));
  if (!usingMikro) {
    lines.push(
      schemaAsValue
        ? `import * as schema from "${barrel("schema")}";`
        : `import type * as schema from "${barrel("schema")}";`,
    );
    if (rawDrizzleOps.size > 0) {
      lines.push(`import { ${[...rawDrizzleOps].sort().join(", ")} } from "drizzle-orm";`);
    }
    if (scopeFns.size > 0) {
      const scopeImport = `import { ${[...scopeFns].sort().join(", ")} } from "${barrel("read-scopes")}";`;
      lines.push(scopeImport);
    }
  }
  if (anyMoneyAggregate(projections)) lines.push(`import Decimal from "decimal.js";`);
  lines.push(tsImportSlot(barrel("ids")));
  for (const aggName of [...allAggs].sort()) {
    lines.push(`import { ${aggName}Repository } from "${repositoryModule(aggName)}";`);
  }
  // Resolve through the POOLS, then keep only what these projections actually
  // REACH — the second half is what was missing, and `loom-ir.ts` states it as
  // the contract: emitters resolve a name through `ctx.valueObjects` ∪
  // siblings, "then keep only what the aggregate's wire shape actually
  // reaches".  This file imported the whole pool unfiltered, so on a
  // multi-deployable system it named types that
  // `domain/value-objects.ts` — which emits `ctx.valueObjects`
  // (`typescript/emit/value-objects.ts:46`) — never exports:
  // `TS2306: File 'domain/value-objects.ts' is not a module` on a deployable
  // whose own context declares no value object at all.
  //
  // Filtering by REACHABILITY rather than narrowing to `ctx.valueObjects` is
  // the distinction that matters: a cross-context type is a legal field type
  // (#3033), so a projection that genuinely names a sibling VO must keep its
  // import — narrowing would have traded TS2306 for TS2304.  Same shape as
  // `routes-builder.ts`'s `collectUsedValueObjects` / `collectUsedEnums`, and
  // the same intent as python's `.filter(refersTo)`; java / dotnet / elixir
  // emit nothing foreign here.
  const voPool = valueObjectPool(ctx);
  const reachable = collectReachableTypes(
    projections.flatMap((p) => p.stateFields.map((f) => f.type)),
    voPool,
  );
  const vos = voPool.filter((v) => reachable.valueObjects.has(v.name)).map((v) => v.name);
  const enums = enumPool(ctx)
    .filter((e) => reachable.enums.has(e.name))
    .map((e) => e.name);
  if (vos.length + enums.length > 0) {
    lines.push(`import { ${[...vos, ...enums].join(", ")} } from "${barrel("value-objects")}";`);
  }
  lines.push("");
  if (anyIntegralAggregate(projections)) lines.push(...INT_WIRE_HELPER);
  if (anyRawInstantSelect(projections)) lines.push(...renderRawInstantHelper(), "");

  // An enum a parameter names is spelled `<Enum>Schema` by `zodFor`, so its
  // `z.enum` is declared here, ahead of the `<Proj>Query` schemas that read it.
  const paramReach = collectReachableTypes(
    projections.flatMap((p) => projectionQueryParams(p, ctx).map((q) => q.type)),
    voPool,
  );
  for (const e of enumPool(ctx).filter((e) => paramReach.enums.has(e.name))) {
    const values = e.values.map((v) => `"${v}"`).join(", ");
    lines.push(`const ${e.name}Schema = z.enum([${values}]).openapi("${e.name}");`);
  }
  // Per-projection row / response schema (the declared `<Proj>Row` shape).
  for (const p of projections) {
    const T = N.type(p.name);
    // A column read through a join answers null when the joined row is absent
    // or its field is hidden from the caller (`joinAbsentGuard`).
    const joined = joinReadFieldNames(p);
    lines.push(`const ${T}Row = z.object({`);
    for (const f of p.wireShape ?? []) {
      const z = f.source === "id" ? "z.string()" : zodForRow(f.type, enumValues);
      lines.push(`  ${f.name}: ${joined.has(f.name) && !isNullishZod(z) ? nullishZod(z) : z},`);
    }
    lines.push(`}).openapi("${T}Row");`);
    // A whole-table aggregation yields ONE row, so its response is the row
    // itself — not an array of one.  (The array wrapper on a singleton was the
    // shape that made `select orders = count` look like a list of counts.)  A
    // GROUPED aggregation yields one row PER KEY, so it keeps the array —
    // `wholeTableAggregates` already refuses it.
    lines.push(
      wholeTableAggregates(p)
        ? `const ${T}Response = ${T}Row.openapi("${T}Response");`
        : `const ${T}Response = z.array(${T}Row).openapi("${T}Response");`,
    );
    // A parameterised projection binds its parameters from the QUERY STRING —
    // the same wire position a parameterised repository `find` uses, and the
    // same `zodFor(..., "query")` coercion, so `?p=<uuid>` / `?min=3` parse
    // identically on both reads.  Without this the parameters were dropped
    // wholesale: the route took no input and the synthesised repo method read a
    // free variable (see `synthProjectionFinds`).
    const params = projectionQueryParams(p, ctx);
    if (params.length > 0) {
      lines.push(`const ${T}Query = z.object({`);
      for (const param of params) {
        lines.push(`  ${param.name}: ${requiredParam(zodFor(param.type, "query"), param.type)},`);
      }
      lines.push(`}).openapi("${T}Query");`);
    }
  }
  lines.push("");

  // One module-scope reader per projection: the derived route calls it, and so
  // does a queryHandler body that reads the projection.
  const routeParts = new Map<string, { route: string[]; reader: string[] }>();
  for (const p of projections) {
    const parts = emitQueryProjectionRoute(
      p,
      ctx,
      rawReads.get(p.name),
      aggWheres.get(p.name),
      usingMikro ? mikroReads.get(p.name) : undefined,
      readsOf(p),
      usingMikro,
      usesEvents ? "events" : "_events",
      databaseOf(p),
      portSources,
    );
    routeParts.set(p.name, parts);
    lines.push(...parts.reader, "");
  }
  lines.push(`export function queryProjectionsRoutes(`);
  lines.push(`  db: ${usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof schema>`},`);
  lines.push(`  ${usesEvents ? "events" : "_events"}: ${TT.DomainEventDispatcher},`);
  lines.push(`): ${T.OpenAPIHono} {`);
  lines.push(`  const app = newApp();`);
  lines.push("");

  for (const p of projections) {
    // Mounted only where the deployable serves it (`servesDerivedRoute`).
    if (!servesDerivedRoute(ctx, "get", `${API_BASE_PATH}/projections/${snake(p.name)}`)) continue;
    lines.push(...routeParts.get(p.name)!.route.map((l) => `  ${l}`));
    lines.push("");
  }

  lines.push(`  app.onError((err, c) => {`);
  lines.push(`    const trace_id = c.get("requestId") ?? "";`);
  // M-T5.20 — the projection router is hono's FOURTH `app.onError`, and it was
  // the one the first conversion pass missed: the aggregate, workflow and
  // extern-handler routers all resolved while this one still answered the
  // hardcoded 403/422.  That is worse than a cross-backend split — it is one
  // BACKEND disagreeing with itself, so `httpStatus DomainError -> N` moved a
  // system's operation routes and silently not its projection routes.
  //
  // `denial-ladder-override-parity` is the fixture that covers it — an
  // override fixture with no projection cannot.
  const projDomainStatus = wireStatus("domain-floor", ctx.structuralErrorStatuses);
  const projForbiddenStatus = wireStatus("forbidden", ctx.structuralErrorStatuses);
  const projNotFoundStatus = wireStatus("not-found", ctx.structuralErrorStatuses);
  const projProblemUnion = [
    ...new Set<number>([
      wireStatus("malformed-body"),
      projForbiddenStatus,
      projNotFoundStatus,
      wireStatus("field-invalid"),
      projDomainStatus,
      wireStatus("internal"),
    ]),
  ]
    .sort((a, b) => a - b)
    .join(" | ");
  lines.push(
    `    const problem = (status: ${projProblemUnion}, title: string, detail: string, code: string, params?: Record<string, unknown>) => c.body(JSON.stringify({ type: "about:blank", title, status, detail, instance: c.req.path, code, ...problemParams(code, c.req.path, params) }), status, { "content-type": "application/problem+json", "x-request-id": trace_id });`,
  );
  lines.push(
    // Ruling D4 (#20): the gate's source text goes to the `forbidden` log line;
    // the body carries `err.detail` (the constant `Forbidden`, never the gate source).
    `    if (err instanceof ${T.ForbiddenError}) { ${renderHonoLogCall("forbidden", `message: err.message, status: ${projForbiddenStatus}`)} return problem(${projForbiddenStatus}, ${JSON.stringify(wireTitle("forbidden", ctx.structuralErrorStatuses))}, err.detail, ${JSON.stringify(wireCode("forbidden"))}); }`,
  );
  lines.push(
    `    if (err instanceof ${T.DomainError}) return problem(${projDomainStatus}, ${JSON.stringify(wireTitle("domain-floor", ctx.structuralErrorStatuses))}, err.message, err.problemCode);`,
  );
  lines.push(
    `    if (err instanceof ${T.AggregateNotFoundError}) return problem(${projNotFoundStatus}, ${JSON.stringify(wireTitle("not-found", ctx.structuralErrorStatuses))}, err.message, ${JSON.stringify(wireCode("not-found"))});`,
  );
  lines.push(
    // RS-28 — sanitized; the inner exception reaches the log, not the wire.
    `    if (err instanceof ${T.ExternHandlerError}) { console.error(err instanceof Error ? err.stack : String(err)); return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: trace_id }); }`,
  );
  lines.push(
    // FRAMEWORK fault, not a domain one — hono raises `HTTPException` for the
    // faults it detects itself (a malformed JSON body is the common one, at
    // 400).  Without this arm it falls past every domain check into the
    // generic 500 below, reporting a CLIENT fault as a server fault.
    `    if (err instanceof ${T.HTTPException}) { ${renderHonoLogCall("clientError", "error: err.message, status: err.status")} return c.body(frameworkProblemBody(err.status, err.message, c.req.path), err.status, { "content-type": "application/problem+json", "x-request-id": trace_id }); }`,
  );
  lines.push(`    console.error(err instanceof Error ? err.stack : String(err));`);
  lines.push(
    `    return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: trace_id });`,
  );
  lines.push(`  });`);
  lines.push("");
  lines.push(`  return app;`);
  lines.push(`}`);
  // A PRINCIPAL capability filter (tenancy) on a direct-table read renders
  // `currentUser.<claim>` against the ambient accessor, exactly as the
  // repository path does — so this file needs the import when (and only when)
  // one is actually emitted.  Body-scanned, so a projection over an untenanted
  // aggregate stays byte-identical.
  const withPrincipal = (body: string): string =>
    /\brequireCurrentUser\(/.test(body)
      ? body.replace(
          `import { type DomainEventDispatcher } from "${barrel("events")}";`,
          `import { type DomainEventDispatcher } from "${barrel("events")}";\nimport { requireCurrentUser } from "${authModule("middleware")}";`,
        )
      : body;
  // An `X id` / `guid` parameter's query schema is the shared `UuidString`
  // (`zodFor(…, "query")`), the same one the aggregate routes import.
  const withUuid = (body: string): string =>
    /\bUuidString\b/.test(body)
      ? body.replace(
          `import { frameworkProblemBody, newApp, problemParams } from "${NODE_MODULES.problemDetails}";`,
          `import { UuidString, frameworkProblemBody, newApp, problemParams } from "${NODE_MODULES.problemDetails}";`,
        )
      : body;
  const file = withUuid(withPrincipal(lines.join("\n")));
  if (!usingMikro) return `${file}\n`;
  // Body-scan the emitted routes for the mikro-only names: `raw` (the SQL
  // fragments) and each Row entity class a direct-table shape reads.  A
  // repository-sourced-only file references neither, so it stays free of both
  // imports — and of any dependency on the entity module.
  const rowClasses = [
    ...new Set(
      projections
        .filter((p) => p.query?.source)
        .map((p) => mikroRowClassFor(p, p.query!.source!))
        .filter((cls) => new RegExp(`\\b${cls}\\b`).test(file)),
    ),
  ].sort();
  const extra: string[] = [];
  if (/(?<!\.)\braw\(/.test(file)) extra.push(`import { raw } from "@mikro-orm/core";`);
  if (rowClasses.length > 0)
    extra.push(`import { ${rowClasses.join(", ")} } from "${barrel("entities")}";`);
  if (extra.length === 0) return `${file}\n`;
  // Splice after the dispatcher import, keeping the import block contiguous.
  return `${file.replace(DISPATCHER_IMPORT, [DISPATCHER_IMPORT, ...extra].join("\n"))}\n`;
}

/** One query-time projection route: `GET /<projName>` under `/projections`.
 *  Sources filtered aggregate rows via the synthesised `repo.<projName>()`
 *  find, bulk-loads each `join` follow, then projects each row through the
 *  `select` expressions — the query-time projection read, parameterised by the
 *  projection's own row shape. */
function emitQueryProjectionRoute(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  rawRead?: { table: string; where?: string },
  aggregateWhere?: string,
  /** Present ⇒ `persistence: mikroorm`: `where` is a MikroORM FilterQuery
   *  literal (or undefined for an unfiltered read).  The direct-table shapes
   *  below branch on it; the repository-sourced shape ignores it, being
   *  adapter-neutral. */
  mikro?: MikroProjectionRead,
  reads: readonly GatheredSource[] = [],
  usingMikro = false,
  /** The file's name for the event dispatcher (`events`, or `_events` when no
   *  projection of the file reads through a repository). */
  eventsVar = "events",
  /** The projection's database, on a deployable with several: the reader
   *  takes its handle through `onDatabase` before it reads. */
  database?: string,
  portSources: PortSourceRead[] = [],
): { route: string[]; reader: string[] } {
  const T = N.type(p.name);
  const source = p.query!.source!;
  const aggSlug = routeSegmentFor(source);
  // The PHYSICAL column each aggregation argument names — a value-object leaf
  // is a flattened `amount_amount`, not the outermost member.  One resolver per
  // route, shared by the drizzle and mikro arms so they cannot disagree.
  const colOf: ColumnOf = (arg) => aggregateArgColumn(arg, projectionSourceAggregate(p, ctx), ctx);
  const usesUser = queryProjectionUsesCurrentUser(p);
  const out: string[] = [];
  out.push(`app.openapi(`);
  out.push(`  createRoute({`);
  out.push(`    method: "get",`);
  out.push(`    path: "/${snake(p.name)}",`);
  out.push(`    tags: ["projections", "${aggSlug}"],`);
  out.push(`    operationId: "${camelId(opProjection(T))}",`);
  const params = projectionQueryParams(p, ctx);
  if (params.length > 0) {
    out.push(`    request: { query: ${T}Query },`);
  }
  out.push(`    responses: {`);
  out.push(
    `      200: { description: "OK", content: { "application/json": { schema: ${T}Response } } },`,
  );
  for (const status of queryProjectionRouteStatuses(p, ctx)) {
    out.push(
      `      ${status}: { description: ${JSON.stringify(reasonPhrase(status))}, content: { "application/problem+json": { schema: ${TS.ProblemDetails} } } },`,
    );
  }
  out.push(`    },`);
  out.push(`  }),`);
  const gate = p.query!.requires;
  const grouped = groupedAggregates(p);
  const aggregates = wholeTableAggregates(p);
  // The row's DECLARED wire types, by field name — what each `select` must
  // coerce to — see the repo-read arm, which serialises through the
  // aggregate's own `wireProjectionValue`.
  const rowFieldType = new Map(p.stateFields.map((f) => [f.name, f.type] as const));
  const fromSource = reads.find((s) => s.role === "from");
  const fromPort = fromSource?.form === "readPort" ? fromSource : undefined;
  const fromGate = sourceContract(reads)?.gate;
  // The joins read through another database's port: the port applies the
  // producer's contract, so none of it is rendered here.
  const joinPorts = new Map(
    reads.flatMap((s) =>
      s.role === "join" && s.alias !== undefined && s.form === "readPort"
        ? [[s.alias, s] as const]
        : [],
    ),
  );
  const joinContracts = new Map(
    reads.flatMap((s) =>
      s.role === "join" && s.alias !== undefined && s.form !== "readPort"
        ? [[s.alias, producerReadContract(s)] as const]
        : [],
    ),
  );
  // The read itself — everything after the gate — is a module-scope reader the
  // route and a queryHandler body both call, so the two answer one value.
  const body: string[] = [];
  /** The expression awaiting the `from` query: `query` after `setup`, or the
   *  call of the producer's port when it runs there. */
  const sourceQuery = (setup: readonly string[], query: string): string => {
    if (!fromPort) {
      body.push(...setup);
      return query;
    }
    portSources.push({ projection: p.name, params, setup, query });
    const args = params.map((q) => wireToDomainExpr(q.name, q.type, ctx)).join(", ");
    return `${readPortRef(fromPort.context)}.${sourceMethod(p.name)}(${args})`;
  };
  const finish = (): { route: string[]; reader: string[] } => {
    const bodyText = body.join("\n");
    const readerUsesUser = /\bcurrentUser\b/.test(bodyText);
    const readerUsesEvents = /\bevents\b/.test(bodyText);
    const gateText = gate ? renderTsExpr(gate) : "";
    // The principal's type comes from the auth module, which a system without
    // a `user` does not emit: a reader and route that never read the principal
    // spell it `unknown`, so they compile there too.
    const routeUsesUser =
      readerUsesUser ||
      usesUser ||
      gate !== undefined ||
      (fromGate !== undefined && !fromPort) ||
      [...joinContracts.values()].some((c) => c.gate !== undefined || c.masks.length > 0);
    const userType = routeUsesUser ? `import("${authModule("user-types")}").User` : "unknown";
    const dbType = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof schema>`;
    // The reader: the declared parameters arrive as one record, the principal
    // as the last argument.
    // A reader whose every read runs in another database's port uses no handle.
    const usesDb = /\bdb\b/.test(bodyText);
    const handleParam = !usesDb ? "_db" : database === undefined ? "db" : "__given";
    const reader = [
      `export async function ${queryProjectionReaderName(p)}(`,
      `  ${handleParam}: ${dbType},`,
      `  ${readerUsesEvents ? "events" : "_events"}: ${TT.DomainEventDispatcher},`,
      ...(params.length > 0 ? [`  args: z.infer<typeof ${T}Query>,`] : []),
      `  ${readerUsesUser ? "currentUser" : "_currentUser"}: ${userType},`,
      `): Promise<z.infer<typeof ${T}Response>> {`,
      ...(database === undefined || !usesDb
        ? []
        : [`  const db = ${ownHandle(database, "__given")};`]),
      ...(params.length > 0 ? [`  const { ${params.map((q) => q.name).join(", ")} } = args;`] : []),
      ...body.map((l) => (l.startsWith("  ") ? l.slice(2) : l)),
      `  return projected as z.infer<typeof ${T}Response>;`,
      `}`,
    ];
    // The route binds the query string, checks the gate, then calls the reader.
    const gateParams = params.filter((q) => new RegExp(`\\b${q.name}\\b`).test(gateText));
    out.push(`  async (httpCtx) => {`);
    if (params.length > 0) out.push(`    const args = httpCtx.req.valid("query");`);
    if (gateParams.length > 0)
      out.push(`    const { ${gateParams.map((q) => q.name).join(", ")} } = args;`);
    if (routeUsesUser) {
      out.push(
        `    const currentUser = (httpCtx as unknown as { get(k: "currentUser"): ${userType} }).get("currentUser");`,
      );
    }
    if (gate) {
      out.push(
        `    if (!(${gateText})) throw new ${TS.ForbiddenError}(${JSON.stringify(`Forbidden: projection ${p.name}`)});`,
      );
    }
    const callArgs = [
      "db",
      eventsVar,
      ...(params.length > 0 ? ["args"] : []),
      routeUsesUser ? "currentUser" : "undefined",
    ];
    out.push(
      `    return httpCtx.json(await ${queryProjectionReaderName(p)}(${callArgs.join(", ")}), 200);`,
    );
    out.push(`  },`);
    out.push(`);`);
    return { route: out, reader };
  };
  // GROUPED AGGREGATION (`group by` — M-T4.2): one row per distinct
  // grouping-key combination, aggregates computed per group.  Same SQL
  // push-down rationale as the whole-table singleton below, but the response
  // is the LIST shape (an array of the declared row), so the read GROUPs BY —
  // and ORDERs BY, for a deterministic cross-backend read — exactly the
  // grouping columns, in one query.
  if (grouped && mikro) {
    const rowClass = mikroRowClassFor(p, source);
    const alias = "src";
    // SELECT: one raw fragment per grouping key + per aggregate, each aliased to
    // the projection field so the row comes back keyed like the drizzle one.
    const selects = [
      ...grouped.keys.map(
        (k) =>
          `raw(${JSON.stringify(`${mikroGroupKeySql(k.expr, alias)} as "${snake(k.field)}"`)})`,
      ),
      ...grouped.aggregates.map(
        (sel) =>
          `raw(${JSON.stringify(`${mikroAggregateSql(sel.aggregate, alias, colOf)} as "${snake(sel.field)}"`)})`,
      ),
    ];
    // GROUP BY / ORDER BY repeat the key expressions — each as its OWN `raw()`
    // call, because a raw fragment is single-use per query.
    const groupSql = grouped.groupBy.map((e) => mikroGroupKeySql(e, alias));
    const setup: string[] = [];
    setup.push(`    const qb = db.createQueryBuilder(${rowClass}, ${JSON.stringify(alias)});`);
    setup.push(`    qb.select([${selects.join(", ")}]);`);
    if (mikro.where) setup.push(`    qb.where(${mikro.where});`);
    if (fromGate)
      setup.push(`    if (!(${renderTsExpr(fromGate)})) qb.andWhere({ id: { $in: [] } });`);
    if (mikro.scoped)
      setup.push(`    await qb.applyFilters({${mikro.ignoring ? ` ${mikro.ignoring} ` : ""}});`);
    setup.push(`    qb.groupBy([${groupSql.map((g) => `raw(${JSON.stringify(g)})`).join(", ")}]);`);
    setup.push(
      `    qb.orderBy([${groupSql.map((g) => `{ [raw(${JSON.stringify(g)})]: "asc" }`).join(", ")}]);`,
    );
    const rowType = [
      ...grouped.keys.map((k) => `${snake(k.field)}: ${groupKeyTs(k.type)}`),
      ...grouped.aggregates.map((sel) => `${snake(sel.field)}: ${SQL_AGGREGATE_TS}`),
    ].join("; ");
    // `mapResults: false`.  MikroORM's default result mapping renames DB columns
    // back to ENTITY PROPERTY names, which silently rewrites any select alias
    // that happens to be a real column: a `customer_id` grouping key came back
    // as `customerId`, so reading `r.customer_id` yielded undefined and the wire
    // carried the string "undefined" (found by the
    // `projection-groupby` behavioural case; the aggregate aliases were
    // unaffected precisely because `avg_lines` is not a column).  Verbatim
    // aliases keep the read keyed by what the SELECT actually asked for.
    const query = sourceQuery(setup, `qb.execute<{ ${rowType} }[]>("all", false)`);
    body.push(`    const rows = await ${query};`);
    body.push(`    const projected = rows.map((r) => ({`);
    for (const k of grouped.keys) {
      body.push(
        `      ${k.field}: ${coerceGroupKey(k, `r.${snake(k.field)}`, groupKeyOrThrow(k.expr), true)},`,
      );
    }
    for (const sel of grouped.aggregates) {
      body.push(`      ${sel.field}: ${coerceAggregate(sel, `r.${snake(sel.field)}`)},`);
    }
    body.push(`    }));`);
    return finish();
  }
  // WHOLE-TABLE aggregation, mikro edition: the same push-down, one row out.
  if (aggregates && mikro) {
    const rowClass = mikroRowClassFor(p, source);
    const alias = "src";
    const selects = aggregates.map(
      (sel) =>
        `raw(${JSON.stringify(`${mikroAggregateSql(sel.aggregate, alias, colOf)} as "${snake(sel.field)}"`)})`,
    );
    const setup: string[] = [];
    setup.push(`    const qb = db.createQueryBuilder(${rowClass}, ${JSON.stringify(alias)});`);
    setup.push(`    qb.select([${selects.join(", ")}]);`);
    if (mikro.where) setup.push(`    qb.where(${mikro.where});`);
    if (fromGate)
      setup.push(`    if (!(${renderTsExpr(fromGate)})) qb.andWhere({ id: { $in: [] } });`);
    if (mikro.scoped)
      setup.push(`    await qb.applyFilters({${mikro.ignoring ? ` ${mikro.ignoring} ` : ""}});`);
    const rowType = aggregates.map((sel) => `${snake(sel.field)}: ${SQL_AGGREGATE_TS}`).join("; ");
    // `mapResults: false` — see the grouped branch above.
    const query = sourceQuery(setup, `qb.execute<{ ${rowType} }[]>("all", false)`);
    body.push(`    const [row] = await ${query};`);
    body.push(`    const projected = {`);
    for (const sel of aggregates) {
      body.push(`      ${sel.field}: ${coerceAggregate(sel, `row?.${snake(sel.field)}`)},`);
    }
    body.push(`    };`);
    return finish();
  }
  if (grouped) {
    const sourceTable = `schema.${directSourceTable(p, ctx).table}`;
    const groupCols = grouped.groupBy.map((e) => groupKeyExpr(e, sourceTable)).join(", ");
    const cols = [
      ...grouped.keys.map((k) => `${k.field}: ${groupKeyExpr(k.expr, sourceTable, true)}`),
      ...grouped.aggregates.map(
        (s) => `${s.field}: ${drizzleAggregate(s.aggregate, sourceTable, colOf)}`,
      ),
    ].join(", ");
    const query = sourceQuery(
      [],
      `db.select({ ${cols} }).from(${sourceTable})${
        aggregateWhere ? `.where(${aggregateWhere})` : ""
      }.groupBy(${groupCols}).orderBy(${groupCols})`,
    );
    body.push(`    const rows = await ${query};`);
    body.push(`    const projected = rows.map((r) => ({`);
    for (const k of grouped.keys) {
      body.push(`      ${k.field}: ${coerceGroupKey(k, `r.${k.field}`, groupKeyOrThrow(k.expr))},`);
    }
    for (const s of grouped.aggregates) {
      body.push(`      ${s.field}: ${coerceAggregate(s, `r.${s.field}`)},`);
    }
    body.push(`    }));`);
    return finish();
  }
  // WHOLE-TABLE AGGREGATION (read-path-architecture.md rev. 8's singleton) —
  // the aggregation pushes DOWN to SQL rather than loading rows and folding
  // them.  This is the whole point of the shape: the naive read is a `SELECT *`
  // over the source table with every row rehydrated into a domain object to
  // produce one integer, which is the scaling failure M-T2.6 removed from
  // `findAll`.  One row out, so the response is the row itself.
  if (aggregates) {
    const sourceTable = `schema.${directSourceTable(p, ctx).table}`;
    const cols = aggregates
      .map((s) => `${s.field}: ${drizzleAggregate(s.aggregate, sourceTable, colOf)}`)
      .join(", ");
    const query = sourceQuery(
      [],
      `db.select({ ${cols} }).from(${sourceTable})${
        aggregateWhere ? `.where(${aggregateWhere})` : ""
      }`,
    );
    body.push(`    const [row] = await ${query};`);
    const projectedFields = aggregates
      .map((s) => `      ${s.field}: ${coerceAggregate(s, `row?.${s.field}`)},`)
      .join("\n");
    body.push(`    const projected = {`);
    body.push(...projectedFields.split("\n"));
    body.push(`    };`);
    return finish();
  }
  // alias → { mapVar, idRow } — the loaded-map var and the source-row expression
  // that yields this alias's key (the join's `on <idRef>`, rendered off `r`).
  const aliasMap = new Map<string, JoinAlias>();
  // RAW-TABLE source on the mikro adapter (completed after an
  // owner review): a WORKFLOW source reads its saga-state Row, a PROJECTION
  // source the folded read-model Row.  `em.find` hands back ENTITIES whose
  // property names are exactly what the shared `select` projection reads off
  // `r`, so only the READ differs from drizzle — the projection body below is
  // untouched.
  //
  // This arm existed on drizzle only; without it the mikro path fell through to
  // the drizzle branch and emitted `db.select().from(schema.…)` into a file with
  // no `schema` import — a generate-then-`tsc`-fail, which is the exact silent
  // class M-T6.23 exists to kill.  No corpus fixture carries this shape, which
  // is why the runtime leg stayed green; `node-mikroorm-query-projections.test.ts`
  // now pins it.
  if (mikro && rawRead) {
    const rowClass = mikroRowClassFor(p, source);
    body.push(
      `    const rows = await db.find(${rowClass}, ${mikro.where ?? "{}"}${mikro.ignoring ? `, { filters: { ${mikro.ignoring} } }` : ""});`,
    );
    // A `datetime` column hydrates to a `Date` on a mikro ENTITY exactly as it
    // does on a drizzle row, so the same RS-4 canonicalisation applies — see the
    // drizzle twin below.
    const projectedFields = (p.query!.selects ?? [])
      .map((sel) => {
        const rendered = renderProjectionSelect(sel.expr, aliasMap);
        const t = rowFieldType.get(sel.field);
        const value = t && isInstantWireType(t) ? `${RAW_INSTANT}(${rendered})` : rendered;
        return `      ${sel.field}: ${value}`;
      })
      .join(",\n");
    body.push(`    const projected = rows.map((r) => ({\n${projectedFields},\n    }));`);
    return finish();
  }
  if (rawRead) {
    // RAW-TABLE source (WORKFLOW saga-state table or a folded PROJECTION's
    // `<Proj>Row` read-model table): read the table directly (no repository, no
    // `join` follows — validator-gated), applying the `where` in SQL.  The
    // `select` projection below reads the source row fields off each row exactly
    // like an aggregate candidate.
    body.push(
      `    const rows = await db.select().from(${rawRead.table})${rawRead.where ? `.where(${rawRead.where})` : ""};`,
    );
    // NO wire coercion here, deliberately.  This arm reads DRIZZLE COLUMNS off a
    // raw table (a workflow's saga-state row, or a folded `<Proj>Row`), not
    // domain values: an id/uuid column is already a string and a `numeric` money
    // column is already `"10.0000"`, so the repo-arm's coercion below would only
    // wrap them in a no-op `String(...)`.  Left byte-identical rather than
    // churned — the defect that motivated the coercion (a domain `Decimal`
    // reaching the wire unscaled) cannot occur on this arm.
    //
    // EXCEPT a selected `datetime`, which DOES arrive as a `Date` — the one case
    // this arm's own note flagged as still open ("no fixture selects one").  The
    // witness arrived: the folded-projection read routes shipped `.000Z` off the
    // very same raw `<Proj>Row` (`behavioral-mikroorm`, #3023), so the same
    // `Date` reaching `JSON.stringify` here would spell it the same wrong way.
    // Nothing else on this arm is touched, so a `select` with no datetime stays
    // byte-identical.
    const projectedFields = (p.query!.selects ?? [])
      .map((s) => {
        const rendered = renderProjectionSelect(s.expr, aliasMap);
        const t = rowFieldType.get(s.field);
        const value = t && isInstantWireType(t) ? `${RAW_INSTANT}(${rendered})` : rendered;
        return `      ${s.field}: ${value}`;
      })
      .join(",\n");
    body.push(`    const projected = rows.map((r) => ({\n${projectedFields},\n    }));`);
    return finish();
  }
  body.push(`    const repo = new ${source}Repository(db, events);`);
  // Argument order matches the synthesised find's signature: the projection's
  // declared params, then the trailing `currentUser` a principal-reading
  // `where` adds — the same order `findQueryMethod` emits.
  const projArgs = [
    ...params.map((param) => wireToDomainExpr(param.name, param.type, ctx)),
    ...(projectionReadTakesCurrentUser(p) ? ["currentUser"] : []),
  ];
  body.push(`    const rows = await repo.${tsProjectionFind(p.name)}(${projArgs.join(", ")});`);
  // Bulk-load every `join` follow (dependency-ordered), then project.  Each
  // join binds an ALIAS (`c`) to the loaded-by-id map; a `select` reads through
  // that alias (`c.name`), rewritten to `<mapVar>.get(<idRowExpr> as string)!`.
  const pathToMap = new Map<string, { mapVar: string; aggName: string }>();
  const joins = p.query!.joins;
  const auxes = p.query!.auxiliaries;
  for (let i = 0; i < auxes.length; i++) {
    const aux = auxes[i]!;
    const join = joins[i];
    // An optional join reference (`join V as v on o.vault`, `vault: V id?`)
    // is absent on some rows; only present ids are loaded.
    const optionalRef = join?.idRef.kind === "member" && join.idRef.memberType.kind === "optional";
    const refs = optionalRef
      ? `${idsSourceForAux(aux, pathToMap)}.filter((x) => x != null)`
      : idsSourceForAux(aux, pathToMap);
    // A join on a plain string (a row's `tenantId`) names a row only when it
    // is a uuid; anything else matches none and must not reach the id column.
    const idsSource =
      join?.idRef.kind === "member" && !isIdRef(join.idRef.memberType)
        ? uuidRefs(refs, aux.aggName)
        : refs;
    const port = join ? joinPorts.get(join.alias) : undefined;
    if (join && port) {
      const read = `${aux.mapVar}Read`;
      const bindVar = `__j${aliasMap.size}`;
      body.push(
        `    const ${read} = await ${readPortRef(port.context)}.${rowsMethod(aux.aggName)}(${idsSource});`,
      );
      const seen = new Map<string, string>();
      for (const m of usedMasks(port.masks, p, join.alias)) {
        const v = `${bindVar}_${m.name}_seen`;
        body.push(`    const ${v} = !${read}.hidden.has(${JSON.stringify(hiddenKey(m))});`);
        seen.set(hiddenKey(m), v);
      }
      pathToMap.set(aux.path.join("."), { mapVar: `${read}.rows`, aggName: aux.aggName });
      aliasMap.set(join.alias, {
        mapVar: `${read}.rows`,
        idRow: renderTsExpr(join.idRef, { thisName: "r" }),
        bindVar,
        seen,
      });
      continue;
    }
    const repoVar = `${N.stem(aux.aggName)}Repo`;
    body.push(`    const ${repoVar} = new ${aux.aggName}Repository(db, events);`);
    const load = `(await ${repoVar}.findManyByIds(${idsSource})).map((a) => [a.id as string, a])`;
    // The joined producer's read gate: a refused caller loads none of its rows,
    // so every field read through the join is empty.
    const contract = join ? joinContracts.get(join.alias) : undefined;
    body.push(
      contract?.gate
        ? `    const ${aux.mapVar} = new ${jsGlobal("Map")}(${renderTsExpr(contract.gate)} ? ${load} : []);`
        : `    const ${aux.mapVar} = new ${jsGlobal("Map")}(${load});`,
    );
    pathToMap.set(aux.path.join("."), { mapVar: aux.mapVar, aggName: aux.aggName });
    if (join) {
      const bindVar = `__j${aliasMap.size}`;
      // The joined producer's masks: whether the caller sees each masked
      // field, decided once per request (a mask predicate reads only the
      // principal).
      const seen = new Map<string, string>();
      for (const m of contract?.masks ?? []) {
        // A `function` is masked only where the projection calls it.
        if (m.call && usedMasks([m], p, join.alias).length === 0) continue;
        const v = `${bindVar}_${m.name}_seen`;
        const pred = renderTsExpr(m.maskUnless, {
          thisName: "this",
          principalExpr: "currentUser",
        });
        body.push(`    const ${v} = currentUser !== null && (${pred});`);
        seen.set(hiddenKey(m), v);
      }
      aliasMap.set(join.alias, {
        mapVar: aux.mapVar,
        idRow: renderTsExpr(join.idRef, { thisName: "r" }),
        // One PER-ROW binding of the looked-up aggregate, so the presence test
        // and the read share a single `Map.get` (the .NET twin's `out var __j0`).
        bindVar,
        seen,
      });
    }
  }
  if ((p.query!.selects?.length ?? 0) === 0) {
    // SHORTHAND (no `select`): the row IS the source aggregate's wire shape, so
    // serialise each source row through the repository's `toWire` (the same
    // projection the aggregate's own read routes use) — no per-field mapping.
    // A base's `toWire` answers the tagged row of the concrete; parsing it
    // through the declared row keeps the base's own fields.
    const serialised = projectionSourceAggregate(p, ctx)?.isAbstract
      ? `${T}Row.parse(repo.toWire(r))`
      : "repo.toWire(r)";
    body.push(`    const projected = rows.map((r) => ${serialised});`);
  } else {
    const projectedFields = (p.query!.selects ?? [])
      .map((s) => {
        const rendered = renderProjectionSelect(s.expr, aliasMap);
        const t = rowFieldType.get(s.field);
        // DOMAIN values (a hydrated aggregate, or a joined one) — so this is
        // the aggregate's own `toWire` renderer, not the column table below.
        const wrapped = t ? wireProjectionValue(rendered, t, ctx, false) : rendered;
        // A `join <Agg> as c on <idRef>` bulk-loads THROUGH the joined
        // aggregate's repository, so that load carries the joined aggregate's
        // own capability filters: a soft-deleted target, an out-of-tenant
        // target, or an ordinary dangling reference is simply ABSENT from the
        // map.  The read used to be `<map>.get(<id>)!.<field>` — a TypeError
        // ("Cannot read properties of undefined") -> 500, from data the model
        // permits, on a read that is not even about the missing row
        // (G2667-D3, node arm).
        //
        // LEFT JOIN, matching the .NET arm's ruling: the SOURCE row survives
        // and the joined field carries the absent value.  Dropping the row
        // instead would let a FOREIGN aggregate's filters change this
        // projection's row count while the source aggregate's own list still
        // shows the row — one silent failure traded for another.  The wire
        // wrap sits INSIDE the guard, so `.toFixed(4)` / the canonical-instant
        // trim never run on an absent row.
        const absent = joinAbsentGuard(s.expr, aliasMap);
        const value = absent ? `${absent} ? null : ${wrapped}` : wrapped;
        return `      ${s.field}: ${value}`;
      })
      .join(",\n");
    // Per-row join binds, hoisted ahead of the object literal (block-bodied
    // arrow) — one `Map.get` per alias per row, shared by every field that
    // reads through it.  No joins → the byte-identical expression body.
    const binds = [...aliasMap.values()].map(
      (a) => `      const ${a.bindVar} = ${a.mapVar}.get(${a.idRow} as string);`,
    );
    if (binds.length === 0) {
      body.push(`    const projected = rows.map((r) => ({\n${projectedFields},\n    }));`);
    } else {
      body.push(`    const projected = rows.map((r) => {`);
      body.push(...binds);
      body.push(`      return {`);
      for (const line of projectedFields.split(",\n")) body.push(`  ${line},`);
      body.push(`      };`);
      body.push(`    });`);
    }
  }
  return finish();
}

/** `readQuery<P>` — the module-scope reader of a query-time projection: the
 *  derived route and a queryHandler body both call it. */
export function queryProjectionReaderName(p: { name: string }): string {
  return `readQuery${N.type(p.name)}`;
}

/** What the MikroORM direct-table shapes of a query-time projection read: the
 *  projection's own `where`, whether the source is an aggregate (whose schema
 *  declares a read scope), and the `ignoring` filters to switch off. */
interface MikroProjectionRead {
  where?: string;
  scoped: boolean;
  ignoring?: string;
}

/** The MikroORM Row entity class a direct-table projection shape reads.  Mirrors
 *  the three source kinds the drizzle path names a table for: an AGGREGATE
 *  source reads `<Agg>Row`, a WORKFLOW source its saga-state Row, a PROJECTION
 *  source the folded read-model Row — the same three classes `renderMikroEntities`
 *  emits, so the names cannot drift. */
function mikroRowClassFor(p: ProjectionIR, source: string): string {
  const kind = p.query?.sourceKind;
  if (kind === "workflow") return `${N.type(source)}Row`;
  if (kind === "projection") return `${N.type(source)}Row`;
  // An aggregate source reads its own Row — a TPH concrete's subclass schema,
  // which the ORM scopes to its `kind`, or the TPH root's, which reads the whole
  // hierarchy through every subtype's guarded filters.
  return `${source}Row`;
}

/** The drizzle table (bare `schema.<name>` member) a direct-table projection
 *  reads, plus the TPH `kind` discriminator scoping it.  A raw-table source
 *  (`from <Workflow>` / `from <Projection>`) names its own table; an AGGREGATE
 *  source names its table OWNER — the root's shared table for a TPH
 *  (`sharedTable`) concrete, which owns no table of its own (selecting
 *  `schema.<concretes>` was a TS2339, eval item 10). */
function directSourceTable(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
): { table: string; kind?: string } {
  const source = p.query!.source!;
  const sourceKind = p.query?.sourceKind;
  if (sourceKind === "workflow" || sourceKind === "projection")
    return { table: tsTableConst(source) };
  const { tableOwner } = projectionSourceTable(source, ctx.aggregates);
  // The `kind` scope is the read-scope discriminator, the one every repository
  // read of the same aggregate is scoped by.
  const agg = projectionSourceAggregate(p, ctx);
  const kind = agg ? rowScopeDiscriminator(agg, ctx.aggregates) : undefined;
  return { table: tsTableConst(tableOwner), kind };
}

/** A projection `where` as a MikroORM FilterQuery literal.
 *
 *  Throws on a predicate outside the adapter's subset, and that is deliberate:
 *  `validateQueryTimeProjectionWhere` walks query-time projection filters
 *  too (`loom.projection-where-not-queryable`), so reaching here with an unlowerable
 *  predicate is an internal contradiction, exactly like `aggregateColumn`'s
 *  non-column argument.  Swallowing it would drop the filter and answer a
 *  plausible WRONG number. */
function mikroFilterFor(filter: ExprIR, p: ProjectionIR, ctx: EnrichedBoundedContextIR): string {
  // The source aggregate's associations travel with the predicate so a
  // `this.<refColl>.contains(x)` membership can name its join table — the same
  // handle the repository finds pass.  A raw-table source (`from <Workflow>` /
  // `from <Projection>`) carries none, and cannot express the shape anyway.
  return whereToMikroFilter(
    filter,
    undefined,
    projectionSourceAggregate(p, ctx)?.associations ?? [],
    ctx.aggregates,
  );
}

// ---------------------------------------------------------------------------
// Capability `filter` predicates on a DIRECT-TABLE projection read.
//
// The repository-sourced arm reads through the synthesised `repo.<proj>()`
// find, so the aggregate's capability filters ride along automatically.  The
// three direct-table shapes bypass the repository by design (an aggregation
// must push down to SQL), and until this they bypassed the capability filters
// with it — a soft-deleted row entered the COUNT, a foreign tenant's rows
// entered the SUM.  Silent: the SQL is valid, the number is wrong, and the two
// arms of the same feature disagreed with each other.
// ---------------------------------------------------------------------------

/** The projection's source AGGREGATE, or undefined for a raw-table source
 *  (`from <Workflow>` / `from <Projection>` — neither carries capabilities). */
function projectionSourceAggregate(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
): EnrichedAggregateIR | undefined {
  const kind = p.query?.sourceKind;
  if (kind === "workflow" || kind === "projection") return undefined;
  const name = p.query?.source;
  return name ? ctx.aggregates.find((a) => a.name === name) : undefined;
}

/** The producer's read contract on the projection's `from` source. */
/** The masks over the members projection `p` reads off its join `alias`. */
function usedMasks(masks: readonly ReadMask[], p: ProjectionIR, alias: string): ReadMask[] {
  const members = joinedMembers(p, alias);
  return masks.filter((m) => members.some((r) => maskCovers(m, r)));
}

function sourceContract(reads: readonly GatheredSource[]): ProducerReadContract | undefined {
  const from = reads.find((s) => s.role === "from");
  return from ? producerReadContract(from) : undefined;
}

/** The read's `ignoring` stance, in the shape the shared bypass filter takes. */
function projectionBypass(p: ProjectionIR): FilterBypass {
  return { bypassAll: p.query?.bypassAll, bypassCaps: p.query?.bypassCaps };
}

/** The call of the source aggregate's generated scope helper for one direct-table
 *  read of `p`, with the read's `ignoring` clause; null when nothing applies. */
function scopeCallFor(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
): { call: string; fn: string } | null {
  const agg = projectionSourceAggregate(p, ctx);
  if (!agg) return null;
  const call = drizzleScopeCall(agg, ctx, { ignoring: projectionBypass(p) });
  return call ? { call, fn: drizzleScopeFnName(agg) } : null;
}

/** What a numeric comes back as from a raw select: Postgres numbers it, or
 *  spells it as text where a JS number could not hold it.  An aggregate over no
 *  rows is NULL. */
const SQL_NUMERIC_TS = "string | number";
const SQL_AGGREGATE_TS = `${SQL_NUMERIC_TS} | null`;

/** The type a grouping key is read as: a money key is given to `Decimal`, and
 *  every other one is re-asserted where it is coerced (`coerceGroupKey`). */
const groupKeyTs = (t: TypeIR): string =>
  numericKindOf(t) !== "money"
    ? "unknown"
    : t.kind === "optional"
      ? SQL_AGGREGATE_TS
      : SQL_NUMERIC_TS;

/** The SQL aggregate expression for one `select`, aliased column-qualified so it
 *  is unambiguous inside the QueryBuilder's own FROM alias. */
function mikroAggregateSql(agg: ProjectionAggregateIR, alias: string, col: ColumnOf): string {
  if (agg.op === "count" || !agg.arg) return "count(*)";
  return `${agg.op}(${mikroAggregateColumn(agg.arg, alias, col)})`;
}

/** The column an aggregation reads, as `<alias>."<snake_column>"`.  Mirrors
 *  `aggregateColumn`: the argument is a source-row member access, and the mikro
 *  Row's DB column is the snake_cased property (MikroORM's underscored naming
 *  strategy, which is what every raw statement this adapter emits assumes).
 *
 *  A VALUE-OBJECT LEAF (`sum(b.amount.amount)`) is one flattened column —
 *  `amount_amount`, not `amount` — which is why the name comes from the shared
 *  resolver rather than from `arg.member`. */
function mikroAggregateColumn(arg: ExprIR, alias: string, col: ColumnOf): string {
  return `${alias}."${sqlColumnName(col(arg))}"`;
}

/** The SQL for one grouping key — the mikro twin of `groupKeyExpr`.  A BARE key
 *  is the qualified column; a COMPUTED key is the same Postgres function the
 *  drizzle intrinsic snippet emits (`date_trunc('day', …)`), spelled directly so
 *  the SELECT, GROUP BY and ORDER BY carry byte-identical text — which is what
 *  makes Postgres accept the grouped select. */
function mikroGroupKeySql(e: ExprIR, alias: string): string {
  const key = groupKeyOrThrow(e);
  const col = `${alias}."${snake(key.column)}"`;
  if (!key.transform) return col;
  const fn = MIKRO_GROUP_KEY_TRANSFORM_SQL[key.transform];
  if (!fn) {
    throw new Error(
      `internal: no SQL for grouping transform '${key.transform}' on the mikroorm adapter — the transform table and this one disagree`,
    );
  }
  return fn(col);
}

/** Postgres SQL per supported grouping transform.  Deliberately the SAME
 *  function the drizzle `DRIZZLE_INTRINSIC_SQL["datetime.startOfDay"]` snippet
 *  builds, so a bucketed key groups identically on both adapters. */
const MIKRO_GROUP_KEY_TRANSFORM_SQL: Record<
  GroupKey["transform"] & string,
  (col: string) => string
> = {
  startOfDay: (col) => `date_trunc('day', ${col})`,
};

/** The Drizzle aggregate call for one `select`.  `count` counts ROWS (no
 *  column); the rest take the aggregated column, which is source-row-rooted so
 *  it renders as the plain `schema.<table>.<field>` ref every other predicate
 *  in this file uses. */
function drizzleAggregate(agg: ProjectionAggregateIR, sourceTable: string, col: ColumnOf): string {
  if (agg.op === "count" || !agg.arg) return "count()";
  return `${agg.op}(${aggregateColumn(agg.arg, sourceTable, col)})`;
}

/** The column an aggregation reads, as a Drizzle ref.  The argument arrives
 *  lowered against the source candidate, so `sum(o.qty)` is `this.qty`.
 *
 *  The member name is NOT the schema key in general: drizzle FLATTENS a value
 *  object to one key per leaf (`${f.name}_${voField.name}`, emit/schema.ts), so
 *  `sum(b.amount.amount)` is `schema.bills.amount_amount`.  Emitting the
 *  outermost member here was `TS2339: Property 'amount' does not exist` —
 *  generate-clean, `tsc`-red. */
function aggregateColumn(arg: ExprIR, sourceTable: string, col: ColumnOf): string {
  return `${sourceTable}.${flatColumnKey(col(arg))}`;
}

/** Coerce one Drizzle aggregate result to the projection row's declared wire
 *  type.  Postgres returns `numeric` aggregates as STRINGS through the driver
 *  (and `NULL` over an empty table), so this is load-bearing rather than
 *  cosmetic — an uncoerced `sum` would ship a string where the row declares a
 *  number, or `null` where it declares a value.
 *
 *  `count` is the one operator with a meaningful zero: counting no rows is 0,
 *  not absent.  `sum` over no rows is `NULL` in SQL; Loom's row type decides
 *  whether that surfaces as a zero or as `null`, and a non-optional declared
 *  field means zero. */
function coerceAggregate(sel: AggregateSelect, expr: string): string {
  const c = aggregateCoercion(sel);
  // An INTEGRAL declared field (`int` / `long`, `count` included) is checked
  // against its type's exact range rather than passed through `Number(...)`
  // (M-T5.23 / `D-LONG-AVG-DEFAULTS`).  Two silent narrowings lived here:
  // node stores `long` as a JS `number` (`bigint(col, { mode: "number" })`), so
  // a `bigint` sum past 2^53 came back through `Number("9007199254740993")` as
  // `…92`; and a `sum(int)`/`count(*)` — both bigints in SQL — shipped a value
  // outside the `format: int32` the same field publishes.  The ruling unified
  // the five backends on refusal: a value that does not fit is an ERROR (java
  // wrapped, .NET's cast and python's `Int32` bound already failed).
  const kind = numericKindOf(sel.type);
  if (kind === "int" || kind === "long") {
    const { min, max } = tsIntegerRange(kind);
    const checked = (e: string) => `__intWire(${e}, ${min}, ${max}, ${JSON.stringify(sel.field)})`;
    // `count` is never optional (`AggregateCoercion.optional` excludes it), so
    // the null arm below is the `sum`/`min`/`max`-over-an-empty-table one.
    return c.optional ? `${expr} == null ? null : ${checked(expr)}` : checked(`${expr} ?? 0`);
  }
  // money pins the FIXED wire scale (RS-12) rather than echoing the scale the
  // driver hands back: `sum`/`max`/`min` return the STORED scale (2dp for a
  // `money("10.00")` write) and the empty-table default would ship a bare
  // `"0"`, where this aggregate's own read route sends `.toFixed(4)` (#2549).
  // `Decimal` (not `Number`) because money can exceed float64's exact range.
  if (c.isMoney) {
    return c.optional
      ? `${expr} == null ? null : ${numericEncode(TS_NUMERIC, "money", "projection-read", expr)}`
      : numericEncode(TS_NUMERIC, "money", "projection-read", `${expr} ?? 0`);
  }
  if (c.optional) return `${expr} == null ? null : ${c.asString ? "String" : "Number"}(${expr})`;
  return c.asString ? `String(${expr} ?? "0")` : `Number(${expr} ?? 0)`;
}

/** Whether any projection here has an INTEGRAL aggregate — the gate for the
 *  `__intWire` helper `coerceAggregate` emits calls into.  Same adjacency rule
 *  as the `decimal.js` import below: emitting the call without the definition
 *  is a `TS2304`. */
function anyIntegralAggregate(projections: readonly ProjectionIR[]): boolean {
  return projections.some((p) => {
    const grouped = groupedAggregates(p);
    const aggs = grouped?.aggregates ?? wholeTableAggregates(p) ?? [];
    return aggs.some((a) => {
      const kind = numericKindOf(a.type);
      return kind === "int" || kind === "long";
    });
  });
}

/** A projection `source` that is another read MODEL (a workflow's saga-state row
 *  or a folded projection's `<Proj>Row`) rather than an aggregate — read straight
 *  off the table, with no repository in between.  Module-level so the route
 *  builder and `anyRawInstantSelect` cannot answer it differently. */
const isRawTableSource = (kind?: string): boolean => kind === "workflow" || kind === "projection";

/** Whether any RAW-TABLE-sourced projection here `select`s a `datetime` — the
 *  gate for the canonical-instant helper the two raw-read arms call.  A
 *  `<Proj>Row` / saga-state row hands that column back as a JS `Date` under both
 *  adapters, and emitting the call without the declaration is a `TS2304`, so the
 *  flag and the call sites stay adjacent (`anyMoneyAggregate`'s discipline). */
function anyRawInstantSelect(projections: readonly ProjectionIR[]): boolean {
  return projections.some((p) => {
    if (!isRawTableSource(p.query?.sourceKind)) return false;
    const typeOf = new Map(p.stateFields.map((f) => [f.name, f.type] as const));
    return (p.query?.selects ?? []).some((sel) => {
      const t = typeOf.get(sel.field);
      return !!t && isInstantWireType(t);
    });
  });
}

/** The emitted `__intWire` helper — the ONE place an integral aggregate's range
 *  is enforced in a generated node project.  A module-level function rather
 *  than an inline expression per select so the throw message (and the bound it
 *  names) is written once, the way the elixir emitter keeps `__money_wire/1`. */
const INT_WIRE_HELPER: readonly string[] = [
  "/** An integral aggregate's wire value, or a thrown error when it does not fit.",
  " *",
  " *  `sum(int)` and `count(*)` are BIGINTS in SQL and a `long` column is a",
  " *  bigint too, while this backend carries both as a JS `number` — so a value",
  " *  past the declared type's exact range would be silently rounded (`long`",
  " *  past 2^53) or silently out of contract (an `int` past int32, which this",
  " *  same field publishes as `format: int32`).  Every backend refuses it",
  " *  instead: java throws from `Math.toIntExact`, python's `Int32` bound fails",
  " *  the response model, .NET's cast fails. */",
  "function __intWire(value: unknown, min: number, max: number, field: string): number {",
  "  const n = Number(value);",
  "  if (!Number.isInteger(n) || n < min || n > max) {",
  "    throw new Error(",
  "      `projection field '${field}': integral aggregate ${String(value)} is outside the exact range [${min}, ${max}] of its declared type`,",
  "    );",
  "  }",
  "  return n;",
  "}",
  "",
];

/** Whether any projection here aggregates a `money` column — the gate for the
 *  `decimal.js` import `coerceAggregate` emits calls into.  Emitting the call
 *  without the import is a `TS2304`, so the flag and the import stay adjacent
 *  (the same discipline the elixir emitter applies to `__money_round/1`). */
function anyMoneyAggregate(projections: readonly ProjectionIR[]): boolean {
  const isMoneyType = (t: TypeIR): boolean => {
    const inner = t.kind === "optional" ? t.inner : t;
    return inner.kind === "primitive" && inner.name === "money";
  };
  return projections.some((p) => {
    const grouped = groupedAggregates(p);
    const aggs = grouped?.aggregates ?? wholeTableAggregates(p) ?? [];
    // A money grouping KEY calls the same `Decimal` formatter the aggregates do
    // (`groupKeyWireExpr`), so it must gate the import too — a projection that
    // groups BY money without aggregating any would otherwise emit the call
    // with no import (`TS2304`).
    return (
      aggs.some((a) => aggregateCoercion(a).isMoney) ||
      (grouped?.keys ?? []).some((k) => isMoneyType(k.type))
    );
  });
}

/** The validated grouping key an expression names.  The validator pins every
 *  `group by` entry (and every key select) to a source column, optionally
 *  bucketed by one supported transform (`loom.projection-groupby-key-not-
 *  columnar`), so — mirroring `aggregateColumn` — a miss here is an internal
 *  error, not a fallback. */
function groupKeyOrThrow(e: ExprIR): GroupKey {
  const key = groupKeyOf(e);
  if (key === null) {
    throw new Error("internal: a group-by column must be a source column reference");
  }
  return key;
}

/** The Drizzle expression for one grouping key.  A BARE key is the plain
 *  `schema.<table>.<column>` ref (the column name IS the schema key); a
 *  COMPUTED key routes through the SAME `DRIZZLE_INTRINSIC_SQL` snippet a
 *  where-position intrinsic uses, so the SELECT, GROUP BY and ORDER BY all
 *  carry a byte-identical expression — which is what makes Postgres accept the
 *  grouped select at all (a SELECT expression must match a GROUP BY one). */
function groupKeyExpr(e: ExprIR, sourceTable: string, forSelect = false): string {
  const key = groupKeyOrThrow(e);
  const col = `${sourceTable}.${key.column}`;
  if (!key.transform) return col;
  const snippet = DRIZZLE_INTRINSIC_SQL[GROUP_KEY_TRANSFORM_INTRINSIC[key.transform]];
  if (!snippet) {
    throw new Error(
      `internal: no Drizzle snippet for grouping transform '${key.transform}' — the intrinsic catalogue and the transform table disagree`,
    );
  }
  const sql = snippet(col, []);
  // In the SELECT position the value is READ BACK, so it needs a decoder.
  // Drizzle does NOT apply the driver's type parser to a raw `sql` member: it
  // hands back the wire text verbatim (`"2026-08-01 00:00:00+00"`), NOT a
  // `Date` — a `.toISOString()` on it is a runtime TypeError that no `as Date`
  // cast can catch.  `.mapWith(<column>)` reuses that column's own
  // `mapFromDriverValue`, so a bucketed key decodes exactly like the bare
  // column it was computed from.  GROUP BY / ORDER BY read nothing back, so
  // they stay the plain snippet and keep matching the SELECT byte-for-byte.
  return forSelect ? `${sql}.mapWith(${col})` : sql;
}

/** The runtime TS type a transformed grouping key comes back as.  Drizzle types
 *  a raw `sql` select member `unknown`, so the projection has to re-assert what
 *  the driver actually returns before coercing it to the wire shape —
 *  `date_trunc` over a `timestamp` column still yields a `Date`. */
const GROUP_KEY_TRANSFORM_TS_TYPE: Record<GroupKey["transform"] & string, string> = {
  startOfDay: "Date",
};

/** Coerce one grouping-key column value to the projection row's DECLARED wire
 *  type — the key-side twin of `coerceAggregate`.  A key arrives as whatever
 *  its Drizzle column returns: enum → the wire string already, integer →
 *  number, uuid/text → string — those pass through untouched — but `numeric`
 *  (money/decimal) is a STRING through the driver and `timestamp` a `Date`,
 *  so the numeric family and datetime rewrap to match the row schema. */
function coerceGroupKey(
  sel: GroupKeySelect,
  expr: string,
  key: GroupKey,
  /** `persistence: mikroorm` — a transformed key needs DECODING, not a cast
   *  (see below). */
  usingMikro = false,
): string {
  const optional = sel.type.kind === "optional";
  const inner = sel.type.kind === "optional" ? sel.type.inner : sel.type;
  // A TRANSFORMED key is selected as a raw SQL expression, which neither adapter
  // types — but the two differ in what the DRIVER hands back, and that is a
  // runtime difference a cast cannot paper over:
  //
  //   drizzle   `.mapWith(<column>)` in the select reuses that column's own
  //             `mapFromDriverValue`, so a bucketed timestamp arrives as a
  //             `Date` and only needs its type re-asserted.
  //   mikroorm  a raw QueryBuilder select has no per-column decoder at all, so
  //             `date_trunc(...)` arrives as the wire STRING
  //             ("2026-08-01 00:00:00+00").  `as Date` compiles and then
  //             `.toISOString()` throws `is not a function` at runtime — which
  //             is exactly how this was found (the
  //             `projection-groupby` behavioural case 500'd on the computed
  //             `startOfDay` key while every other shape passed).
  const tsType = key.transform ? GROUP_KEY_TRANSFORM_TS_TYPE[key.transform] : undefined;
  const read = !key.transform
    ? expr
    : usingMikro && tsType === "Date"
      ? `new Date(${expr} as string)`
      : `(${expr} as ${tsType})`;
  const coerced = groupKeyWireExpr(inner, read);
  if (coerced === read) return read;
  return optional ? `${expr} == null ? null : ${coerced}` : coerced;
}

/** The non-null coercion for one grouping key's declared inner type. */
function groupKeyWireExpr(inner: TypeIR, expr: string): string {
  if (inner.kind === "id") return `String(${expr})`;
  if (inner.kind !== "primitive") return expr;
  switch (inner.name) {
    case "int":
      return numericEncode(TS_NUMERIC, "int", "projection-read", expr);
    case "long":
      return numericEncode(TS_NUMERIC, "long", "projection-read", expr);
    case "decimal":
      // `numeric` (decimal) comes back as a string; int/long are already
      // numbers, and `Number` keeps the three shapes on one rule.
      return numericEncode(TS_NUMERIC, "decimal", "projection-read", expr);
    case "money":
      // Wire-carried as a string (`zodForRow`) at the FIXED money scale — the
      // same RS-12 pin the aggregate arm applies (#2549).  A grouping KEY reads
      // the stored column rather than a SQL aggregate, so a bare `String(...)`
      // shipped whatever scale the row was written at; java and .NET already
      // routed their key through the money renderer, so this closes the last
      // three.
      return numericEncode(TS_NUMERIC, "money", "projection-read", expr);
    case "datetime":
      // Same canonical trim the aggregate wire applies (RS-4) — a projection
      // row and an aggregate read must spell the same instant identically.
      return canonicalIsoExpr(expr);
    default:
      return expr;
  }
}

/** One join alias's per-row binding: the loaded-by-id map, the source-row
 *  expression yielding this alias's key, and the per-row const the emitted
 *  handler binds the lookup to. */
interface JoinAlias {
  mapVar: string;
  idRow: string;
  bindVar: string;
  /** Each masked member of the joined producer (`hiddenKey`) → the per-request
   *  flag saying whether the caller sees it. */
  seen?: ReadonlyMap<string, string>;
}

/** Render a `select` expression against the source row `r` and the join alias
 *  maps.  A member access on a join alias (`c.name`, where `c` is a `join
 *  Customer as c on <idRef>`) rewrites to `<bindVar>.<name>` — the per-row
 *  binding of the loaded-by-id aggregate, whose PRESENCE the caller guards
 *  (`joinBindFor`).  Source-candidate reads (`o.id`, bare `lineCount`) lower to
 *  `this`/row refs and render off `r` unchanged. */
function renderProjectionSelect(expr: ExprIR, aliasMap: Map<string, JoinAlias>): string {
  if (expr.kind === "member" && expr.receiver.kind === "ref") {
    const alias = aliasMap.get(expr.receiver.name);
    if (alias) return `${alias.bindVar}.${expr.member}`;
  }
  if (aliasMap.size === 0) return renderTsExpr(expr, { thisName: "r" });
  // A join alias read deeper in the expression (`c.email.length`) renders
  // through the same per-row binding.
  const bindings = new Map([...aliasMap].map(([alias, a]) => [alias, a.bindVar] as const));
  return renderTsExpr(bindJoinAliases(expr, aliasMap), { thisName: "r", matchBindings: bindings });
}

/** `expr` with each reference to a join alias bound to its per-row binding. */
function bindJoinAliases(expr: ExprIR, aliasMap: Map<string, JoinAlias>): ExprIR {
  if (expr.kind === "ref" && aliasMap.has(expr.name))
    return { kind: "ref", name: expr.name, refKind: "match-binding" } as ExprIR;
  return mapExprChildren(expr, (c) => bindJoinAliases(c, aliasMap));
}

/** The condition under which a `select` reading through a join answers null,
 *  or null when it reads the source row only.
 *
 *  - The joined row is absent: the join's bulk load runs through the joined
 *    aggregate's repository and so carries its capability filters and row
 *    scope, and the producer's gate may refuse the whole load.
 *  - The caller does not see a masked field the expression reads: the mask
 *    applies at the source, so every use of the field is null. */
function joinAbsentGuard(expr: ExprIR, aliasMap: Map<string, JoinAlias>): string | null {
  const binds = new Set<string>();
  const hidden = new Set<string>();
  walkExprDeep(expr, (e) => {
    if ((e.kind !== "member" && e.kind !== "method-call") || e.receiver.kind !== "ref") return;
    const alias = aliasMap.get(e.receiver.name);
    if (!alias) return;
    binds.add(`${alias.bindVar} === undefined`);
    const seen = alias.seen?.get(hiddenKey({ name: e.member, call: e.kind === "method-call" }));
    if (seen) hidden.add(`!${seen}`);
  });
  const conds = [...binds, ...hidden];
  return conds.length === 0 ? null : conds.join(" || ");
}

function isIdRef(t: TypeIR): boolean {
  return t.kind === "id" || (t.kind === "optional" && t.inner.kind === "id");
}

/** The uuid-shaped values of `refs`, branded as `aggName` ids. */
function uuidRefs(refs: string, aggName: string): string {
  return `${refs}.filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(x))).map((x) => ${T.Ids}.${aggName}Id(String(x)))`;
}

/** Pick the id-source expression for an auxiliary's bulk load.
 *  Length-1 paths source from the row var (`rows.map(r => r.<f>)`);
 *  length-2+ paths source from the prior map (the auxiliary whose
 *  path is the current path's prefix).
 *
 *  `fromRow` distinguishes the projection source: a `<Proj>Row` read-model
 *  column is nullable `string | null` (not the aggregate's non-nullable branded
 *  `<Agg>Id`), so a first-hop follow off a projection row drops NULLs and
 *  re-brands each value with `Ids.<Agg>Id(...)` before `findManyByIds`.  Later
 *  hops read hydrated aggregates and already hold proper id types. */
export function idsSourceForAux(
  aux: { path: string[]; aggName: string; mapVar: string },
  pathToMap: Map<string, { mapVar: string; aggName: string }>,
  fromRow = false,
): string {
  if (aux.path.length === 1) {
    if (fromRow) {
      return `rows.map((r) => r.${aux.path[0]!}).filter((x): x is string => x !== null).map((x) => ${T.Ids}.${aux.aggName}Id(x))`;
    }
    return `rows.map((r) => r.${aux.path[0]!})`;
  }
  const prevPath = aux.path.slice(0, -1).join(".");
  const prev = pathToMap.get(prevPath);
  if (!prev) return `[]`;
  const finalField = aux.path[aux.path.length - 1]!;
  return `[...${prev.mapVar}.values()].map((a) => a.${finalField})`;
}

/** Zod schema for a projection-output field's TS type.  Decimals stay as
 *  `z.number()`, ids emit as `z.string()`, enum values are emitted
 *  inline as a string-literal union pulled from `enumValues`. */
export function zodForRow(t: TypeIR, enumValues: Map<string, string[]>): string {
  switch (t.kind) {
    // biome-ignore lint/suspicious/noFallthroughSwitchClause: inner switch on the primitive name union is exhaustive (every arm returns)
    case "primitive":
      switch (t.name) {
        case "bytes":
          throw new Error("zod: a `bytes` field stands only on a request record");
        case "int":
        case "long":
          return "z.number().int()";
        case "decimal":
          return "z.number()";
        case "money":
          return "z.string()";
        case "string":
        case "guid":
          return "z.string()";
        case "bool":
          return "z.boolean()";
        case "date":
        case "datetime":
          return "z.string()";
        case "json":
          return "z.unknown()";
        case "AuditEntry":
          // A record that stands only as a queryHandler return, never a
          // projection column (`loom.audit-entry-position`).
          throw new Error("internal: 'AuditEntry' is never a projection column");
        case "File":
          return FILE_REF_ZOD;
        case "duration":
          // A5: expression-only primitive — never a projection-row / wire type.
          throw new Error("internal: 'duration' is expression-only and never reaches a view row");
      }
    /* eslint-disable-next-line no-fallthrough */
    case "id":
      return "z.string()";
    case "enum": {
      const values = enumValues.get(t.name) ?? [];
      const lits = values.map((v) => `"${v}"`).join(", ");
      return values.length > 0 ? `z.enum([${lits}])` : "z.string()";
    }
    case "valueobject":
      return "z.unknown()";
    case "entity":
      return "z.unknown()";
    case "array":
      return `z.array(${zodForRow(t.element, enumValues)})`;
    case "optional":
      return nullishZod(zodForRow(t.inner, enumValues));
    case "action":
    case "slot":
      throw new Error("zodForRow: 'slot' type is UI-only and should not reach a view-row schema.");
    case "genericInstance":
      throw new Error(
        `zodForRow: generic carrier '${t.ctor}' is not emittable yet (P3b); IR-validate should have rejected it.`,
      );
    case "union":
    case "none":
      throw new Error(
        `zodForRow: discriminated unions are not emittable yet (P4); IR-validate should have rejected '${t.kind}'.`,
      );
  }
}
