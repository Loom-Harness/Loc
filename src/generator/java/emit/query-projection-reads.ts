import { ladderPredicates, projectionLadder } from "../../../ir/plan/gate-ladder.js";
import { type ProjectionQueryParam, projectionQueryParams } from "../../../ir/plan/index.js";
import { queryProjectionsSourcedFrom } from "../../../ir/plan/route-scope.js";
import {
  hasIgnoring,
  readFilterRestrictions,
  rowScopeRestrictions,
} from "../../../ir/plan/row-scope.js";
import type {
  AggregateIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  ParamIR,
  PayloadIR,
  ProjectionAggregateIR,
  ProjectionIR,
  TypeIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, isQueryTimeProjection } from "../../../ir/types/loom-ir.js";
import { joinReadFieldNames } from "../../../ir/util/join-read.js";
import {
  type AggregateSelect,
  aggregateCoercion,
  GROUP_KEY_TRANSFORM_INTRINSIC,
  groupedAggregates,
  groupKeyOf,
  wholeTableAggregates,
} from "../../../ir/util/projection-aggregate.js";
import { aggregateArgColumn, sqlColumnName } from "../../../ir/util/projection-column.js";
import { projectionSourceContext } from "../../../ir/util/projection-source.js";
import { responseWireFor } from "../../../ir/util/response-wire.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";
import { javaProjectRef, javaRef } from "../../_imports/java.js";
import { numericEncode } from "../../_numeric/target.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { bypassedFilterNames, bypassFilterNames, type FilterBypass } from "../capability-filter.js";
import { javaCalendarDateWire, javaInstantWire, javaMoneyWireZero } from "../codec-spelling.js";
import {
  javaLocals,
  jsonProp,
  localOf,
  movedLocalOrUndefined,
  requestParam,
} from "../java-ident.js";
import { J, javaIdRef } from "../java-symbols.js";
import { authPkg, kernelPkg, projectTypesImport } from "../layout.js";
import { JAVA_NUMERIC, javaMoneyProjectionKeyEncode } from "../numeric-codec.js";
import { renderJavaExpr, renderJavaType } from "../render-expr.js";
import {
  JPQL_INTRINSIC_SQL,
  type JpqlCtx,
  principalBindExpr,
  principalParamName,
  renderJpqlWhere,
} from "../render-jpql.js";
import { projectionRepoField } from "./projection-reads.js";
import { projectionRowClass } from "./projection-state.js";
import { domainToWire, wireJavaType } from "./wire.js";
import { workflowStateClass } from "./workflow-state.js";

// ---------------------------------------------------------------------------
// Query-time projections (read-path-architecture.md rev.13) — the Java port.
//
// A query-time projection (`projection X { from <Agg> [as a] where … join …
// select … }`, no `on(e)` folds) is the always-current read model of the
// query-time projection read.  It reads live: the source find rides a synthesized
// parameterless repository find (`queryProjectionFindsFor`),
// each `join <Agg> as a on <idRef>` bulk-loads the followed
// aggregate through its own (tenancy-scoped) `findAll()` into a
// `Map<idValue, Agg>` keyed by `.id().value()` (Java has no lazy JPA assoc for
// an `X id` FK, so the follow is an explicit map load — the analogue of Hono
// `findManyByIds` / Python `find_many_by_ids` / the Elixir bulk-load map), and
// each `select f = <expr>` projects one row.  A `select` that reads a join
// alias (`c.name`) rewrites to a null-guarded `<mapVar>.get(<key>) == null ?
// null : <mapVar>.get(<key>).name()` — LEFT JOIN semantics (G2667-D3,
// `docs/conformance-semantics.md`): the joined aggregate's own capability
// filters (soft-delete, tenancy, an ordinary dangling reference) can leave it
// absent from the bulk-loaded map, and the source row survives with the
// joined field carrying wire `null` rather than an unguarded `.get(...)`
// throwing a `NullPointerException` on data the model permits.
//
// One `<Ctx>QueryProjections` @Service + a `<Ctx>QueryProjectionsController`
// exposing `GET /projections/<slug>` per projection (sibling of the folded
// `<Ctx>ProjectionsController` at the same prefix; distinct projection names ⇒
// distinct slugs ⇒ no route collision).  Every backend emits query-time
// projections; java joined after node/python/elixir.
// ---------------------------------------------------------------------------

const N = DOMAIN_NAMES.java;

/** Methods every generated `<Agg>JpaRepository` already has — inherited
 *  from Spring Data's `JpaRepository` / `ListCrudRepository` /
 *  `ListPagingAndSortingRepository` / `QueryByExampleExecutor`, plus
 *  `java.lang.Object`.  A synthesized source read spelled like one of them
 *  either fails javac (`count()` clashes with `long count()`) or silently
 *  overrides the inherited method every other caller relies on. */
const SPRING_DATA_REPOSITORY_MEMBERS: ReadonlySet<string> = new Set([
  "count",
  "delete",
  "deleteAll",
  "deleteAllById",
  "deleteAllByIdInBatch",
  "deleteAllInBatch",
  "deleteById",
  "deleteInBatch",
  "exists",
  "existsById",
  "findAll",
  "findAllById",
  "findBy",
  "findById",
  "findOne",
  "flush",
  "getById",
  "getOne",
  "getReferenceById",
  "save",
  "saveAll",
  "saveAllAndFlush",
  "saveAndFlush",
  "clone",
  "equals",
  "finalize",
  "getClass",
  "hashCode",
  "notify",
  "notifyAll",
  "toString",
  "wait",
]);

/** The repository-side name of a query-time projection's source read:
 *  the projection name with its first letter lowered, suffixed `Source` when that spelling is a
 *  Spring Data / `Object` member of the JPA repository it is declared on. */
function sourceFindName(projName: string): string {
  const name = N.stem(projName);
  return SPRING_DATA_REPOSITORY_MEMBERS.has(name) ? `${name}Source` : name;
}

/** Query-time projections sourced from `agg`, as synthesized parameterless
 *  finds the repository emitters pick up (name = `sourceFindName`) — the
 *  `viewFindsFor` analogue, so the source read shares the JPQL find path. */
export function queryProjectionFindsFor(
  aggName: string,
  ctx: EnrichedBoundedContextIR,
  /** The deployable's hosted contexts: a projection declared in any of them
   *  may read `aggName` from `ctx`, its home context. */
  contexts: readonly EnrichedBoundedContextIR[],
): {
  name: string;
  params: ParamIR[];
  returnType: { kind: "array"; element: { kind: "entity"; name: string; declKind: "aggregate" } };
  filter?: ExprIR;
  bypassAll?: boolean;
  bypassCaps?: string[];
}[] {
  return queryProjectionsSourcedFrom(aggName, ctx, contexts).map((p) => ({
    name: sourceFindName(p.name),
    // The projection's own parameters — its inlined `where` names them, so a
    // parameterless read emitted `@Query("… = :o")` with no `@Param`, which
    // compiles and then fails at Spring context startup.
    params: projectionQueryParams(p, ctx).map(({ name, type }) => ({ name, type })),
    returnType: {
      kind: "array" as const,
      element: { kind: "entity" as const, name: aggName, declKind: "aggregate" as const },
    },
    ...(p.query?.filter ? { filter: p.query.filter } : {}),
    ...(p.query?.bypassAll ? { bypassAll: true } : {}),
    ...(p.query?.bypassCaps ? { bypassCaps: p.query.bypassCaps } : {}),
  }));
}

