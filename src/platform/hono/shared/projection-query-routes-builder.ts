import { groupOperand } from "../../../generator/_expr/grouping.js";
import { isLong } from "../../../generator/_expr/js-long.js";
import { ref } from "../../../generator/_imports/symbol.js";
import {
  jsGlobal,
  refType,
  tsDeclSlot,
  tsImportSlot,
  tsLocal,
  tsNamed,
  tsNamespace,
} from "../../../generator/_imports/ts.js";
import { numericKindOf } from "../../../generator/_numeric/codec.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { renderHonoLogCall } from "../../../generator/_obs/render-hono.js";
import {
  camelId,
  DOMAIN_NAMES,
  opProjection,
  tsProjectionFind,
  tsProjectionPageFind,
  tsTableConst,
} from "../../../generator/_symbols/plan.js";
import { aggregateWireRef } from "../../../generator/typescript/aggregate-wire-names.js";
import {
  FILE_REF_ZOD,
  isNullishZod,
  nullishZod,
  tsIntegerRange,
  tsLongRange,
} from "../../../generator/typescript/codec-spelling.js";
import { databaseUnavailableArmLines } from "../../../generator/typescript/database-unavailable-arm.js";
import {
  mikroBypassedFilters,
  mikroFilterSymbols,
} from "../../../generator/typescript/emit/mikroorm.js";
import {
  CONCRETE,
  hiddenKey,
  type PortSourceRead,
  readPortRef,
  rowsMethod,
  sourceMethod,
  sourcePageMethod,
} from "../../../generator/typescript/emit/read-port.js";
import { readOnlyRow } from "../../../generator/typescript/gates-builder.js";
import { storedWire } from "../../../generator/typescript/instance-wire.js";
import {
  aggregateModule,
  authModule,
  barrel,
  NODE_MODULES,
  repositoryModule,
} from "../../../generator/typescript/layout.js";
import { wirePageCall } from "../../../generator/typescript/list-page.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import { openRepository } from "../../../generator/typescript/open-repository.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import { synthProjectionFinds } from "../../../generator/typescript/projection-finds.js";
import {
  answerHeld,
  concreteName,
  type GatheredAccess,
  heldRead,
  recordedAnswer,
  recordsRow,
  recordsState,
  servedArg,
  servedGatheredLines,
  servedRowArg,
  servedSourceRowLines,
} from "../../../generator/typescript/read-record.js";
import { absent, present } from "../../../generator/typescript/record-wire.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import {
  domainTypeRef,
  renderModuleExpr,
} from "../../../generator/typescript/render-module-expr.js";
import {
  hydrateFieldExpr,
  storedUnlikeDomain,
} from "../../../generator/typescript/repository-find-hydrate.js";
import {
  DRIZZLE_INTRINSIC_SQL,
  drizzleOp,
  drizzleScopeCallSymbol,
  type FilterBypass,
  lowerToDrizzleSymbols,
} from "../../../generator/typescript/repository-find-predicate.js";
import {
  canonicalIsoExpr,
  wireProjectionValue,
} from "../../../generator/typescript/repository-wire-builder.js";
import { T, T as TS, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  isUnwritableProjectionRead,
  servesDerivedRoute,
} from "../../../ir/plan/derived-surface.js";
import {
  type GatheredRecord,
  gatheredRecord,
  memberKey,
  recordMembers,
} from "../../../ir/plan/disclosures.js";
import {
  type GatheredSource,
  joinedMembers,
  maskCovers,
  type ProducerReadContract,
  producerReadContract,
} from "../../../ir/plan/gathered-read.js";
import { projectionQueryParams } from "../../../ir/plan/index.js";
import type { ReadMask } from "../../../ir/plan/mask-points.js";
import { queryProjectionRouteStatuses } from "../../../ir/plan/read-route-status.js";
import { readCall } from "../../../ir/plan/read-signature.js";
import { rowScopeDiscriminator } from "../../../ir/plan/row-scope.js";
import { absenceProbe } from "../../../ir/plan/value-object-columns.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  ProjectionAggregateIR,
  ProjectionIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import {
  exprUsesCurrentUser,
  isQueryTimeProjection,
  queryProjectionUsesCurrentUser,
} from "../../../ir/types/loom-ir.js";
import { projectionSourceTable } from "../../../ir/util/inheritance.js";
import { chainedJoinAlias, nullableSelectFields } from "../../../ir/util/join-read.js";
import { declarerIn, mergedFrom } from "../../../ir/util/merge-contexts.js";
import { pagedListReads } from "../../../ir/util/paged-run.js";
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
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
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
import {
  RESPONSE_PRIMITIVE,
  RESPONSE_UUID,
  requiredParam,
  responseKeyZod,
  wireToDomainExpr,
  zodFor,
} from "./routes-builder.js";
import { enumSchemaDecls, valueObjectSchemaDecls, wireSchemaRef } from "./wire-schema-decls.js";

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
//             fragments, and the WHERE reuses `mikroFilterSymbols` (the same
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

/** The repository class of an aggregate. */
const repositoryRef = (agg: string): string =>
  ref(tsNamed(repositoryModule(agg), `${agg}Repository`));