export interface QueryProjectionCtx {
  basePkg: string;
  /** The package of a generated enum, by name (enum literals in JPQL). */
  enumPkgOf: (enumName: string) => string;
  /** Shared reads package (`<base>.application.views`) — the query-projection reads. */
  pkg: string;
  /** Package of the api unit the context's controllers live in. */
  controllerPkg: string;
  /** Route prefix ("/api" in fullstack mode). */
  routePrefix?: string;
  entityPkgOf: (aggName: string) => string;
  repoPkgOf: (aggName: string) => string;
  /** Saga-state / read-model Spring Data repository package
   *  (infrastructure.repositories) — where a `from <Workflow>`-sourced
   *  projection reads the `<Wf>StateRepository`, and a `from <Projection>`-sourced
   *  projection reads the source folded projection's `<Src>RowRepository`. */
  stateRepoPkg: string;
  /** For a `shape: document` aggregate, its `(id, data, version)`
   *  TABLE, schema-qualified; `undefined` for a relationally-mapped one.
   *
   *  A document aggregate has NO JPA `@Entity` (it round-trips one jsonb column
   *  through a `JdbcTemplate` repository), so `select count(e) from Article e`
   *  fails with "could not resolve root entity" at request time.  An
   *  aggregation over such a source therefore runs the SAME query as a NATIVE
   *  one — `createNativeQuery`, same binding and bypass machinery, only the
   *  text differs: `count(*)` for `count(e)`, and the table for the entity
   *  name.  Only `id` is nameable on such a table
   *  (`columnlessProjectionSource`), and `e.id` reads the same in JPQL and in
   *  SQL, so the `where` renderer is shared. */
  documentTableOf: (aggName: string, home: EnrichedBoundedContextIR) => string | undefined;
  /** The deployable's hosted contexts — a projection's `from` source may be
   *  declared in another one of them than the projection itself. */
  contexts: readonly EnrichedBoundedContextIR[];
}

interface JoinMap {
  mapVar: string;
  /** The source-row key expression yielding this alias's id value. */
  keyExpr: string;
}

/** A projection's `ignoring <Cap>` / `ignoring *` stance as the bypass spec the
 *  capability-filter triage takes — the same one the synthesised source find is
 *  threaded, so an aggregation and a row read drop the same filters. */
function filterBypassOf(p: ProjectionIR): FilterBypass | undefined {
  const q = p.query;
  if (!q) return undefined;
  if (!hasIgnoring(q)) return undefined;
  return { bypassAll: q.bypassAll, bypassCaps: q.bypassCaps };
}

/** The direct-table read's scoping for an aggregation (whole-table or grouped).
 *
 *  An aggregation runs raw JPQL through the `EntityManager` rather than through
 *  the aggregate's repository, so the capability filters the repository applies
 *  have to be reproduced here — otherwise the aggregation counts rows every
 *  other read of the same table excludes.  The two halves land differently on
 *  Java, exactly as they do on the row path:
 *
 *  - Over an ENTITY every restriction, tenancy included, is the entity's
 *    `@SQLRestriction` or an auto-enabled `@Filter`, which Hibernate applies to
 *    this query too — nothing to add, but a read that `ignoring`s a capability
 *    must DISABLE its named filters for the query (`disableCaps`).
 *  - A NATIVE read over a `shape: document` table has no entity and so no
 *    filter: the PRINCIPAL (tenancy) filters are AND-ed into the query here,
 *    their claims bound as named parameters off the static
 *    `CurrentUserAccessor` (`binds`) — a missing principal binds null, the
 *    fail-closed `= NULL`. */
interface AggregationScope {
  /** ` where …`, already prefixed, or `""`. */
  where: string;
  /** Principal claim accessors the query must `setParameter`. */
  binds: string[];
  /** Promoted Hibernate named filters this read runs with DISABLED. */
  disableCaps: string[];
}

function aggregationScope(
  proj: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  enumPkgOf: (enumName: string) => string,
  native: boolean,
  hosted: readonly EnrichedBoundedContextIR[],
): AggregationScope {
  const principalAccessors = new Set<string>();
  // `EntityManager.createQuery` mode (§F2, Wave 2 packet 2.4): this read runs
  // raw JPQL through the EntityManager, not a Spring Data `@Query` method, so
  // a `currentUser.<claim>` member must bind as a plain `:name` parameter
  // (`principalAccessors`) rather than Spring Data SpEL — see `JpqlCtx.mode`.
  const jpqlCtx: JpqlCtx = {
    alias: "e",
    enumPkgOf,
    mode: "jpql-entity-manager",
    principalAccessors,
    aggs: ctx.aggregates,
  };
  const filter = proj.query!.filter;
  const ownWhere = filter ? renderJpqlWhere(filter, jpqlCtx) : null;
  const capWheres: string[] = [];
  const sourceAgg = ctx.aggregates.find((a) => a.name === proj.query!.source);
  const bypass = filterBypassOf(proj);
  const restrictions = sourceAgg
    ? readFilterRestrictions(rowScopeRestrictions(sourceAgg, ctx.aggregates, { ignoring: bypass }))
    : [];
  for (const { predicate: pred } of restrictions) {
    if (!native || !exprUsesCurrentUser(pred)) continue;
    capWheres.push(`(${renderJpqlWhere(pred, jpqlCtx)})`);
  }
  // The projection's own `where` is parenthesised only when a capability
  // conjunct joins it — an unparenthesised top-level `or` would otherwise bind
  // tighter than the appended `and` and widen the read.  With no capability
  // filter the clause stays byte-identical to what it always was.
  const conjuncts = [
    ...(ownWhere === null ? [] : [capWheres.length > 0 ? `(${ownWhere})` : ownWhere]),
    ...capWheres,
  ];
  return {
    where: conjuncts.length > 0 ? ` where ${conjuncts.join(" and ")}` : "",
    binds: [...principalAccessors],
    // A native document read has no entity, so no filter to disable.
    disableCaps:
      sourceAgg && !native
        ? bypassedFilterNames(bypassFilterNames(sourceAgg, ctx, hosted), bypass)
        : [],
  };
}

/** The `entityManager.createQuery(<jpql>)` chain for an aggregation, with each
 *  principal claim bound off the static ambient accessor.  Rendered as one
 *  expression so the caller keeps its single-statement read. */
function aggregationQueryExpr(
  jpql: string,
  scope: AggregationScope,
  native: boolean,
  /** The projection's own declared-parameter bindings (`.setParameter(…)`). */
  paramBinds: readonly string[],
): string {
  const binds = [
    ...paramBinds,
    ...scope.binds.map(
      (a) =>
        `.setParameter(${JSON.stringify(principalParamName(a))}, ${principalBindExpr(a, "__caller")})`,
    ),
  ].join("");
  const factory = native ? "createNativeQuery" : "createQuery";
  return `entityManager.${factory}(${JSON.stringify(jpql)})${binds}`;
}

/** The declared parameters a projection `where` reads (`refKind: "param"`). */
function paramsReadBy(filter: ExprIR | undefined): Set<string> {
  const names = new Set<string>();
  if (!filter) return names;
  walkExprDeep(filter, (e) => {
    if (e.kind === "ref" && e.refKind === "param") names.add(e.name);
  });
  return names;
}

/** Method-body prelude for an aggregation: the ambient principal read every
 *  `setParameter` binding above reads from, and nothing when the query binds
 *  no claim. */
function aggregationPrelude(scope: AggregationScope, basePkg: string): string[] {
  if (scope.binds.length === 0) return [];
  return [`        var __caller = ${authPkg(basePkg)}.CurrentUserAccessor.currentOrNull();`];
}

/** Run an aggregation body with the PROMOTED capabilities it `ignoring`s
 *  disabled, re-arming them in a `finally` so the rest of the session keeps the
 *  always-on semantics.  The repository-impl twin is `wrapWithFilterBypass`;
 *  this one unwraps the service's `entityManager` field instead of `em`. */
function wrapAggregationBypass(caps: readonly string[], bodyLines: string[]): string[] {
  if (caps.length === 0) return bodyLines;
  return [
    `        var __session = entityManager.unwrap(org.hibernate.Session.class);`,
    ...caps.map((c) => `        __session.disableFilter(${JSON.stringify(c)});`),
    `        try {`,
    ...bodyLines.map((l) => `    ${l}`),
    `        } finally {`,
    ...caps.map((c) => `            __session.enableFilter(${JSON.stringify(c)});`),
    `        }`,
  ];
}

/** The names a query-time projection's SERVICE read method spells itself,
 *  per arm (see `renderJavaQueryProjections`): the injected repository field(s)
 *  it dereferences, its row lambda parameter (`a` / `x` / `r`), and its own
 *  locals (`rows`, the `<agg>ById` join maps, `__a`).  A projection param bound
 *  under one of these is moved off it (`javaLocals`). */
function queryProjectionReadNames(proj: ProjectionIR, ctx: EnrichedBoundedContextIR): Set<string> {
  const source = proj.query!.source!;
  if (groupedAggregates(proj)) return new Set(["rows", "r", "entityManager"]);
  if (wholeTableAggregates(proj)) return new Set(["r", "entityManager"]);
  if (proj.query!.sourceKind === "workflow") {
    const wf = ctx.workflows.find((w) => w.name === source);
    return new Set(["x", ...(wf ? [stateRepoField(wf)] : [])]);
  }
  if (proj.query!.sourceKind === "projection") {
    const src = ctx.projections.find((p) => p.name === source);
    return new Set(["x", ...(src ? [projectionRepoField(src)] : [])]);
  }
  return new Set([
    "a",
    "__loaded",
    repoField(source),
    ...proj.query!.joins.flatMap((j) => [repoField(j.aggregate), `${N.stem(j.aggregate)}ById`]),
  ]);
}