/** The database handle's type. */
const dbTypeOf = (usingMikro: boolean): string =>
  usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;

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
): { readers: string; wires: string | null } | null {
  const projections = (ctx.projections ?? []).filter(isQueryTimeProjection);
  if (projections.length === 0) return null;

  const enumValues = new Map(enumPool(ctx).map((e) => [e.name, e.values] as const));

  // Pre-compute each raw-table-sourced projection's read (table + Drizzle
  // `where`) — a WORKFLOW source reads its persisted saga-state table, a
  // PROJECTION source reads the SOURCE projection's folded `<Proj>Row` read-model
  // table (named `schema.<stem(plural(source))>`, exactly as the folded
  // projection emitter in projection-builder.ts creates it).
  // `lowerToDrizzleSymbols` takes the BARE table name and prepends `schema.` on
  // the column refs itself.
  const rawReads = new Map<string, { table: string; where?: string }>();
  for (const p of projections) {
    if (!isRawTableSource(p.query?.sourceKind) || !p.query?.source) continue;
    const tableBare = tsTableConst(p.query.source);
    let where: string | undefined;
    if (p.query.filter) {
      const lowered = lowerToDrizzleSymbols(p.query.filter, tableBare, ctx);
      if (!lowered) throw new Error(unloweredWhere(p.name));
      where = lowered.expr;
    }
    rawReads.set(p.name, { table: `${TS.schema}.${tableBare}`, where });
  }
  // Aggregation reads — whole-table singletons AND grouped (`group by`)
  // projections: the table is queried DIRECTLY (not through the repository —
  // the point of the shape is to never materialise rows), so the projection's
  // `where` lowers to SQL here exactly as a raw-table source's does.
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
  for (const p of projections) {
    const grouped = groupedAggregates(p);
    const aggregates = grouped?.aggregates ?? wholeTableAggregates(p);
    if (!aggregates || !p.query?.source) continue;
    const { table } = directSourceTable(p, ctx);
    const parts: string[] = [];
    // The source aggregate's read scope: a TPH (`sharedTable`) concrete shares its
    // root's table, so its `kind` scope keeps every sibling's rows out of the
    // aggregate; a projection `from <TPH base>` applies every concrete's own
    // restrictions, kind-guarded; the capability / tenancy / deny filters apply
    // as on the repository arm.  All of it is the source's generated scope
    // helper (`db/read-scopes.ts`), called with the read's `ignoring` clause.
    if (p.query.filter) {
      const lowered = lowerToDrizzleSymbols(p.query.filter, table, ctx);
      if (!lowered) throw new Error(unloweredWhere(p.name));
      parts.push(lowered.expr);
    }
    const scopeCall = scopeCallFor(p, ctx);
    if (scopeCall) parts.push(scopeCall);
    // The producer's read gate on another context's source: a refused caller
    // reads none of its rows.
    const sourceGate = sourceContract(readsOf(p))?.gate;
    if (sourceGate) parts.push(`${renderModuleExpr(sourceGate)} ? undefined : ${TS.sql}\`false\``);
    aggWheres.set(p.name, parts.length > 1 ? `${TS.and}(${parts.join(", ")})` : parts[0]);
  }
  // MikroORM WHERE lowering for the same direct-table shapes: a FilterQuery
  // object built by the shared `mikroFilterSymbols` (the lowering every mikro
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
  // The aggregates a projection may read through a repository: its source and
  // each `join` follow.  A workflow or projection source is a table read
  // directly.  Only such a read, on this context's own database, reaches the
  // dispatcher.
  const repositoryAggs = projections.flatMap((p) => [
    ...(p.query?.source && !isRawTableSource(p.query.sourceKind) ? [p.query.source] : []),
    ...(p.query?.auxiliaries ?? []).map((aux) => aux.aggName),
  ]);
  const usesEvents = projections.some(
    (p) =>
      recordsGathered(p, recordingOf(p, ctx)) ||
      (p.query?.auxiliaries.length ?? 0) > 0 ||
      (!!p.query?.source && !isRawTableSource(p.query.sourceKind) && !fromPortOf(readsOf(p))),
  );
  const enums = enumPool(ctx);
  const valueObjects = valueObjectPool(ctx);

  const lines: string[] = [
    "// Auto-generated.  Do not edit by hand.",
    'import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";',
    tsImportSlot(NODE_MODULES.problemDetails, { order: ["UuidString"] }),
    'import { HTTPException } from "hono/http-exception";',
    tsImportSlot(NODE_MODULES.errors, {
      order: ["DomainError", "AggregateNotFoundError", "ForbiddenError", "ExternHandlerError"],
    }),
    tsImportSlot(barrel("events"), { inlineType: true }),
    tsImportSlot(authModule("middleware")),
    tsImportSlot("@mikro-orm/core"),
    tsImportSlot(barrel("entities")),
    tsImportSlot("drizzle-orm/node-postgres"),
    tsImportSlot(barrel("schema")),
    tsImportSlot("drizzle-orm"),
    tsImportSlot(barrel("read-scopes")),
    tsImportSlot("decimal.js"),
    tsImportSlot(barrel("ids")),
    ...[...new Set(repositoryAggs)].sort().map((agg) => tsImportSlot(repositoryModule(agg))),
    tsImportSlot(barrel("value-objects"), {
      order: [...valueObjects, ...enums].map((t) => t.name),
    }),
    "",
    // The schemas `zodFor` names for a parameter, ahead of the `<Proj>Query`
    // schemas that read them.
    tsDeclSlot(enumSchemaDecls(enums)),
    tsDeclSlot(valueObjectSchemaDecls(valueObjects)),
  ];
  const pagedReads = pagedListReads(ctx).projections;
  // Per-projection row / response schema (the declared `<Proj>Row` shape).
  for (const p of projections) {
    const T = N.type(p.name);
    // A column read through a join answers null when the joined row is absent
    // or its field is hidden from the caller (`joinAbsentGuard`), and one
    // computed from a masked field of the source is null for whoever may not
    // see that.
    const joined = nullableSelectFields(p);
    lines.push(`export const ${queryProjectionRowSchemaName(p)} = z.object({`);
    for (const f of p.wireShape ?? []) {
      const z = f.source === "id" ? responseKeyZod(f.type) : zodForRow(f.type, enumValues);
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
      if (params.some((q) => selectsName(p, q.name)))
        lines.push(`export type ${T}Args = z.infer<typeof ${T}Query>;`);
    }
  }
  lines.push("");

  // One module-scope reader per projection: the derived route calls it, and so
  // does a queryHandler body that reads the projection.
  const routeParts = new Map<string, ProjectionParts>();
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
    if (!pagedReads.has(p.name)) continue;
    const page = emitQueryProjectionRoute(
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
      true,
    );
    lines.push(...page.reader, "");
  }
  lines.push(`export function queryProjectionsRoutes(`);
  lines.push(`  db: ${dbTypeOf(usingMikro)},`);
  lines.push(`  ${usesEvents ? "events" : "_events"}: ${TT.DomainEventDispatcher},`);
  lines.push(`): ${T.OpenAPIHono} {`);
  lines.push(`  const app = ${T.newApp}();`);
  lines.push("");

  for (const p of projections) {
    // Mounted only where the deployable serves it (`servesDerivedRoute`).
    const path = `${API_BASE_PATH}/projections/${snake(p.name)}`;
    if (!servesDerivedRoute(ctx, "get", path, isUnwritableProjectionRead(p))) continue;
    lines.push(...routeParts.get(p.name)!.route.map((l) => `  ${l}`));
    lines.push("");
  }

  lines.push(`  app.onError((err, c) => {`);
  lines.push(...databaseUnavailableArmLines());
  lines.push(`    const traceId = c.get("requestId") ?? "";`);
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
    `    const problem = (status: ${projProblemUnion}, title: string, detail: string, code: string, params?: Parameters<typeof ${T.problemParams}>[2]) => ${T.answerProblem}(c, status, { title, detail, code, ...${T.problemParams}(code, c.req.path, params) }, { "x-request-id": traceId });`,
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
    `    if (err instanceof ${T.ExternHandlerError}) { console.error(err instanceof Error ? err.stack : String(err)); return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId }); }`,
  );
  lines.push(
    // FRAMEWORK fault, not a domain one — hono raises `HTTPException` for the
    // faults it detects itself (a malformed JSON body is the common one, at
    // 400).  Without this arm it falls past every domain check into the
    // generic 500 below, reporting a CLIENT fault as a server fault.
    `    if (err instanceof ${T.HTTPException}) { ${renderHonoLogCall("clientError", "error: err.message, status: err.status")} return ${T.answerProblem}(c, err.status, ${T.frameworkProblemFields}(err.status, err.message), { "x-request-id": traceId }); }`,
  );
  lines.push(`    console.error(err instanceof Error ? err.stack : String(err));`);
  lines.push(
    `    return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId });`,
  );
  lines.push(`  });`);
  lines.push("");
  lines.push(`  return app;`);
  lines.push(`}`);
  const serializers = [...routeParts.values()].flatMap((r) => (r.wire ? [...r.wire, ""] : []));
  return {
    readers: `${lines.join("\n")}\n`,
    wires:
      serializers.length === 0
        ? null
        : [
            "// Auto-generated.  Do not edit by hand.",
            tsImportSlot("decimal.js"),
            "",
            tsDeclSlot(
              [
                { name: INT_WIRE_FN, lines: INT_WIRE_HELPER },
                { name: LONG_WIRE_FN, lines: longWireHelper() },
              ],
              [""],
            ),
            ...serializers,
          ].join("\n"),
  };
}

/** What one projection adds to the two files. */
interface ProjectionParts {
  readonly route: string[];
  readonly reader: string[];
  /** Its row's serializer; null when the source aggregate's own serves. */
  readonly wire: string[] | null;
}

/** The context declaring a query-time projection, and what one row of it leaves
 *  in the trail. */
interface ProjectionRecord {
  readonly home: BoundedContextIR;
  readonly record: GatheredRecord | undefined;
}

function recordingOf(p: ProjectionIR, ctx: EnrichedBoundedContextIR): ProjectionRecord {
  const home = declarerIn(ctx, "projections", p);
  return { home, record: gatheredRecord(p, home, mergedFrom(ctx)) };
}

/** Whether the reader of the query-time projection `p` hands its rows over held
 *  (`HeldRows`). */
export const holdsProjectionRows = (p: ProjectionIR, ctx: EnrichedBoundedContextIR): boolean =>
  recordsGathered(p, recordingOf(p, ctx));

/** Whether what `p`'s reader answers names rows to record, its source's own
 *  included where `p` selects nothing. */
function recordsGathered(p: ProjectionIR, { home, record }: ProjectionRecord): boolean {
  if (record) return true;
  const source = shorthandSource(p, home);
  return (
    !!source &&
    (recordsRow(source, home) || recordsState({ kind: "projection", name: p.name }, home))
  );
}