export function renderJavaQueryProjections(
  ctx: EnrichedBoundedContextIR,
  qpctx: QueryProjectionCtx,
): Map<string, { category: "view-service" | "controller"; content: string }> | null {
  const projections = (ctx.projections ?? []).filter(isQueryTimeProjection);
  if (projections.length === 0) return null;

  const out = new Map<string, { category: "view-service" | "controller"; content: string }>();
  const imports = new Set<string>();
  const explicitImports = new Set<string>();
  const methods: string[] = [];
  const repoAggs = new Set<string>();
  // Workflows whose persisted saga-state repository a `from <Workflow>`-sourced
  // projection reads (NON-event-sourced, observable — guaranteed by the IR
  // validator).  Injected alongside the aggregate repositories.
  const stateRepoWfs = new Set<WorkflowIR>();
  // Source folded projections whose persisted read-model repository a
  // `from <Projection>`-sourced projection reads (`<Src>RowRepository.findAll()`).
  // Injected alongside the aggregate / saga-state repositories.
  const sourceProjs = new Set<ProjectionIR>();
  const routes: string[] = [];
  // Authorization gates on query-time projections (D-AUTH-OIDC / default-deny) —
  // a `requires <expr>` clause runs in the controller action BEFORE delegating
  // to the read service, throwing ForbiddenException (→ 403 via
  // ApiExceptionAdvice).  The `currentUser`-only gate binds the principal from a
  // `CurrentUserAccessor` before evaluating.  Exact twin of the repository find
  // gate in `api.ts`.
  const accessor = javaRef(authPkg(qpctx.basePkg), "CurrentUserAccessor");
  let usesEntityManager = false;
  // Emitted only when some grouped projection carries a TRANSFORMED key (the
  // `function(…)` HQL escape has no static return type) — see the call site.
  let needsGroupKeyInstant = false;
  let anyGate = false;
  let anyGateUsesUser = false;

  for (const proj of projections) {
    const source = proj.query!.source!;
    // Everything about the source — its scope, its table, its repository —
    // lives in the context it is DECLARED in, which may not be `ctx`.
    const home = projectionSourceContext(proj, ctx, qpctx.contexts) ?? ctx;
    const srcAgg = home.aggregates.find((a) => a.name === source);
    const findName = N.stem(proj.name);
    // A parameterised projection threads its parameters through all three
    // layers: the controller binds them from the query string
    // (`@RequestParam`), the service method forwards them, and the JPA
    // interface binds them into the JPQL (`@Param`, from the synthesised find).
    // An `X id` binds as its raw uuid (api.ts's find-param rule), because Spring
    // cannot bind a wrapper record.
    const params = projectionQueryParams(proj, home);
    const paramDecl = (p: ProjectionQueryParam, local: string): string =>
      p.type.kind === "id" ? `${J.UUID} ${local}` : `${renderJavaType(p.type)} ${local}`;
    // A parameter as the domain value a query compares against: an `X id`
    // arrives as its raw uuid and is wrapped in its id record, the type the
    // entity's embedded id column (and the synthesised JPA find) carries.
    const domainArg = (p: ProjectionQueryParam, local: string): string =>
      p.type.kind === "id" ? `new ${javaIdRef(p.type.targetName)}(${local})` : local;
    // Each layer's params are locals of a method that spells names of its own
    // — the service read: the injected repository fields it dereferences and
    // its `a` / `x` / `r` lambda params and `rows` / join-map locals; the
    // controller action: the injected `queryProjections` service and the gate's
    // principal.  A param named like one shadowed or redeclared it
    // (`ordersRepository.inReg(ordersRepository, …)` on a String).  Only a
    // colliding name moves; the query key stays the `.ddd` spelling
    // (`requestParam`), and the JPQL `@Param` binding is positional.
    const svcLocals = javaLocals(
      params.map((p) => p.name),
      queryProjectionReadNames(proj, home),
    );
    const gateUsesUser = ladderPredicates(projectionLadder(proj)).some(exprUsesCurrentUser);
    const routeLocals = javaLocals(
      params.map((p) => p.name),
      new Set([
        "queryProjections",
        ...(gateUsesUser ? ["currentUser", "currentUserAccessor"] : []),
      ]),
    );
    const projParamDecls = params.map((p) => paramDecl(p, localOf(svcLocals, p.name)));
    const projRequestParams = params.map((p) => {
      const local = localOf(routeLocals, p.name);
      return `${requestParam(p.name, local)} ${paramDecl(p, local)}`;
    });
    const projArgNames = params.map((p) => domainArg(p, localOf(svcLocals, p.name)));
    const routeArgNames = params.map((p) => localOf(routeLocals, p.name));
    // The JPQL named parameters an aggregation's `where` names (`:r`), each
    // bound from the service method's own parameter.  Only the referenced
    // ones: Hibernate refuses a `setParameter` for a name the query lacks.
    const filterParams = paramsReadBy(proj.query!.filter);
    const paramBinds = params
      .filter((p) => filterParams.has(p.name))
      .map(
        (p) =>
          `.setParameter(${JSON.stringify(N.binding(p.name))}, ${domainArg(p, localOf(svcLocals, p.name))})`,
      );
    // In-memory filters (workflow- / projection-sourced) read the params too.
    const svcParamExpr = (n: string): string | undefined => movedLocalOrUndefined(svcLocals, n);
    const rowName = `${N.type(proj.name)}Row`;
    const shape = proj.wireShape ?? [];

    // Row record from the projection's wire shape.
    const rowImports = new Set<string>();
    // A member read through a join alias is `null` when the join target is
    // absent (RS-34), so it takes the BOXED/nullable wire type: a primitive
    // `int` component unboxed the guard's `null` into a NullPointerException —
    // a 500 on exactly the absent row the guard exists for.
    const joined = joinReadFieldNames(proj);
    const components = shape.map((f) => {
      const t: TypeIR =
        joined.has(f.name) && f.type.kind !== "optional"
          ? { kind: "optional", inner: f.type }
          : f.type;
      // `FileRef` lives in the generated `domain.common` package, which
      // `wireJavaType` (base-package-agnostic) spells bare.
      const leaf = t.kind === "optional" ? t.inner : t;
      if (leaf.kind === "primitive" && leaf.name === "File") {
        rowImports.add(`${kernelPkg(qpctx.basePkg)}.FileRef`);
      }
      return `${jsonProp(f.name, rowImports)}${wireJavaType(t, "Response")} ${N.prop(f.name)}`;
    });
    out.set(`${rowName}.java`, {
      category: "view-service",
      content: lines(
        `package ${qpctx.pkg};`,
        ``,
        ...[...rowImports].sort().map((i) => `import ${i};`),
        rowImports.size > 0 ? `` : null,
        projectTypesImport(qpctx.basePkg),
        projectTypesImport(qpctx.basePkg),
        projectTypesImport(qpctx.basePkg),
        ``,
        `public record ${rowName}(${components.join(", ")}) {`,
        `}`,
        ``,
      ),
    });

    const selectByField = new Map((proj.query!.selects ?? []).map((s) => [s.field, s] as const));

    const grouped = groupedAggregates(proj);
    const aggregates = wholeTableAggregates(proj);
    if (grouped) {
      // GROUPED AGGREGATION — ONE JPQL query, one row per distinct
      // grouping-key combination: `select <keys>, <aggs> … group by <cols>
      // order by <cols>`.  The ORDER BY over exactly the grouping columns is
      // REQUIRED — it is what makes the list read deterministic across
      // backends.  Same EntityManager rationale as the singleton arm above;
      // the response is the LIST shape (`List<<P>Row>`), not the one-object
      // read.
      usesEntityManager = true;
      // ONE renderer for all three key positions (select / group by / order by)
      // so they cannot disagree — Postgres matches a grouped select against the
      // GROUP BY expression syntactically.  A COMPUTED key (a date bucket)
      // reuses the SAME `JPQL_INTRINSIC_SQL` entry the `where` position emits.
      const keyCol = (e: ExprIR): string => {
        const key = groupKeyOf(e);
        if (!key) {
          throw new Error(
            "internal: a grouping column must be a bare source column — the IR validator should have rejected this projection",
          );
        }
        const col = `e.${N.field(key.column)}`;
        if (key.transform === undefined) return col;
        const sql = JPQL_INTRINSIC_SQL[GROUP_KEY_TRANSFORM_INTRINSIC[key.transform]];
        if (!sql) {
          throw new Error(
            `internal: no JPQL rendering for grouping-key transform '${key.transform}'`,
          );
        }
        return sql(col, []);
      };
      const docTable = qpctx.documentTableOf(source, home);
      const keyCols = grouped.keys.map((k) => keyCol(k.expr));
      const groupCols = grouped.groupBy.map(keyCol);
      const aggCols = grouped.aggregates.map((a) =>
        jpqlAggregate(a.aggregate, srcAgg, home, docTable !== undefined),
      );
      // The projection's own `where` AND the source aggregate's capability
      // filters — the read reads the table directly, so nothing else applies
      // them (see `aggregationScope`).
      const scope = aggregationScope(
        proj,
        home,
        qpctx.enumPkgOf,
        docTable !== undefined,
        qpctx.contexts,
      );
      const jpql =
        `select ${[...keyCols, ...aggCols].join(", ")} from ${docTable ?? source} e${scope.where}` +
        ` group by ${groupCols.join(", ")} order by ${groupCols.join(", ")}`;
      // A TRANSFORMED key rides HQL's `function(…)` escape, for which Hibernate
      // has no static return type — the driver may hand back a
      // `java.sql.Timestamp` (whose `toString()` is `2026-08-03 00:00:00.0`,
      // NOT ISO-8601) instead of an `Instant`.  Those keys route through the
      // emitted `groupKeyInstant` normaliser so the wire value matches the
      // other four backends whatever Hibernate returns; an untransformed key
      // keeps the typed property path and needs no normalisation.
      if (grouped.keys.some((k) => groupKeyOf(k.expr)?.transform !== undefined)) {
        needsGroupKeyInstant = true;
      }
      // JPA hands back an `Object[]` per row only for a MULTI-column selection;
      // a SINGLE-column query yields the bare scalar.  A grouped projection is
      // single-column exactly when it selects no grouping key and one aggregate
      // (`group by o.status; select n = count()` — legal: the validator requires
      // an aggregate select, never a key select), so the column reader has to
      // follow the arity or `r[0]` ClassCastExceptions at runtime.  Same rule as
      // the singleton arm below.
      const groupedCols = grouped.keys.length + grouped.aggregates.length;
      const groupedCol = (i: number) => (groupedCols === 1 ? "r" : `r[${i}]`);
      const args = [
        ...grouped.keys.map((k, i) =>
          groupKeyCoerce(
            k.type,
            groupedCol(i),
            qpctx.basePkg,
            groupKeyOf(k.expr)?.transform !== undefined,
          ),
        ),
        ...grouped.aggregates.map((a, i) => jpqlCoerce(a, groupedCol(grouped.keys.length + i))),
      ];
      // The raw `Query` list needs the one @SuppressWarnings the untyped JPA API
      // forces, whichever row element type it carries.
      methods.push(
        `    public List<${rowName}> ${findName}(${projParamDecls.join(", ")}) {`,
        ...aggregationPrelude(scope, qpctx.basePkg),
        ...wrapAggregationBypass(scope.disableCaps, [
          `        @SuppressWarnings("unchecked")`,
          `        List<${groupedCols === 1 ? "Object" : "Object[]"}> rows = ${aggregationQueryExpr(jpql, scope, docTable !== undefined, paramBinds)}.getResultList();`,
          `        return rows.stream()`,
          `            .map(r -> new ${rowName}(${args.join(", ")}))`,
          `            .toList();`,
        ]),
        `    }`,
        ``,
      );
      // NO `continue` — fall through to the shared `requires`-gate + list-route
      // block below, exactly like the per-row arms.
    } else if (aggregates) {
      // WHOLE-TABLE AGGREGATION — ONE JPQL query with
      // `count`/`sum`/`avg`/`min`/`max`, no rows materialised.  The shape exists
      // precisely to avoid the naive read: a `findAll()` stream over the whole
      // table with every row hydrated into an entity to produce one integer.
      //
      // Through the `EntityManager` rather than a Spring Data repository method:
      // a multi-aggregate select has no derived-query spelling, and adding a
      // `@Query` to the aggregate's repository would make the READ MODEL edit
      // the aggregate's own port for a projection it knows nothing about.
      usesEntityManager = true;
      // A `shape: document` source has no JPA entity to name, so the
      // SAME query runs NATIVE over its `(id, data, version)` table.
      const docTable = qpctx.documentTableOf(source, home);
      const cols = aggregates
        .map((a) => jpqlAggregate(a.aggregate, srcAgg, home, docTable !== undefined))
        .join(", ");
      // Same scoping as the grouped arm — see `aggregationScope`.
      const scope = aggregationScope(
        proj,
        home,
        qpctx.enumPkgOf,
        docTable !== undefined,
        qpctx.contexts,
      );
      const jpql = `select ${cols} from ${docTable ?? source} e${scope.where}`;
      // `getSingleResult()` returns an `Object[]` only for a MULTI-column
      // selection; a SINGLE `select` (`select total = count()`) hands back the
      // bare scalar, so the `(Object[])` cast would ClassCastException → 500 on
      // the smallest useful KPI there is.  Bind the scalar directly and coerce
      // it through the SAME `jpqlCoerce` the multi-column arm uses for that
      // column — only the READ expression changes with the arity.
      const single = aggregates.length === 1;
      const args = aggregates.map((a, i) => jpqlCoerce(a, single ? "r" : `r[${i}]`));
      methods.push(
        `    public ${rowName} ${findName}(${projParamDecls.join(", ")}) {`,
        ...aggregationPrelude(scope, qpctx.basePkg),
        ...wrapAggregationBypass(scope.disableCaps, [
          single
            ? `        Object r = ${aggregationQueryExpr(jpql, scope, docTable !== undefined, paramBinds)}.getSingleResult();`
            : `        Object[] r = (Object[]) ${aggregationQueryExpr(jpql, scope, docTable !== undefined, paramBinds)}.getSingleResult();`,
          `        return new ${rowName}(${args.join(", ")});`,
        ]),
        `    }`,
        ``,
      );
      // NO `continue` — fall through to the shared `requires`-gate + route
      // block below (the singleton's ONE-row return shape is handled there).
      // An early `continue` here once skipped the gate entirely, serving a
      // `requires`-gated aggregation UNGATED on Java alone.
    } else if (proj.query!.sourceKind === "workflow") {
      // `from <Workflow>` — read the persisted saga-state through the
      // `<Wf>StateRepository` (workflows have no aggregate repository), apply the
      // `where` filter in-memory, and project the `select` off each state row
      // `x`.  The validator guarantees a NON-event-sourced observable workflow,
      // NO `join`, NO `ignoring` — so this is just findAll + filter + map.
      const wf = home.workflows.find((w) => w.name === source);
      if (!wf) throw new Error(`java query-projection: workflow source '${source}' not found`);
      stateRepoWfs.add(wf);
      const repo = stateRepoField(wf);
      const args = shape.map((f) => {
        const sel = selectByField.get(f.name);
        if (!sel) return `null`;
        return domainToWire(
          f.type,
          renderJavaExpr(sel.expr, {
            thisName: "x",
            accessorProps: true,
            paramExpr: svcParamExpr,
          }),
        );
      });
      const filter = proj.query!.filter;
      const filterLine = filter
        ? `            .filter(x -> ${renderJavaExpr(filter, { thisName: "x", accessorProps: true, paramExpr: svcParamExpr })})`
        : undefined;
      methods.push(
        `    public List<${rowName}> ${findName}(${projParamDecls.join(", ")}) {`,
        `        return ${repo}.findAll().stream()`,
        ...(filterLine ? [filterLine] : []),
        `            .map(x -> new ${rowName}(${args.join(", ")}))`,
        `            .toList();`,
        `    }`,
        ``,
      );
    } else if (proj.query!.sourceKind === "projection") {
      // `from <Projection>` — read the SOURCE folded projection's persisted
      // read-model rows through its `<Src>RowRepository` (the fold-materialized
      // `<Src>Row` table), apply the `where` filter in-memory, and project the
      // `select` off each source row `x`.  The validator guarantees the source is
      // a materialized projection, NO `join`, NO `ignoring` — findAll + filter +
      // map, exactly like the workflow-source arm but keyed on a projection row.
      const src = home.projections.find((p) => p.name === source);
      if (!src) throw new Error(`java query-projection: projection source '${source}' not found`);
      sourceProjs.add(src);
      const repo = projectionRepoField(src);
      const args = shape.map((f) => {
        const sel = selectByField.get(f.name);
        if (!sel) return `null`;
        return domainToWire(
          f.type,
          renderJavaExpr(sel.expr, {
            thisName: "x",
            accessorProps: true,
            paramExpr: svcParamExpr,
          }),
        );
      });
      const filter = proj.query!.filter;
      const filterLine = filter
        ? `            .filter(x -> ${renderJavaExpr(filter, { thisName: "x", accessorProps: true, paramExpr: svcParamExpr })})`
        : undefined;
      methods.push(
        `    public List<${rowName}> ${findName}(${projParamDecls.join(", ")}) {`,
        `        return ${repo}.findAll().stream()`,
        ...(filterLine ? [filterLine] : []),
        `            .map(x -> new ${rowName}(${args.join(", ")}))`,
        `            .toList();`,
        `    }`,
        ``,
      );
    } else {
      repoAggs.add(source);

      // Each `join <Agg> as c on <idRef>` → a `Map<idValue, Agg>` loaded via the
      // followed aggregate's own tenancy-scoped `findAll()`.  The alias binds to
      // that map + the source-row key expression the join keys on.
      const aliasMap = new Map<string, JoinMap>();
      const aggMapVar = new Map<string, string>();
      const mapLines: string[] = [];
      const joins = proj.query!.joins;
      for (const join of joins) {
        repoAggs.add(join.aggregate);
        let mapVar = aggMapVar.get(join.aggregate);
        if (!mapVar) {
          mapVar = `${N.stem(join.aggregate)}ById`;
          aggMapVar.set(join.aggregate, mapVar);
          mapLines.push(
            `        var ${mapVar} = ${repoField(join.aggregate)}.findAll().stream()`,
            `            .collect(${javaRef("java.util.stream", "Collectors")}.toMap(__loaded -> __loaded.id().value(), __loaded -> __loaded));`,
          );
        }
        // The join keys on `<idRef>` rendered off the source row `a`, then `.value()`
        // to reach the raw FK the map is keyed by.
        const keyExpr = `${renderJavaExpr(join.idRef, { thisName: "a", accessorProps: true })}.value()`;
        aliasMap.set(join.alias, { mapVar, keyExpr });
      }

      // Project each row through the `select` expressions, keyed by wire field.
      // Shorthand form (`projection X { from <Agg> [as a] where … }`, no declared
      // fields / no `select`): the row shape is enriched to the source
      // aggregate's full wire shape, so project each domain row `a` exactly like
      // the aggregate's own `<Agg>Response.from(a)` — reusing the aggregate's
      // domain→wire arg builder (`responseWireFor` order + provenance
      // trailers) instead of the per-select map, which would emit `null` for
      // every field.
      const isShorthand = (proj.query!.selects?.length ?? 0) === 0;
      const sourceAgg = srcAgg;
      const args =
        isShorthand && sourceAgg
          ? aggregateWireArgs(home.payloads, sourceAgg, "a")
          : shape.map((f) => {
              const sel = selectByField.get(f.name);
              if (!sel) return `null`;
              return renderSelectWire(f.type, sel.expr, aliasMap);
            });

      methods.push(
        `    public List<${rowName}> ${findName}(${projParamDecls.join(", ")}) {`,
        ...mapLines,
        `        return ${repoField(source)}.${sourceFindName(proj.name)}(${projArgNames.join(", ")}).stream()`,
        `            .map(a -> new ${rowName}(${args.join(", ")}))`,
        `            .toList();`,
        `    }`,
        ``,
      );
    }
    // The `requires` gate: bind the principal (when the predicate reads it) then
    // a 403 on failure, BEFORE the read — mirroring the find gate in api.ts.
    const [gate] = ladderPredicates(projectionLadder(proj));
    const gateLines: string[] = [];
    if (gate) {
      anyGate = true;
      if (exprUsesCurrentUser(gate)) {
        anyGateUsesUser = true;
        gateLines.push(`        var currentUser = currentUserAccessor.user();`);
      }
      gateLines.push(
        `        if (!(${renderJavaExpr(gate, { thisName: "this", paramExpr: (n) => movedLocalOrUndefined(routeLocals, n) })})) throw new ${javaRef(kernelPkg(qpctx.basePkg), "ForbiddenException")}(${JSON.stringify(
          `Forbidden: projection ${proj.name}`,
        )});`,
      );
    }
    // Route return shape: the singleton whole-table aggregation returns ONE
    // row; every other arm (per-row, grouped, workflow/projection-sourced)
    // returns the list.
    const routeType = aggregates ? rowName : `List<${rowName}>`;
    routes.push(
      `    @GetMapping("/${snake(proj.name)}")`,
      `    public ${routeType} ${findName}(${projRequestParams.join(", ")}) {`,
      ...gateLines,
      `        return queryProjections.${findName}(${routeArgNames.join(", ")});`,
      `    }`,
      ``,
    );
  }
  while (methods[methods.length - 1] === "") methods.pop();
  while (routes[routes.length - 1] === "") routes.pop();

  const repoFields = [...repoAggs].sort();
  const serviceName = `${ctx.name}QueryProjections`;
  for (const a of repoFields) {
    if (qpctx.repoPkgOf(a) !== qpctx.pkg)
      explicitImports.add(`${qpctx.repoPkgOf(a)}.${a}Repository`);
    if (qpctx.entityPkgOf(a) !== qpctx.pkg) explicitImports.add(`${qpctx.entityPkgOf(a)}.${a}`);
  }
  // Injected dependencies: the aggregate repositories above plus a
  // `<Wf>StateRepository` for every `from <Workflow>`-sourced projection.  The
  // state var (`x`) is `var`-inferred off `findAll()`, so only the repository
  // type needs importing (not the `<Wf>State` entity).
  const stateWfList = [...stateRepoWfs].sort((a, b) => a.name.localeCompare(b.name));
  for (const wf of stateWfList) {
    if (qpctx.stateRepoPkg !== qpctx.pkg)
      explicitImports.add(`${qpctx.stateRepoPkg}.${workflowStateClass(wf)}Repository`);
  }
  // Source folded projections read via their read-model `<Src>RowRepository`.
  // The source row var (`x`) is `var`-inferred off `findAll()`, so only the
  // repository type needs importing (not the `<Src>Row` entity).
  const sourceProjList = [...sourceProjs].sort((a, b) => a.name.localeCompare(b.name));
  for (const p of sourceProjList) {
    if (qpctx.stateRepoPkg !== qpctx.pkg)
      explicitImports.add(`${qpctx.stateRepoPkg}.${projectionRowClass(p)}Repository`);
  }
  // A whole-table aggregation runs raw JPQL, so the service holds an
  // `EntityManager`.  Field-injected via `@PersistenceContext` rather than
  // constructor-injected: that is the JPA-idiomatic form and it keeps the
  // constructor identical for every service that has no aggregation.
  const injected: { type: string; field: string }[] = [
    ...repoFields.map((a) => ({ type: `${a}Repository`, field: repoField(a) })),
    ...stateWfList.map((wf) => ({
      type: `${workflowStateClass(wf)}Repository`,
      field: stateRepoField(wf),
    })),
    ...sourceProjList.map((p) => ({
      type: `${projectionRowClass(p)}Repository`,
      field: projectionRepoField(p),
    })),
  ];

  out.set(`${serviceName}.java`, {
    category: "view-service",
    content: lines(
      `package ${qpctx.pkg};`,
      ``,
      `import java.util.List;`,
      ...[...imports].sort().map((i) => `import ${i};`),
      ``,
      `import org.springframework.stereotype.Service;`,
      `import org.springframework.transaction.annotation.Transactional;`,
      ``,
      ...[...explicitImports].sort().map((i) => `import ${i};`),
      projectTypesImport(qpctx.basePkg),
      projectTypesImport(qpctx.basePkg),
      projectTypesImport(qpctx.basePkg),
      ``,
      `@Service`,
      `@Transactional(readOnly = true)`,
      `public class ${serviceName} {`,
      ...injected.map((d) => `    private final ${d.type} ${d.field};`),
      ...(usesEntityManager
        ? [
            `    @${javaRef("jakarta.persistence", "PersistenceContext")}`,
            `    private ${javaRef("jakarta.persistence", "EntityManager")} entityManager;`,
          ]
        : []),
      ``,
      `    public ${serviceName}(${injected.map((d) => `${d.type} ${d.field}`).join(", ")}) {`,
      ...injected.map((d) => `        this.${d.field} = ${d.field};`),
      `    }`,
      ``,
      ...methods,
      // The grouping-key normaliser (computed date key).  HQL's
      // `function('date_trunc', …)` escape carries no static return type, so
      // Hibernate hands back whatever the JDBC driver produced.  Normalising
      // to `Instant` here is what keeps this backend's `2026-08-03T00:00:00Z`
      // identical to the other four; the throw makes an unmodelled driver type
      // loud instead of silently emitting a non-ISO string.
      ...(needsGroupKeyInstant
        ? [
            `    private static java.time.Instant groupKeyInstant(Object v) {`,
            `        if (v instanceof java.time.Instant i) return i;`,
            `        if (v instanceof java.sql.Timestamp t) return t.toInstant();`,
            `        if (v instanceof java.time.OffsetDateTime o) return o.toInstant();`,
            `        if (v instanceof java.time.LocalDateTime l) return l.toInstant(java.time.ZoneOffset.UTC);`,
            `        throw new IllegalStateException("unexpected grouping-key type: " + v.getClass());`,
            `    }`,
            ``,
          ]
        : []),
      `}`,
      ``,
    ),
  });

  out.set(`${ctx.name}QueryProjectionsController.java`, {
    category: "controller",
    content: lines(
      `package ${qpctx.controllerPkg};`,
      ``,
      `import java.util.List;`,
      ``,
      `import org.springframework.web.bind.annotation.*;`,
      ``,
      anyGate ? projectTypesImport(qpctx.basePkg) : null,
      anyGate ? projectTypesImport(qpctx.basePkg) : null,
      `import ${qpctx.pkg}.*;`,
      ``,
      `@RestController`,
      `@RequestMapping("${qpctx.routePrefix ?? ""}/projections")`,
      `public class ${ctx.name}QueryProjectionsController {`,
      `    private final ${serviceName} queryProjections;`,
      anyGateUsesUser ? `    private final ${accessor} currentUserAccessor;` : null,
      ``,
      `    public ${ctx.name}QueryProjectionsController(${serviceName} queryProjections${anyGateUsesUser ? `, ${accessor} currentUserAccessor` : ""}) {`,
      `        this.queryProjections = queryProjections;`,
      anyGateUsesUser ? `        this.currentUserAccessor = currentUserAccessor;` : null,
      `    }`,
      ``,
      ...routes,
      `}`,
      ``,
    ),
  });

  return out;
}

/** The JPQL aggregate call for one `select`.  `count` counts ROWS (no column);
 *  the rest take the aggregated column off the entity alias `e`. */
function jpqlAggregate(
  agg: ProjectionAggregateIR,
  src: AggregateIR | undefined,
  ctx: EnrichedBoundedContextIR,
  native = false,
): string {
  // `count(e)` counts the ENTITY; native SQL has no entity to name, so the
  // row count is `count(*)` there (document arm).
  if (agg.op === "count" || !agg.arg) return native ? "count(*)" : "count(e)";
  const col = aggregateArgColumn(agg.arg, src, ctx);
  // A VALUE OBJECT is `@Embedded` with one `@AttributeOverride` per leaf, so in
  // JPQL the leaf keeps its OBJECT PATH — `sum(e.amount.amount)`, which the
  // provider resolves to the `amount_amount` column.  Native SQL (the document
  // arm) has no entity, so there it is the flattened column name itself. */
  return native
    ? `${agg.op}(e.${sqlColumnName(col)})`
    : `${agg.op}(e.${col.path.map(N.field).join(".")})`;
}

/** Coerce one JPQL aggregate result to the row's declared wire type.
 *
 *  JPQL hands back `Object`s whose runtime types are provider-chosen (`Long`
 *  for a count, `Double` for an average, `BigDecimal` for a sum over a numeric
 *  column) — so every read goes through `Number`/`toString` rather than a cast
 *  that would `ClassCastException` on a different provider.  `money` rides the
 *  Java wire as a STRING (see `wireJavaType`).
 *
 *  A `sum` over no rows is SQL `NULL`; a non-optional declared field means that
 *  as zero.  `count` of no rows is 0 and never null. */