/** The aggregate whose own rows `p` answers, when it selects nothing. */
function shorthandSource(p: ProjectionIR, home: BoundedContextIR): AggregateIR | undefined {
  const { selects, source, sourceKind } = p.query ?? {};
  if (selects?.length || sourceKind === "workflow" || sourceKind === "projection") return undefined;
  return home.aggregates.find((a) => a.name === source);
}

/** What a row's serializer is handed: the name the row's expressions read it by,
 *  its type, and the expression the reader passes. */
interface RowArg {
  readonly name: string;
  readonly type: string;
  readonly value: string;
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
  /** Render the reader of one page instead of the whole list. */
  paged = false,
): ProjectionParts {
  const recording = recordingOf(p, ctx);
  const T = N.type(p.name);
  const source = p.query!.source!;
  const aggSlug = routeSegmentFor(source);
  // The PHYSICAL column each aggregation argument names — a value-object leaf
  // is a flattened `amount_amount`, not the outermost member.  One resolver per
  // route, shared by the drizzle and mikro arms so they cannot disagree.
  const colOf: ColumnOf = (arg) => aggregateArgColumn(arg, projectionSourceAggregate(p, ctx), ctx);
  const usesUser = queryProjectionUsesCurrentUser(p);
  const out: string[] = [];
  out.push(`${TS.serve}(app,`);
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
  const fromGate = sourceContract(reads)?.gate;
  const fromPort = fromPortOf(reads);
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
  /** The body names the principal: an expression it evaluates reads it. */
  let readerUsesUser = false;
  let readerUsesEvents = false;
  /** The body reads this context's own database. */
  let readerUsesDb = false;
  /** An expression the reader evaluates. */
  const evaluates = <E extends ExprIR | undefined>(e: E): E => {
    readerUsesUser ||= exprUsesCurrentUser(e);
    return e;
  };
  /** The expression awaiting a direct-table `from` query: `query` after
   *  `setup`, or the call of the producer's port when it runs there. */
  const sourceQuery = (setup: readonly string[], query: string): string => {
    if (!fromPort) {
      // MikroORM's `where` reads the ambient principal.
      if (!mikro) evaluates(p.query!.filter);
      evaluates(fromGate);
      readerUsesDb = true;
      body.push(...setup);
      return query;
    }
    // A page is cut from the whole read, which already gave the port its query.
    if (!paged) portSources.push({ projection: p.name, params, setup, query });
    const args = params.map((q) => wireToDomainExpr(q.name, q.type, ctx)).join(", ");
    return `${readPortRef(fromPort.context)}.${sourceMethod(p.name)}(${args})`;
  };
  let wire: string[] | null = null;
  // A field computed from a masked member of the source, decided once: a mask
  // reads the principal alone.
  const flagOf = new Map<string, string>();
  const hidden = new Map(
    (p.query!.rowMasks ?? []).map((m) => {
      const pred = renderModuleExpr(m.seenWhen, {
        thisName: "this",
        principalExpr: "currentUser",
      });
      const flag = flagOf.get(pred) ?? `__sees_${m.field}`;
      flagOf.set(pred, flag);
      return [m.field, flag] as const;
    }),
  );
  /** Whether the caller is shown `member` of the source row, for the read record:
   *  where a field computed from it is.  Undefined when one is shown to everyone. */
  const seesSource = (member: string): string | undefined => {
    const flags = (recording.record?.columns ?? [])
      .filter((c) =>
        c.reads.some((read) => read.alias === undefined && memberKey(read.member) === member),
      )
      .map((c) => hidden.get(c.name));
    if (flags.length === 0 || flags.includes(undefined)) return undefined;
    const any = [...new Set(flags)].join(" || ");
    return any.includes(" || ") ? `(${any})` : any;
  };
  /** Declare the row's serializer and answer the call of it.  `binds` are the
   *  statements its fields read. */
  const rowWire = (
    args: RowArg[],
    fields: readonly RowField[],
    /** Whether the caller sees each masked member the row reads. */
    joinBinds: readonly string[] = [],
    /** The statements naming the row to the answer it goes into. */
    served: readonly string[] = [],
    locals: readonly string[] = [],
  ) => {
    if (hidden.size > 0) readerUsesUser = true;
    const binds = [
      ...joinBinds,
      ...[...flagOf].map(([pred, flag]) => `const ${flag} = currentUser !== null && (${pred});`),
    ];
    const selects = (p.query!.selects ?? []).filter((sel) => !sel.aggregate);
    const scope: RowArg[] = [
      ...args,
      ...params
        .filter((q) => selectsName(p, q.name))
        .map((q) => ({
          name: q.name,
          type: `${refType(tsNamed(NODE_MODULES.queryProjections, `${T}Args`))}[${JSON.stringify(q.name)}]`,
          value: q.name,
        })),
      ...(binds.length > 0 || selects.some((sel) => exprUsesCurrentUser(sel.expr))
        ? [{ name: "currentUser", type: TT.User, value: "currentUser" }]
        : []),
      ...(served.length > 0 ? [servedRowArg()] : []),
    ];
    const name = `${N.stem(p.name)}Wire`;
    wire = [
      `export function ${name}(`,
      ...scope.map((a) => `  ${a.name}: ${a.type},`),
      `) {`,
      ...[...binds, ...locals].map((b) => `  ${b}`),
      ...served,
      `  return ${ref(tsNamed(NODE_MODULES.wire, "wire"))}({`,
      ...fields.map(([name, value]) => {
        const sees = hidden.get(name);
        return `    ${name}: ${sees ? `${sees} ? ${value} : null` : value},`;
      }),
      `  });`,
      `}`,
    ];
    return `${ref(tsNamed(NODE_MODULES.queryProjectionWires, name))}(${scope.map((a) => a.value).join(", ")})`;
  };
  /** The statements naming one row of the projection, and each it is made of. */
  const gatheredLines = (at: (alias: string | undefined) => GatheredAccess): string[] =>
    recording.record ? servedGatheredLines(p.name, recording.home, recording.record, at) : [];
  const records = recordsGathered(p, recording);
  /** `rows`, serialized; held with the rows it names where they are recorded. */
  const kept = (rows: string): string => (records ? heldRead(rows) : rows);
  /** Each source row through `call`.  `binds` are the row's lookups, when one
   *  depends on another and they cannot stand in the call. */
  const eachRow = (call: string, binds: readonly string[] = []): void => {
    if (paged) {
      const row =
        binds.length > 0 ? `(r) => { ${binds.join(" ")} return ${call}; }` : `(r) => ${call}`;
      body.push(`    const projected = ${kept(wirePageCall("rows", row))};`);
      return;
    }
    if (binds.length > 0) {
      const rows = [
        `${ref(tsNamed(NODE_MODULES.wire, "wireList"))}(`,
        `      rows.map((r) => {`,
        ...binds.map((b) => `        ${b}`),
        `        return ${call};`,
        `      }),`,
        `    )`,
      ].join("\n");
      // A line each: the reader's own indent is taken off line by line.
      body.push(...`    const projected = ${kept(rows)};`.split("\n"));
      return;
    }
    body.push(
      `    const projected = ${kept(`${ref(tsNamed(NODE_MODULES.wire, "wireList"))}(rows.map((r) => ${call}))`)};`,
    );
  };
  /** The rows only the whole read can answer, cut to the page. */
  const cutToPage = (query: string): void => {
    body.push(
      `    const matched = await ${query};`,
      `    const total = matched.length;`,
      "    const rows = matched.slice((page - 1) * pageSize, page * pageSize);",
    );
  };
  const OFFSET = ".limit(pageSize).offset((page - 1) * pageSize)";
  const finish = (): ProjectionParts => {
    const gateText = gate ? renderModuleExpr(gate) : "";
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
    const dbType = dbTypeOf(usingMikro);
    // The reader: the declared parameters arrive as one record, the principal
    // as the last argument.
    // A reader whose every read runs in another database's port uses no handle.
    const handleParam = !readerUsesDb ? "_db" : database === undefined ? "db" : "__given";
    const reader = [
      `export async function ${paged ? queryProjectionPageReaderName(p) : queryProjectionReaderName(p)}(`,
      `  ${handleParam}: ${dbType},`,
      `  ${readerUsesEvents ? "events" : "_events"}: ${TT.DomainEventDispatcher},`,
      ...(params.length > 0 ? [`  args: z.infer<typeof ${T}Query>,`] : []),
      ...(paged
        ? ["  { page, pageSize }: { readonly page: number; readonly pageSize: number },"]
        : [`  ${readerUsesUser ? "currentUser" : "_currentUser"}: ${userType},`]),
      `) {`,
      ...(paged && readerUsesUser ? [`  const currentUser = ${TS.requireCurrentUser}();`] : []),
      ...(database === undefined || !readerUsesDb
        ? []
        : [`  const db = ${ownHandle(database, "__given")};`]),
      ...(params.length > 0 ? [`  const { ${params.map((q) => q.name).join(", ")} } = args;`] : []),
      ...body.map((l) => (l.startsWith("  ") ? l.slice(2) : l)),
      `  return projected;`,
      `}`,
    ];
    // The route binds the query string, checks the gate, then calls the reader.
    const gateParams = params.filter((q) => gate !== undefined && namesParam(gate, q.name));
    out.push(`  async (__c) => {`);
    if (params.length > 0) out.push(`    const args = __c.req.valid("query");`);
    if (gateParams.length > 0)
      out.push(`    const { ${gateParams.map((q) => q.name).join(", ")} } = args;`);
    if (routeUsesUser) {
      out.push(
        `    const currentUser = (__c as unknown as { get(k: "currentUser"): ${userType} }).get("currentUser");`,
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
    const read = `await ${queryProjectionReaderName(p)}(${callArgs.join(", ")})`;
    const body200 = records ? recordedAnswer(answerHeld(`(${read})`), p.name, "request") : read;
    out.push(`    return ${ref(tsNamed(NODE_MODULES.wire, "answer"))}(__c, ${body200}, 200);`);
    out.push(`  },`);
    out.push(`);`);
    return { route: out, reader, wire };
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
          `${TS.raw}(${JSON.stringify(`${mikroGroupKeySql(k.expr, alias)} as "${snake(k.field)}"`)})`,
      ),
      ...grouped.aggregates.map(
        (sel) =>
          `${TS.raw}(${JSON.stringify(`${mikroAggregateSql(sel.aggregate, alias, colOf)} as "${snake(sel.field)}"`)})`,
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
      setup.push(`    if (!(${renderModuleExpr(fromGate)})) qb.andWhere({ id: { $in: [] } });`);
    if (mikro.scoped)
      setup.push(`    await qb.applyFilters({${mikro.ignoring ? ` ${mikro.ignoring} ` : ""}});`);
    setup.push(
      `    qb.groupBy([${groupSql.map((g) => `${TS.raw}(${JSON.stringify(g)})`).join(", ")}]);`,
    );
    setup.push(
      `    qb.orderBy([${groupSql.map((g) => `{ [${TS.raw}(${JSON.stringify(g)})]: "asc" }`).join(", ")}]);`,
    );
    const rowType = groupedRowType(grouped, snake);
    // `mapResults: false`.  MikroORM's default result mapping renames DB columns
    // back to ENTITY PROPERTY names, which silently rewrites any select alias
    // that happens to be a real column: a `customer_id` grouping key came back
    // as `customerId`, so reading `r.customer_id` yielded undefined and the wire
    // carried the string "undefined" (found by the
    // `projection-groupby` behavioural case; the aggregate aliases were
    // unaffected precisely because `avg_lines` is not a column).  Verbatim
    // aliases keep the read keyed by what the SELECT actually asked for.
    const query = sourceQuery(setup, `qb.execute<${rowType}[]>("all", false)`);
    if (paged) cutToPage(query);
    else body.push(`    const rows = await ${query};`);
    eachRow(
      rowWire(
        [{ name: "r", type: rowType, value: "r" }],
        [
          ...grouped.keys.map(
            (k): RowField => [
              k.field,
              coerceGroupKey(k, `r.${snake(k.field)}`, groupKeyOrThrow(k.expr), true),
            ],
          ),
          ...grouped.aggregates.map(
            (sel): RowField => [sel.field, coerceAggregate(sel, `r.${snake(sel.field)}`)],
          ),
        ],
      ),
    );
    return finish();
  }
  // WHOLE-TABLE aggregation, mikro edition: the same push-down, one row out.
  if (aggregates && mikro) {
    const rowClass = mikroRowClassFor(p, source);
    const alias = "src";
    const selects = aggregates.map(
      (sel) =>
        `${TS.raw}(${JSON.stringify(`${mikroAggregateSql(sel.aggregate, alias, colOf)} as "${snake(sel.field)}"`)})`,
    );
    const setup: string[] = [];
    setup.push(`    const qb = db.createQueryBuilder(${rowClass}, ${JSON.stringify(alias)});`);
    setup.push(`    qb.select([${selects.join(", ")}]);`);
    if (mikro.where) setup.push(`    qb.where(${mikro.where});`);
    if (fromGate)
      setup.push(`    if (!(${renderModuleExpr(fromGate)})) qb.andWhere({ id: { $in: [] } });`);
    if (mikro.scoped)
      setup.push(`    await qb.applyFilters({${mikro.ignoring ? ` ${mikro.ignoring} ` : ""}});`);
    const rowType = aggregateRowType(aggregates, snake);
    // `mapResults: false` — see the grouped branch above.
    const query = sourceQuery(setup, `qb.execute<${rowType}[]>("all", false)`);
    body.push(`    const [row] = await ${query};`);
    const call = rowWire(
      [{ name: "row", type: `${rowType} | undefined`, value: "row" }],
      aggregates.map((sel) => [sel.field, coerceAggregate(sel, `row?.${snake(sel.field)}`)]),
    );
    body.push(`    const projected = ${call};`);
    return finish();
  }
  if (grouped) {
    const sourceTable = `${TS.schema}.${directSourceTable(p, ctx).table}`;
    const groupCols = grouped.groupBy.map((e) => groupKeyExpr(e, sourceTable)).join(", ");
    const cols = [
      ...grouped.keys.map((k) => `${k.field}: ${groupKeyExpr(k.expr, sourceTable, true)}`),
      ...grouped.aggregates.map(
        (s) => `${s.field}: ${drizzleAggregate(s.aggregate, sourceTable, colOf)}`,
      ),
    ].join(", ");
    const from = `.from(${sourceTable})${aggregateWhere ? `.where(${aggregateWhere})` : ""}.groupBy(${groupCols})`;
    const query = sourceQuery([], `db.select({ ${cols} })${from}.orderBy(${groupCols})`);
    if (paged && fromPort) cutToPage(query);
    else if (paged) {
      body.push(
        `    const groups = db.select({ one: ${TS.sql}\`1\`.as("one") })${from}.as("groups");`,
        `    const [counted] = await db.select({ value: ${drizzleCount()}() }).from(groups);`,
        `    const total = counted?.value ?? 0;`,
        `    const rows = await ${query}${OFFSET};`,
      );
    } else body.push(`    const rows = await ${query};`);
    eachRow(
      rowWire(
        [{ name: "r", type: groupedRowType(grouped, (n) => n), value: "r" }],
        [
          ...grouped.keys.map(
            (k): RowField => [k.field, coerceGroupKey(k, `r.${k.field}`, groupKeyOrThrow(k.expr))],
          ),
          ...grouped.aggregates.map(
            (sel): RowField => [sel.field, coerceAggregate(sel, `r.${sel.field}`)],
          ),
        ],
      ),
    );
    return finish();
  }
  // WHOLE-TABLE AGGREGATION (read-path-architecture.md rev. 8's singleton) —
  // the aggregation pushes DOWN to SQL rather than loading rows and folding
  // them.  This is the whole point of the shape: the naive read is a `SELECT *`
  // over the source table with every row rehydrated into a domain object to
  // produce one integer, which is the scaling failure M-T2.6 removed from
  // `findAll`.  One row out, so the response is the row itself.
  if (aggregates) {
    const sourceTable = `${TS.schema}.${directSourceTable(p, ctx).table}`;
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
    const call = rowWire(
      [
        {
          name: "row",
          type: `${aggregateRowType(aggregates, (n) => n)} | undefined`,
          value: "row",
        },
      ],
      aggregates.map((sel) => [sel.field, coerceAggregate(sel, `row?.${sel.field}`)]),
    );
    body.push(`    const projected = ${call};`);
    return finish();
  }
  // alias → { mapVar, idRow } — the loaded-map var and the source-row expression
  // that yields this alias's key (the join's `on <idRef>`, rendered off `r`).
  const aliasMap = new Map<string, JoinAlias>();
  const readsModel = p.query!.sourceKind === "projection";
  const readModelKey = readsModel
    ? ctx.projections.find((q) => q.name === source)?.correlationField
    : undefined;
  /** The serializer over a row read straight off a table, as the store holds it.
   *  A selected column goes out the way an instance row's does; an expression is
   *  computed on the domain values of the columns it reads. */
  const storedRowWire = (type: string): string => {
    const values = storedValues(p, ctx, readModelKey);
    return rowWire(
      [{ name: "r", type, value: "r" }],
      (p.query!.selects ?? []).map((sel): RowField => {
        const e = evaluates(sel.expr);
        const t = rowFieldType.get(sel.field);
        const column = sourceColumn(e);
        if (!t || column === undefined) {
          const rendered = renderModuleExpr(e, { thisName: values ? STORED_VALUES : "r" });
          const operand = groupOperand(rendered, e, { parent: "postfix" });
          const encoded = t ? wireProjectionValue(operand, t, ctx, false) : operand;
          return [sel.field, encoded === operand ? rendered : encoded];
        }
        // Every column of a read model but its key is nullable, whatever its
        // field declares.
        const optional = t.kind === "optional";
        const nullable = readsModel && column !== readModelKey;
        const unset = nullable ? refusal(sel.field) : undefined;
        return [sel.field, storedWire(column, t, optional, nullable, ctx, unset)];
      }),
      [],
      gatheredLines(() => ({ row: "r", sees: seesSource })),
      values ? [`const ${STORED_VALUES} = ${values};`] : [],
    );
  };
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
  if (rawRead) readerUsesDb = true;
  if (mikro && rawRead) {
    const rowClass = mikroRowClassFor(p, source);
    const filters = mikro.ignoring ? [`filters: { ${mikro.ignoring} }`] : [];
    if (paged) {
      const orderBy = rawTableKey(p, ctx)
        .map((c) => `${c}: "asc"`)
        .join(", ");
      const options = [
        ...filters,
        `orderBy: { ${orderBy} }`,
        "limit: pageSize",
        "offset: (page - 1) * pageSize",
      ].join(", ");
      body.push(
        `    const [rows, total] = await db.findAndCount(${rowClass}, ${mikro.where ?? "{}"}, { ${options} });`,
      );
    } else {
      const options = filters.length > 0 ? `, { ${filters.join(", ")} }` : "";
      body.push(`    const rows = await db.find(${rowClass}, ${mikro.where ?? "{}"}${options});`);
    }
    eachRow(storedRowWire(refType(tsNamed(barrel("entities"), mikroRowClassName(p, source)))));
    return finish();
  }
  if (rawRead) {
    evaluates(p.query!.filter);
    // RAW-TABLE source (WORKFLOW saga-state table or a folded PROJECTION's
    // `<Proj>Row` read-model table): read the table directly (no repository, no
    // `join` follows — validator-gated), applying the `where` in SQL.  The
    // `select` projection below reads the source row fields off each row exactly
    // like an aggregate candidate.
    const from = `.from(${rawRead.table})${rawRead.where ? `.where(${rawRead.where})` : ""}`;
    if (paged) {
      const orderBy = rawTableKey(p, ctx)
        .map((c) => `${rawRead.table}.${c}`)
        .join(", ");
      body.push(
        `    const [counted] = await db.select({ value: ${drizzleCount()}() })${from};`,
        `    const total = counted?.value ?? 0;`,
        `    const rows = await db.select()${from}.orderBy(${orderBy})${OFFSET};`,
      );
    } else body.push(`    const rows = await db.select()${from};`);
    eachRow(
      storedRowWire(
        `typeof ${refType(tsNamespace(barrel("schema"), "schema"))}.${tsTableConst(source)}.$inferSelect`,
      ),
    );
    return finish();
  }
  // A source in another database is read by its context's port; what is joined
  // to it, unless that is too, is read here.
  if (!fromPort || p.query!.joins.some((j) => !joinPorts.has(j.alias))) {
    readerUsesEvents = true;
    readerUsesDb = true;
  }
  const openSource = (events: string): string =>
    `    const repo = ${openRepository(repositoryRef(source), "db", events)};`;
  if (!fromPort) body.push(openSource("events"));
  // An abstract base merges its concretes' reads, so its page is cut from them.
  const merged = projectionSourceAggregate(p, ctx)?.isAbstract === true;
  const findName = paged && !merged ? tsProjectionPageFind(p.name) : tsProjectionFind(p.name);
  const find = synthProjectionFinds(source, ctx).find((f) => f.name === findName);
  if (!find) throw new Error(`internal: no read is synthesised for projection '${p.name}'`);
  // The reader binds `currentUser` when the call takes it or a join gate or
  // `select` names it.
  const read = readCall(find, {
    // The port's method takes the parameters as domain values already.
    declared: (param) => (fromPort ? param.name : wireToDomainExpr(param.name, param.type, ctx)),
    page:
      paged && !merged
        ? (control) => ({ page: "page", pageSize: "pageSize", sort: '"id"', dir: '"asc"' })[control]
        : null,
    principal: () => "currentUser",
    evaluated: [
      fromPort ? undefined : fromGate,
      ...(p.query!.selects ?? []).map((sel) => sel.expr),
      ...p.query!.joins.flatMap((j) => [j.idRef, joinContracts.get(j.alias)?.gate]),
    ],
  });
  const pageRead = paged && !merged;
  // The producer's read gate on another context's source: a refused caller reads
  // none of its rows.
  const gated = (query: string): string =>
    fromGate
      ? `(${renderModuleExpr(fromGate)} ? ${query} : ${pageRead ? "{ items: [], total: 0 }" : "[]"})`
      : query;
  let call = gated(`repo.${find.name}(${read.args.join(", ")})`);
  if (fromPort) {
    const method = pageRead ? sourcePageMethod(p.name) : sourceMethod(p.name);
    const window = pageRead ? PAGE_WINDOW : [];
    if (pageRead || !paged)
      portSources.push({
        projection: p.name,
        method,
        params: [...params, ...window],
        setup: [openSource(TS.NoopDomainEventDispatcher)],
        query: call,
      });
    const args = [
      ...params.map((q) => wireToDomainExpr(q.name, q.type, ctx)),
      ...window.map((w) => w.name),
    ];
    call = `${readPortRef(fromPort.context)}.${method}(${args.join(", ")})`;
    readerUsesUser = [
      ...(p.query!.selects ?? []).map((sel) => sel.expr),
      ...p.query!.joins.flatMap((j) => [j.idRef, joinContracts.get(j.alias)?.gate]),
    ].some((e) => exprUsesCurrentUser(e));
  } else readerUsesUser = read.bindsPrincipal;
  if (!paged) body.push(`    const rows = await ${call};`);
  else if (merged) cutToPage(call);
  else body.push(`    const { items: rows, total } = await ${call};`);
  // Bulk-load every `join` follow (dependency-ordered), then project.  Each
  // join binds an ALIAS (`c`) to the loaded-by-id map; a `select` reads through
  // that alias (`c.name`), rewritten to `<mapVar>.get(<idRowExpr> as string)!`.
  const joinArgs: RowArg[] = [];
  /** Whether the caller sees each masked field of a joined row, decided in the
   *  row's serializer. */
  const seenBinds: string[] = [];
  /** The same, by flag: a join keyed off an earlier one asks it in the reader. */
  const flags = new Map<string, string>();
  // Two joins may read the same aggregate: they share its repository and each
  // keep their own map.
  const declared = new Set<string>();
  const joins = p.query!.joins;
  const auxes = p.query!.auxiliaries;
  for (let i = 0; i < auxes.length; i++) {
    const aux = auxes[i]!;
    const join = joins[i]!;
    // Numbered, not named by the alias: an author's name stays out of the
    // reader's own locals.
    const nth = auxes.slice(0, i).filter((a) => a.mapVar === aux.mapVar).length;
    const mapVar = nth === 0 ? aux.mapVar : `${aux.mapVar}${nth + 1}`;
    // An optional join reference (`join V as v on o.vault`, `vault: V id?`)
    // is absent on some rows; only present ids are loaded.
    const optionalRef = join.idRef.kind === "member" && join.idRef.memberType.kind === "optional";
    const refs = optionalRef
      ? `${joinIdsSource(join.idRef, aliasMap)}.filter((x) => x != null)`
      : joinIdsSource(join.idRef, aliasMap);
    // A row's `tenantId` is a plain string: it names a registry row only when it
    // is a uuid; anything else matches none and must not reach the id column.
    const idsSource =
      join.idRef.kind === "member" && !isIdRef(join.idRef.memberType)
        ? uuidRefs(refs, aux.aggName)
        : refs;
    const port = joinPorts.get(join.alias);
    if (port) {
      const read = `${mapVar}Read`;
      const seq = aliasMap.size;
      const bindVar = `__${N.stem(aux.aggName)}__${seq}`;
      body.push(
        `    const ${read} = await ${readPortRef(port.context)}.${rowsMethod(aux.aggName)}(${idsSource});`,
      );
      const seenArgs: RowArg[] = [];
      const seen = new Map<string, string>();
      for (const m of usedMasks(port.masks, p, join.alias)) {
        const v = `__sees${aux.aggName}${N.type(m.name)}__${seq}`;
        seenArgs.push({
          name: v,
          type: "boolean",
          value: `!${read}.hidden.has(${JSON.stringify(hiddenKey(m))})`,
        });
        seen.set(hiddenKey(m), v);
      }
      // The port answers only the members its readers use, a withheld one
      // already emptied there.
      const recorded = recording.record?.sources.find((s) => s.alias === join.alias);
      const members = [
        ...new Set([
          ...joinedMembers(p, join.alias).map((m) => (m.call ? m.name : N.prop(m.name))),
          ...(recorded ? recordMembers(recorded).map((m) => N.prop(m)) : []),
        ]),
      ].map((m) => JSON.stringify(m));
      const concrete = recorded && port.aggregate.isAbstract ? ` & { ${CONCRETE}: string }` : "";
      const picked = `Pick<${rowTypeOf(aux.aggName, ctx)}, ${members.join(" | ") || "never"}>`;
      joinArgs.push(
        {
          name: bindVar,
          type: concrete ? `(${picked}${concrete}) | undefined` : `${picked} | undefined`,
          value: bindVar,
        },
        ...seenArgs,
      );
      for (const a of seenArgs) flags.set(a.name, a.value);
      aliasMap.set(join.alias, {
        mapVar: `${read}.rows`,
        idRow: renderProjectionSelect(join.idRef, aliasMap),
        idAbsent: joinAbsentGuard(join.idRef, aliasMap),
        bindVar,
        seen,
      });
      continue;
    }
    const repoVar = `${N.stem(aux.aggName)}Repo`;
    if (!declared.has(repoVar)) {
      declared.add(repoVar);
      body.push(
        `    const ${repoVar} = ${openRepository(repositoryRef(aux.aggName), "db", "events")};`,
      );
    }
    const load = `(await ${repoVar}.findManyByIds(${idsSource})).map((a) => [a.id as string, a])`;
    // The joined producer's read gate: a refused caller loads none of its rows,
    // so every field read through the join is empty.
    const contract = joinContracts.get(join.alias);
    body.push(
      contract?.gate
        ? `    const ${mapVar} = new ${jsGlobal("Map")}(${renderModuleExpr(contract.gate)} ? ${load} : []);`
        : `    const ${mapVar} = new ${jsGlobal("Map")}(${load});`,
    );
    const seq = aliasMap.size;
    const bindVar = `__${N.stem(aux.aggName)}__${seq}`;
    // The joined producer's masks: whether the caller sees each masked
    // field, decided once per request (a mask predicate reads only the
    // principal).
    const seen = new Map<string, string>();
    for (const m of contract?.masks ?? []) {
      // A `function` is masked only where the projection calls it.
      if (m.call && usedMasks([m], p, join.alias).length === 0) continue;
      const v = `__sees${aux.aggName}${N.type(m.name)}__${seq}`;
      const pred = renderModuleExpr(m.seenWhen, {
        thisName: "this",
        principalExpr: "currentUser",
      });
      const sees = `currentUser !== null && (${pred})`;
      flags.set(v, sees);
      seenBinds.push(`const ${v} = ${sees};`);
      readerUsesUser = true;
      seen.set(hiddenKey(m), v);
    }
    joinArgs.push({
      name: bindVar,
      type: `${rowTypeOf(aux.aggName, ctx)} | undefined`,
      value: bindVar,
    });
    aliasMap.set(join.alias, {
      mapVar,
      idRow: renderProjectionSelect(join.idRef, aliasMap),
      idAbsent: joinAbsentGuard(join.idRef, aliasMap),
      // One PER-ROW binding of the looked-up aggregate, so the presence test
      // and the read share a single `Map.get` (the .NET twin's `out var __j0`).
      bindVar,
      seen,
    });
  }
  const rowAt = (alias: string | undefined): GatheredAccess => {
    const join = alias === undefined ? undefined : aliasMap.get(alias);
    if (!join) return { row: "r", sees: seesSource };
    const port = joinPorts.has(alias!) ? { concrete: `${join.bindVar}.${CONCRETE}` } : {};
    return { row: join.bindVar, sees: (m) => join.seen?.get(m), ...port };
  };
  const answered = shorthandSource(p, recording.home);
  const served = (p.wireShape ?? []).map((f) => f.name);
  /** A row that is its source's own, named as the projection's. */
  const ownRow = (row: string): string[] =>
    answered && recordsState({ kind: "projection", name: p.name }, recording.home)
      ? servedSourceRowLines(JSON.stringify(p.name), recording.home, answered, row, served)
      : [];
  /** The same row, of an abstract base, named as the concrete it is. */
  const sourceRow = (row: string): string[] =>
    answered && recordsRow(answered, recording.home)
      ? servedSourceRowLines(
          concreteName(answered, recording.home, row),
          recording.home,
          answered,
          row,
          served,
        )
      : [];
  const sourceWire = (row: string): string =>
    `${aggregateWireRef(source)}(${row}${answered && recordsRow(answered, recording.home) ? servedArg : ""})`;
  if ((p.query!.selects?.length ?? 0) === 0) {
    // SHORTHAND (no `select`): the row IS the source aggregate's response, so
    // the aggregate's own serializer writes it.  An abstract base has none for
    // its own fields alone: a concrete's names more than the row declares.
    if (projectionSourceAggregate(p, ctx)?.isAbstract) {
      eachRow(
        rowWire(
          [{ name: "r", type: rowTypeOf(source, ctx), value: "r" }],
          (p.wireShape ?? []).map((f): RowField => {
            const at = `r.${f.name}`;
            const value =
              f.source === "id"
                ? `${at} as string`
                : wireProjectionValue(at, present(f.type), ctx, false);
            return [f.name, absent(f) ? `${at} == null ? null : ${value}` : value];
          }),
          [],
          [...ownRow("r"), ...sourceRow("r")],
        ),
      );
    } else if (ownRow("r").length > 0) {
      const name = `${N.stem(p.name)}Wire`;
      wire = [
        `export function ${name}(r: ${rowTypeOf(source, ctx)}, ${servedRowArg().name}: ${servedRowArg().type}) {`,
        ...ownRow("r"),
        `  return ${sourceWire("r")};`,
        "}",
      ];
      eachRow(`${ref(tsNamed(NODE_MODULES.queryProjectionWires, name))}(r${servedArg})`);
    } else {
      eachRow(sourceWire("r"));
    }
  } else {
    const fields = (p.query!.selects ?? []).map((s): RowField => {
      const rendered = renderProjectionSelect(evaluates(s.expr), aliasMap);
      const t = rowFieldType.get(s.field);
      // DOMAIN values (a hydrated aggregate, or a joined one) — so this is
      // the aggregate's own `toWire` renderer, not the column table below.
      // Grouped first: its wire form reads members off it, and of `c ? a : b`
      // would read the last branch's alone.
      const operand = groupOperand(rendered, s.expr, { parent: "postfix" });
      const wrapped = t ? wireProjectionValue(operand, t, ctx, false) : rendered;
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
      return [s.field, absent ? `${absent} ? null : ${wrapped}` : wrapped];
    });
    // One lookup per alias per row, shared by every field that reads through it.
    const lookups = new Map(
      [...aliasMap.values()].map((a) => [
        a.bindVar,
        `${a.idAbsent ? `${a.idAbsent} ? undefined : ` : ""}${a.mapVar}.get(${a.idRow} as string)`,
      ]),
    );
    const row: RowArg = { name: "r", type: rowTypeOf(source, ctx), value: "r" };
    const chained = [...aliasMap.values()].filter((a) => a.idAbsent !== null);
    if (chained.length > 0) {
      // A key read off an earlier join needs that row, and the caller's right to
      // see the key on it, before the lookup.
      for (const [flag, sees] of flags) {
        if (chained.some((a) => a.idAbsent!.includes(`!${flag}`)))
          body.push(`    const ${flag} = ${sees};`);
      }
      eachRow(
        rowWire([row, ...joinArgs], fields, seenBinds, gatheredLines(rowAt)),
        [...lookups].map(([name, value]) => `const ${name} = ${value};`),
      );
    } else {
      const inline = joinArgs.map((a) => ({ ...a, value: lookups.get(a.value) ?? a.value }));
      eachRow(rowWire([row, ...inline], fields, seenBinds, gatheredLines(rowAt)));
    }
  }
  return finish();
}

/** A field of the served row, and the expression that answers it. */
type RowField = readonly [name: string, value: string];

/** What the port's paged read of a source takes after the projection's own
 *  parameters. */
const PAGE_WINDOW: readonly { name: string; type: TypeIR }[] = ["page", "pageSize"].map((name) => ({
  name,
  type: { kind: "primitive", name: "int" },
}));

/** An aggregate's class, in a type position. */
/** The row a repository answers: read-only, or for an abstract base the union of its
 *  concretes' (`buildBaseUnionFile`). */
const rowTypeOf = (name: string, ctx: BoundedContextIR): string => {
  const agg = ctx.aggregates.find((a) => a.name === name);
  return agg && !agg.isAbstract
    ? readOnlyRow(agg, ctx)
    : refType(tsNamed(aggregateModule(name), name));
};

/** The type of one row of a whole-table aggregation, its columns keyed by
 *  `key(field)`.  The driver answers a wide aggregate as text, and NULL over no
 *  rows. */
const aggregateRowType = (
  aggregates: readonly AggregateSelect[],
  key: (field: string) => string,
): string =>
  `{ ${aggregates.map((a) => `${key(a.field)}: string | number${readsLong(a) ? " | bigint" : ""} | null`).join("; ")} }`;

/** `min` / `max` of a `long` column comes back as the column's own type. */
const readsLong = (a: AggregateSelect): boolean =>
  isLong(a.type) && (a.aggregate.op === "min" || a.aggregate.op === "max");

/** The type of one row of a grouped aggregation.  A transformed key is a raw SQL
 *  expression, which neither adapter types. */
function groupedRowType(
  g: { keys: readonly GroupKeySelect[]; aggregates: readonly AggregateSelect[] },
  key: (field: string) => string,
): string {
  const keys = g.keys.map((k) => {
    const type = groupKeyOrThrow(k.expr).transform
      ? "unknown"
      : `${groupKeyStoredType(present(k.type))}${keyIsNullable(k) ? " | null" : ""}`;
    return `${key(k.field)}: ${type}`;
  });
  return `{ ${[...keys, aggregateRowType(g.aggregates, key).slice(2, -2)].join("; ")} }`;
}

/** What a grouping column holds: an enum, an id and a `numeric` are text. */
function groupKeyStoredType(t: TypeIR): string {
  if (t.kind !== "primitive" || t.name === "money" || t.name === "decimal") return "string";
  return renderTsType(t);
}

/** The row a stored-row serializer computes on, in domain form. */
const STORED_VALUES = "__row__0";

/** The stored row `r` with every column a computed `select` of `p` reads in its
 *  domain form, or undefined when each already is.
 *
 *  Every column of a read model but its `key` can hold NULL: one declared
 *  required is refused when it does. */
function storedValues(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  key: string | undefined,
): string | undefined {
  const { source, sourceKind, selects = [] } = p.query!;
  const readModel = sourceKind === "projection";
  const fields = (readModel ? ctx.projections : ctx.workflows).find(
    (d) => d.name === source,
  )?.stateFields;
  const reads = new Set<string>();
  for (const sel of selects) {
    if (sourceColumn(sel.expr) !== undefined) continue;
    walkExprDeep(sel.expr, (e) => {
      const column = sourceColumn(e);
      if (column !== undefined) reads.add(column);
    });
  }
  const values = (fields ?? []).flatMap((f) => {
    if (!reads.has(f.name)) return [];
    const nullable = readModel && f.name !== key && !absent(f);
    if (!nullable && !storedUnlikeDomain(f.type, ctx)) return [];
    const value = hydrateFieldExpr(f, "r", ctx, nullable, domainTypeRef);
    if (!nullable) return [`${f.name}: ${value}`];
    const leaves = absenceProbe(f.name, f.type, ctx).map((l) => l.prop);
    const unset = (leaves.length > 0 ? leaves : [f.name]).map((c) => `r.${c} == null`);
    return [`${f.name}: ${unset.join(" && ")} ? ${refusal(f.name)} : ${value}`];
  });
  return values.length === 0 ? undefined : `{ ...r, ${values.join(", ")} }`;
}

/** The column of the source row `e` names, when it is that and nothing more. */
function sourceColumn(e: ExprIR): string | undefined {
  if (e.kind === "member" && e.receiver.kind === "this") return e.member;
  return e.kind === "ref" && e.refKind === "this-prop" ? e.name : undefined;
}

/** The answer to a value that is absent where the row declares `field` required. */
const refusal = (field: string): string =>
  `${ref(tsNamed(NODE_MODULES.wire, "noValue"))}(${JSON.stringify(field)})`;

/** Whether the column a grouping key reads can hold NULL. */
function keyIsNullable(k: GroupKeySelect): boolean {
  const e = k.expr;
  const source = e.kind === "member" ? e.memberType : e.kind === "ref" ? e.type : undefined;
  return k.type.kind === "optional" || source?.kind === "optional";
}

/** True when a `select` of `p` reads the parameter `name`. */
const selectsName = (p: ProjectionIR, name: string): boolean =>
  (p.query?.selects ?? []).some((sel) => !sel.aggregate && namesParam(sel.expr, name));

/** True when `e` reads the parameter `name`. */
function namesParam(e: ExprIR, name: string): boolean {
  let found = false;
  walkExprDeep(e, (x) => {
    found ||= x.kind === "ref" && x.refKind === "param" && x.name === name;
  });
  return found;
}

/** `readQuery<P>` — the module-scope reader of a query-time projection: the
 *  derived route and a queryHandler body both call it. */
export function queryProjectionReaderName(p: { name: string }): string {
  return `readQuery${N.type(p.name)}`;
}

/** The zod schema of one row of a query-time projection. */
export function queryProjectionRowSchemaName(p: { name: string }): string {
  return `${N.type(p.name)}Row`;
}

/** `readQuery<P>Page` — the reader of one page of a query-time projection's rows. */
export function queryProjectionPageReaderName(p: { name: string }): string {
  return `${queryProjectionReaderName(p)}Page`;
}

/** `count()`, drizzle's row count. */
const drizzleCount = (): string => ref(tsNamed("drizzle-orm", "count"));

/** The key columns of a workflow or projection source's table: the order its
 *  rows page in. */
function rawTableKey(p: ProjectionIR, ctx: EnrichedBoundedContextIR): string[] {
  const { source, sourceKind } = p.query!;
  const key = (sourceKind === "projection" ? ctx.projections : ctx.workflows).find(
    (d) => d.name === source,
  )?.correlationField;
  if (!key) throw new Error(`internal: '${source}', read by projection '${p.name}', has no key`);
  return [key];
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
  return ref(tsNamed(barrel("entities"), mikroRowClassName(p, source)));
}

function mikroRowClassName(p: ProjectionIR, source: string): string {
  const kind = p.query?.sourceKind;
  // An aggregate source reads its own Row — a TPH concrete's subclass schema,
  // which the ORM scopes to its `kind`, or the TPH root's, which reads the whole
  // hierarchy through every subtype's guarded filters.
  const name = kind === "workflow" || kind === "projection" ? N.type(source) : source;
  return `${name}Row`;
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
  return mikroFilterSymbols(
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

/** The masks over the members projection `p` reads off its join `alias`. */
function usedMasks(masks: readonly ReadMask[], p: ProjectionIR, alias: string): ReadMask[] {
  const members = joinedMembers(p, alias);
  return masks.filter((m) => members.some((r) => maskCovers(m, r)));
}

/** The projection's `from` source, when another database's port reads it. */
function fromPortOf(reads: readonly GatheredSource[]): GatheredSource | undefined {
  const from = reads.find((s) => s.role === "from");
  return from?.form === "readPort" ? from : undefined;
}

/** The producer's read contract on the projection's `from` source. */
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
function scopeCallFor(p: ProjectionIR, ctx: EnrichedBoundedContextIR): string | null {
  const agg = projectionSourceAggregate(p, ctx);
  if (!agg) return null;
  return drizzleScopeCallSymbol(agg, ctx, { ignoring: projectionBypass(p) });
}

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
  if (agg.op === "count" || !agg.arg) return `${drizzleOp("count")}()`;
  return `${drizzleOp(agg.op)}(${aggregateColumn(agg.arg, sourceTable, col)})`;
}

/** The column an aggregation reads, as a Drizzle ref.  The argument arrives
 *  lowered against the source candidate, so `sum(o.qty)` is `this.qty`.
 *
 *  The member name is NOT the schema key in general: drizzle FLATTENS a value
 *  object to one key per leaf (`nestedKey`, emit/schema.ts), so
 *  `sum(b.amount.amount)` is `schema.bills.amountAmount`.  Emitting the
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
  // An integral declared field (`count` included) is checked against its type's
  // range (`D-LONG-AVG-DEFAULTS`): `sum(int)` and `count(*)` are bigints in SQL,
  // so a value can outgrow the `format: int32` the field publishes, and a sum of
  // `long` is a `numeric`.  A value that does not fit is an error.
  const kind = numericKindOf(sel.type);
  if (kind === "int" || kind === "long") {
    const { min, max } = tsIntegerRange();
    const checked = (e: string) =>
      kind === "long"
        ? `${LONG_WIRE}(${e}, ${JSON.stringify(sel.field)})`
        : `${INT_WIRE}(${e}, ${min}, ${max}, ${JSON.stringify(sel.field)})`;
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

/** A projection `source` that is another read MODEL (a workflow's saga-state row
 *  or a folded projection's `<Proj>Row`) rather than an aggregate — read straight
 *  off the table, with no repository in between. */
const isRawTableSource = (kind?: string): boolean => kind === "workflow" || kind === "projection";

/** The emitted `__intWire` helper — the ONE place an integral aggregate's range
 *  is enforced in a generated node project.  A module-level function rather
 *  than an inline expression per select so the throw message (and the bound it
 *  names) is written once, the way the elixir emitter keeps `__money_wire/1`. */
const INT_WIRE_FN = "__intWire";
const INT_WIRE = ref(tsLocal(INT_WIRE_FN));
const INT_WIRE_HELPER: readonly string[] = [
  "/** An integral aggregate's wire value; throws when it does not fit.",
  " *",
  " *  `sum(int)`, `count(*)` and a `long` column are bigints in SQL and a JS",
  " *  `number` here, so a value past the declared type's range would be rounded",
  " *  (`long` past 2^53) or break the published contract (`int` past int32). */",
  "function __intWire(value: unknown, min: number, max: number, field: string): number {",
  "  const n = Number(value);",
  "  if (!Number.isInteger(n) || n < min || n > max) {",
  "    throw new Error(",
  "      `projection field '${field}': integral aggregate ${String(value)} is outside the exact range [${min}, ${max}] of its declared type`,",
  "    );",
  "  }",
  "  return n;",
  "}",
];

/** The emitted `__longWire` helper: an aggregate declared `long`, range-checked
 *  and spelled as its digits. */
const LONG_WIRE_FN = "__longWire";
const LONG_WIRE = ref(tsLocal(LONG_WIRE_FN));
function longWireHelper(): readonly string[] {
  const { min, max } = tsLongRange();
  return [
    "/** A 64-bit aggregate's wire value; throws when it does not fit.",
    " *",
    " *  The driver answers a sum of bigints as the text of a `numeric`. */",
    "function __longWire(value: unknown, field: string): string {",
    `  const n = ${numericEncode(TS_NUMERIC, "long", "repo-read", "value as string | number | bigint")};`,
    `  if (n < ${min} || n > ${max}) {`,
    "    throw new Error(`projection field '${field}': integral aggregate ${String(value)} is outside the range of its declared type`);",
    "  }",
    `  return ${numericEncode(TS_NUMERIC, "long", "dto-map", "n")};`,
    "}",
  ];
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
  if (inner.kind === "enum")
    return `${expr} as ${refType(tsNamed(barrel("value-objects"), inner.name))}`;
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
  /** When the key is read off an earlier join: the condition under which that
   *  row, or the key on it, is not there for the caller. */
  idAbsent: string | null;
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
  if (aliasMap.size === 0) return renderModuleExpr(expr, { thisName: "r" });
  // A join alias read deeper in the expression (`c.email.length`) renders
  // through the same per-row binding.
  const bindings = new Map([...aliasMap].map(([alias, a]) => [alias, a.bindVar] as const));
  return renderModuleExpr(bindJoinAliases(expr, aliasMap), {
    thisName: "r",
    matchBindings: bindings,
  });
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

/** Every id a join's bulk load reads: its key off the source rows, or off the
 *  loaded rows of the earlier join it chains from. */
function joinIdsSource(idRef: ExprIR, aliasMap: Map<string, JoinAlias>): string {
  const from = chainedJoinAlias(idRef, aliasMap);
  if (from === undefined) return `rows.map((r) => ${renderModuleExpr(idRef, { thisName: "r" })})`;
  const key = renderModuleExpr(bindJoinAliases(idRef, aliasMap), {
    thisName: "r",
    matchBindings: new Map([[from, "a"]]),
  });
  return `[...${aliasMap.get(from)!.mapVar}.values()].map((a) => ${key})`;
}

/** Zod schema for a projection-output field's TS type.  Decimals stay as
 *  `z.number()`, ids emit as a `uuid` string, enum values are emitted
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
        case "decimal":
        case "money":
        case "string":
        case "guid":
        case "bool":
        case "date":
        case "datetime":
          return RESPONSE_PRIMITIVE[t.name];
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
      return RESPONSE_UUID;
    case "enum": {
      const values = enumValues.get(t.name) ?? [];
      const lits = values.map((v) => `"${v}"`).join(", ");
      return values.length > 0 ? `z.enum([${lits}])` : "z.string()";
    }
    case "valueobject":
      return wireSchemaRef(t.name);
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