function jpqlCoerce(s: AggregateSelect, read: string): string {
  const c = aggregateCoercion(s);
  const inner = s.type.kind === "optional" ? s.type.inner : s.type;
  if (c.isCount) {
    // Through the seam, not a hand-written `.intValue()`: `count(…)` is a
    // bigint in SQL, so a row count declared `int` needs the SAME exact
    // narrowing every other integral read gets — spelled once in
    // `JAVA_NUMERIC.int["projection-read"]`.
    const asLong = inner.kind === "primitive" && inner.name === "long";
    return numericEncode(JAVA_NUMERIC, asLong ? "long" : "int", "projection-read", read);
  }
  // money pins the FIXED wire scale (RS-12) instead of echoing the aggregate's
  // own: `sum`/`max`/`min` come back at the scale the rows were STORED at, so a
  // `money("10.00")` write read back through a projection would ship `"40.00"`
  // where `domainToWire` sends `"40.0000"` for the same declared field.
  // Via `new BigDecimal(toString())` because JPQL types an aggregate result by
  // provider choice — a `BigDecimal` for one, a `Double` for another.
  if (c.isMoney) {
    const scaled = numericEncode(JAVA_NUMERIC, "money", "projection-read", read);
    return c.optional
      ? `${read} == null ? null : ${scaled}`
      : `${read} == null ? "${javaMoneyWireZero()}" : ${scaled}`;
  }
  if (c.asString) {
    return c.optional
      ? `${read} == null ? null : ${read}.toString()`
      : `${read} == null ? "0" : ${read}.toString()`;
  }
  if (inner.kind === "primitive" && inner.name === "decimal") {
    // decimal → the row's `double` component (RS-24).  The provider
    // types an aggregate result by its own choice — `BigDecimal` for a `sum`
    // over a numeric column, `Double` for an `avg` — so the read goes through
    // `Number` rather than a cast, and lands on the SAME double every other
    // backend ships.  Relying on the provider would give double parity for
    // `avg` alone, by accident; `sum`/`min`/`max` would re-wrap into a
    // `BigDecimal` and serialize the stored column's full precision.
    const decoded = numericEncode(JAVA_NUMERIC, "decimal", "projection-read", read);
    return c.optional
      ? `${read} == null ? null : ${decoded}`
      : `${read} == null ? 0.0 : ${decoded}`;
  }
  const asLong = inner.kind === "primitive" && inner.name === "long";
  const num = numericEncode(JAVA_NUMERIC, asLong ? "long" : "int", "projection-read", read);
  return c.optional ? `${read} == null ? null : ${num}` : `${read} == null ? 0 : ${num}`;
}

/** Coerce one GROUPING-KEY column value (an `Object` off the JPQL result row)
 *  to the row's DECLARED wire type.
 *
 *  Unlike an aggregate result (provider-chosen numeric type, see `jpqlCoerce`),
 *  a key column comes back as the entity's OWN mapped type — the enum instance
 *  under `@Enumerated(STRING)`, the embedded `<X>Id` record for an `X id` FK,
 *  `Instant` for datetime, `BigDecimal` for money/decimal — so the enum / id /
 *  guid reads cast to that mapping while the numerics keep the same
 *  `Number`/`toString` discipline as the aggregates.  A nullable key (optional
 *  column ⇒ a NULL group) stays null. */
function groupKeyCoerce(t: TypeIR, read: string, basePkg: string, viaFunction = false): string {
  if (t.kind === "optional") {
    return `${read} == null ? null : ${groupKeyCoerce(t.inner, read, basePkg, viaFunction)}`;
  }
  if (t.kind === "enum") return `(${javaProjectRef(t.name, "enum")}) ${read}`;
  if (t.kind === "id") {
    // The wire carries the id's bare value (`wireJavaType` → uuid/int/long/
    // string), so unwrap the embedded record exactly like `domainToWire`.
    return `((${javaIdRef(t.targetName)}) ${read}).value()`;
  }
  if (t.kind === "primitive") {
    switch (t.name) {
      case "int":
        return numericEncode(JAVA_NUMERIC, "int", "projection-read", read);
      case "long":
        return numericEncode(JAVA_NUMERIC, "long", "projection-read", read);
      case "decimal":
        // decimal → the row's `double` component (RS-24), the same
        // narrowing `domainToWire` applies on a per-row read.  A key column
        // comes back as the entity's own mapped `BigDecimal`, so it still goes
        // through `Number` rather than a cast — but it lands on a double, not
        // on a re-wrapped BigDecimal carrying the stored column's full scale.
        return numericEncode(JAVA_NUMERIC, "decimal", "projection-read", read);
      case "money":
        // money → wire STRING at the fixed money scale (RS-12), matching
        // `domainToWire` — the SAME `projection-read` transform
        // `jpqlCoerce`'s aggregate arm applies, spelled with the short
        // `BigDecimal` name (a marker — the import is derived).
        return javaMoneyProjectionKeyEncode(read);
      case "datetime":
        // Instant → ISO-8601 wire string.  Through HQL's `function(…)` escape
        // Hibernate has no static return type, so normalise first.
        // Canonical millisecond form (RS-38), the same `javaInstantWire` the
        // aggregate `domainToWire` applies.
        return javaInstantWire(viaFunction ? `groupKeyInstant(${read})` : read);
      case "string":
        return `(String) ${read}`;
      case "bool":
        return `(Boolean) ${read}`;
      case "guid":
        return `(${J.UUID}) ${read}`;
      case "json":
        // A jsonb column groups by jsonb equality; the entity maps it as the
        // same `JsonNode` the wire row carries.
        return `(${J.JsonNode}) ${read}`;
      case "File":
        // A File column is jsonb holding the FileRef record — the domain
        // and the wire shape are the same record.
        return `(${javaRef(kernelPkg(basePkg), "FileRef")}) ${read}`;
      case "date":
        // A `LocalDate` column → its calendar-date wire text.
        return javaCalendarDateWire(`((${J.LocalDate}) ${read})`);
    }
  }
  throw new Error(
    `internal: grouping key of type kind '${t.kind}' is not a bare source column type — the IR validator should have rejected this projection`,
  );
}

/** Render one `select` expression as the row's declared WIRE value.
 *
 *  A member read through a join alias (`c.name`) is LEFT-JOIN semantics
 *  (G2667-D3, `docs/conformance-semantics.md`): `join <Agg> as c on <idRef>`
 *  bulk-loads the target through its OWN (tenancy-/capability-scoped)
 *  `findAll()`, so a soft-deleted target, an out-of-tenant target, or an
 *  ordinary dangling reference is simply ABSENT from `<mapVar>` — the source
 *  row survives, and the joined field carries wire `null`. Indexing the map
 *  directly (the pre-fix shape) was a `NullPointerException` 500 on data the
 *  model permits. The guard sits OUTSIDE `domainToWire` — not inside it — so
 *  a joined `money`/`decimal`/`datetime` field's non-null narrowing
 *  (`.setScale(…)`, `.doubleValue()`, `.toString()`) never runs on the absent
 *  row; only a present join target's value is coerced. */
function renderSelectWire(t: TypeIR, expr: ExprIR, aliasMap: Map<string, JoinMap>): string {
  if (expr.kind === "member" && expr.receiver.kind === "ref") {
    const alias = aliasMap.get(expr.receiver.name);
    if (alias) {
      const lookup = `${alias.mapVar}.get(${alias.keyExpr})`;
      return `${lookup} == null ? null : ${domainToWire(t, `${lookup}.${N.prop(expr.member)}()`)}`;
    }
  }
  return domainToWire(t, renderJavaExpr(expr, { thisName: "a", accessorProps: true }));
}

function repoField(aggName: string): string {
  return `${N.stem(aggName)}Repository`;
}

/** Normalise the optional flag into the type, matching `dto.ts`'s `eff` so a
 *  shorthand projection's domain→wire args are byte-identical to the aggregate's
 *  own `<Agg>Response.from(...)` mapper. */
function effOptional(t: TypeIR, optional: boolean): TypeIR {
  return optional && t.kind !== "optional" ? { kind: "optional", inner: t } : t;
}

/** Positional `new <Proj>Row(...)` args for a SHORTHAND projection sourced from
 *  `agg` — the exact domain→wire projection the aggregate's own `<Agg>Response`
 *  DTO uses (`dto.ts`'s non-declared `wireRecord` path): the declared
 *  record's wire rows in record order (`domainToWire` over each field, the id row
 *  carrying its bare value type) plus one trailing `<field>Provenance` arg per
 *  provenanced field.  `<Proj>Row`'s components ≡ these wire fields (same
 *  names/order/types), so the row is populated, not `null`-filled. */
function aggregateWireArgs(
  payloads: readonly PayloadIR[],
  agg: EnrichedAggregateIR,
  domainVar: string,
): string[] {
  const args: string[] = [];
  for (const w of responseWireFor(payloads, agg)) {
    const t = w.source === "id" ? w.type : effOptional(w.type, w.optional);
    args.push(domainToWire(t, `${domainVar}.${N.prop(w.name)}()`));
  }
  for (const f of agg.fields.filter((pf) => pf.provenanced)) {
    args.push(`${domainVar}.${N.prop(f.name)}Provenance()`);
  }
  return args;
}

/** The saga-state repository field for a `from <Workflow>` projection
 *  (`fulfilStateRepository`) — mirrors the workflow-instances reader's naming. */
function stateRepoField(wf: WorkflowIR): string {
  return `${N.stem(wf.name)}StateRepository`;
}
