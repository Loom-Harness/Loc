import { ladderPredicates, projectionLadder } from "../../ir/plan/gate-ladder.js";
import { projectionQueryParams } from "../../ir/plan/index.js";
import type {
  AggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  ProjectionAggregateIR,
  ProjectionIR,
  WireField,
} from "../../ir/types/loom-ir.js";
import { isQueryTimeProjection, queryProjectionUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { joinReadFieldNames } from "../../ir/util/join-read.js";
import {
  type AggregateSelect,
  aggregateCoercion,
  GROUP_KEY_TRANSFORM_INTRINSIC,
  type GroupedSelects,
  type GroupKeySelect,
  groupedAggregates,
  groupKeyOf,
  wholeTableAggregates,
} from "../../ir/util/projection-aggregate.js";
import { aggregateArgColumn, sqlColumnName } from "../../ir/util/projection-column.js";
import { lines } from "../../util/code-builder.js";
import { snake } from "../../util/naming.js";
import { refuseOutOfVocabulary } from "../_expr/target.js";
import { pyRef } from "../_imports/python.js";
import { numericKindOf } from "../_numeric/codec.js";
import { numericEncode } from "../_numeric/target.js";
import { camelId, DOMAIN_NAMES, opProjection } from "../_symbols/plan.js";
import { pyCalendarDateWire } from "./codec-spelling.js";
import { paramPyType, responsePyType } from "./emit/http-models.js";
import {
  lowerProjectionFilterToSqlAlchemy,
  lowerToSqlAlchemy,
  lowerWorkflowFilterToSqlAlchemy,
  type PyPredicate,
  SQLALCHEMY_INTRINSIC_SQL,
} from "./find-predicate.js";
import { instanceVar } from "./instance-names.js";
import { authModule, PYM, vRepo, vRow } from "./layout.js";
import { PY_NUMERIC } from "./numeric-codec.js";
import { rowClassName } from "./py-columns.js";
import { PY } from "./py-symbols.js";
import { pyIgnoringOption } from "./read-scope-builder.js";
import { renderPyExpr, renderPyNegatedGuard } from "./render-expr.js";
import { wireValue } from "./repository-builder.js";
import { pyWireToDomain } from "./routes-builder.js";

// ---------------------------------------------------------------------------
// Query-time projection routes — `app/host/query_projection_routes.py`,
// mounted at `/projections` (read-path-architecture.md rev.13).
//
// A QUERY-TIME projection (`from <Agg> where … join … select …`, no folds) is
// the always-current read model of the query-time projection read.  It reads the
// SAME way: the source aggregate's repository synthesises a parameterless
// `repo.<projName>()` find from the `where` (repository-builder.ts), the route
// bulk-loads every `join` follow (`query.auxiliaries`) via that aggregate's
// repository, and projects each row through the `select` expressions — a join
// binds an ALIAS (`c`) to the loaded-by-id map, so `select … = c.name` reads
// `<map>[str(<idRow>)].name`.  The Python twin of the Hono
// `projection-query-routes-builder.ts`.
// ---------------------------------------------------------------------------

/** A projection `where` that reached emission without lowering to SQLAlchemy.
 *  The IR validator rejects a non-queryable projection `where`
 *  (`loom.projection-where-not-queryable`, the twin of the find/retrieval
 *  gates), so this is unreachable from valid input.  It THROWS rather than
 *  emitting the route with no `.where(...)`: dropping the filter would serve
 *  every row of the table from an endpoint the author scoped — a wrong answer
 *  that generates, compiles and boots clean. */
function requireLowered(proj: ProjectionIR, pred: PyPredicate | null): PyPredicate {
  return (
    pred ?? refuseOutOfVocabulary("sqlalchemy-filter", `where-clause for projection '${proj.name}'`)
  );
}

const N = DOMAIN_NAMES.python;
const REQUEST = pyRef("fastapi", "Request");

/** A query-time projection's DECLARED parameters as FastAPI query parameters
 *  — its only filter input (D-PROJECTION-PARAMS), the same list on every arm.
 *  The python identifier is the snake-cased name the `where` lowering reads;
 *  the query KEY stays the declared wire name (`?minScore=`), restored by
 *  `Query(alias=…)` whenever the two differ.  FastAPI checks each value
 *  against its annotation and answers the shared 422 before the body runs. */
function projectionParamSig(proj: ProjectionIR, ctx: EnrichedBoundedContextIR): string[] {
  return projectionQueryParams(proj, ctx).map((p) => {
    const ident = N.binding(p.name);
    const type = paramPyType(p.type, ctx);
    return ident === p.name
      ? `${ident}: ${type}`
      : `${ident}: ${pyRef("typing", "Annotated")}[${type}, ${pyRef("fastapi", "Query")}(alias=${JSON.stringify(p.name)})]`;
  });
}
const USER = pyRef(authModule("user"), "User");
const SELECT = pyRef("sqlalchemy", "select");
const ROOT_MODEL = pyRef("pydantic", "RootModel");
const FUNC = pyRef("sqlalchemy", "func");
const schemaRow = (name: string): string => pyRef(vRow(name), name);
const repoClass = (agg: string): string => pyRef(vRepo(agg), `${agg}Repository`);

export function buildPyQueryProjectionsFile(
  ctx: EnrichedBoundedContextIR,
  hasDispatch = false,
): string | null {
  const projections = (ctx.projections ?? []).filter(isQueryTimeProjection);
  if (projections.length === 0) return null;

  const dispatcherExpr = hasDispatch
    ? `${pyRef(PYM.dispatch, "make_dispatcher")}(session)`
    : `${pyRef(PYM.events, "NoopDomainEventDispatcher")}()`;

  // A `from <Workflow>` projection reads the workflow's persisted saga-state
  // table (`<Wf>Row`) directly — workflows have no repository — applying the
  // `where` in SQL and projecting instance fields via `select`.  Lower each
  // one's filter once (reused by the route + the SQLAlchemy-op import scan).
  const wfByName = new Map(ctx.workflows.map((w) => [w.name, w] as const));
  const isWorkflowSourced = (p: ProjectionIR): boolean =>
    p.query?.sourceKind === "workflow" && !!p.query.source && wfByName.has(p.query.source);
  // A `from <Projection>` projection reads the SOURCE folded projection's
  // persisted `<Proj>Row` read-model table directly — folded projections have
  // no repository — applying the `where` in SQL and projecting the source row's
  // fields via `select`.  The structural twin of the workflow-sourced route.
  const projByName = new Map(ctx.projections.map((p) => [p.name, p] as const));
  const isProjectionSourced = (p: ProjectionIR): boolean =>
    p.query?.sourceKind === "projection" && !!p.query.source && projByName.has(p.query.source);
  const rowLowered = new Map<string, PyPredicate | null>();
  for (const p of projections) {
    if (isWorkflowSourced(p)) {
      const wf = wfByName.get(p.query!.source!)!;
      rowLowered.set(
        p.name,
        p.query!.filter
          ? requireLowered(p, lowerWorkflowFilterToSqlAlchemy(p.query!.filter, wf))
          : null,
      );
    } else if (isProjectionSourced(p)) {
      rowLowered.set(
        p.name,
        p.query!.filter
          ? requireLowered(p, lowerProjectionFilterToSqlAlchemy(p.query!.filter, p.query!.source!))
          : null,
      );
    }
  }

  const models = projections.map((p) => projectionRowModels(p, ctx)).join("");
  // AGGREGATION (whole-table singleton OR grouped) takes precedence over every
  // other shape: it queries the table directly, never through a repository,
  // because the point of the shape is to materialise no source rows at all.
  // Its `where` lowers here so a filtered aggregation keeps its filter
  // (mirrors `rowLowered` above).
  //
  // The source aggregate's read restrictions — its capability filters, its
  // tenancy, a TPH base's every subtype filter — are the read-scope hook's,
  // which reaches the `select_from(<Row>)` of an aggregation like any other
  // read, so a `count()` answers the same rows its `.all` lists.  A read's
  // `ignoring` clause rides the hook's execution option (`aggIgnoring`).
  const aggLowered = new Map<string, PyPredicate | null>();
  for (const p of projections) {
    if ((!wholeTableAggregates(p) && !groupedAggregates(p)) || !p.query?.source) continue;
    const agg = ctx.aggregates.find((a) => a.name === p.query!.source);
    const own = p.query.filter
      ? requireLowered(p, agg ? lowerToSqlAlchemy(p.query.filter, agg, ctx) : null)
      : null;
    aggLowered.set(p.name, own);
  }
  const routeBlocks = projections.map((p) => {
    const grouped = groupedAggregates(p);
    return grouped
      ? groupedProjectionRoute(p, ctx, grouped, aggLowered.get(p.name) ?? null)
      : wholeTableAggregates(p)
        ? aggregateProjectionRoute(p, ctx, aggLowered.get(p.name) ?? null)
        : isWorkflowSourced(p) || isProjectionSourced(p)
          ? rowSourcedProjectionRoute(
              p,
              schemaRow(`${p.query!.source!}Row`),
              rowLowered.get(p.name) ?? null,
              ctx,
            )
          : projectionRoute(p, dispatcherExpr, ctx);
  });
  const body = `${models}router = APIRouter(prefix="/projections", tags=["projections"])\n\n\n${routeBlocks.join("\n\n\n")}`;

  return lines(
    `"""Query-time projection routes.  Auto-generated."""`,
    "",
    "from fastapi import APIRouter, Depends",
    "from pydantic import BaseModel",
    "from sqlalchemy.ext.asyncio import AsyncSession",
    "from typing import Annotated",
    "",
    // A `requires` auth gate (or a currentUser-scoped where/select) binds the
    // request principal — `current_user: User` off the request scope — and a
    // failing gate raises `ForbiddenError` (→ 403) before the query runs.
    // A PRINCIPAL capability filter on a direct-table read weaves the ambient
    // `require_current_user()` accessor into the query (the repository path's
    // rule), so the import is gated on ACTUAL usage — an unused one is ruff
    // F401 on the generated project.
    `from ${PYM.dbEngine} import get_session`,
    // `iso()` — a `datetime` grouping key crosses the wire as its ISO-8601
    // string (see `pyKeyCoerce`).  `money_str()` — the RS-12 money scale a
    // money aggregate is pinned to (`pyCoerce`).  `refersTo` drops each name
    // when unused (an unused import is `F401` under the emitted ruff config).
    "",
    "SessionDep = Annotated[AsyncSession, Depends(get_session)]",
    "",
    "",
    body,
    "",
  );
}

/** The projection's `<Proj>Row` / `<Proj>Response` DTOs — from its `wireShape`
 *  (the declared row shape), id-source columns as `str`. */
function projectionRowModels(proj: ProjectionIR, ctx: EnrichedBoundedContextIR): string {
  const joined = joinReadFieldNames(proj);
  const fieldLines = (proj.wireShape ?? []).map((f: WireField) => {
    const t = f.source === "id" ? "str" : responsePyType(f.type, ctx);
    const optional = f.optional || f.type.kind === "optional";
    // A field read THROUGH a join alias is `None` when the join target is
    // absent (RS-34) — so its response type must admit it, or FastAPI's
    // response validation turns the LEFT JOIN into a 500.  Still REQUIRED
    // (no default): the key is always present, only its value may be null.
    if (!optional && joined.has(f.name) && !t.endsWith("| None")) {
      return `    ${f.name}: ${t} | None`;
    }
    const suffix = optional && !t.endsWith("| None") ? " | None = None" : optional ? " = None" : "";
    return `    ${f.name}: ${t}${suffix}`;
  });
  // A whole-table aggregation yields ONE row, so its response is the row
  // itself — not a list of one.  (The list wrapper on a singleton was the shape
  // that made `select orders = count()` look like a list of counts.)
  const singleton = wholeTableAggregates(proj) !== null;
  return lines(
    `class ${proj.name}Row(BaseModel):`,
    fieldLines.length > 0 ? fieldLines : ["    pass"],
    "",
    "",
    singleton
      ? `class ${proj.name}Response(${proj.name}Row):`
      : `class ${proj.name}Response(${ROOT_MODEL}[list[${proj.name}Row]]):`,
    "    pass",
    "",
    "",
  );
}

/** `GET /projections/<name>`: source rows via the synthesised repo find,
 *  bulk-load each `join` follow, then project each row through `select`.
 *
 *  Shorthand form (`from <Agg> where …`, no declared fields / no `select`): the
 *  enriched `wireShape` already equals the source aggregate's full wire shape, so
 *  each row is just the aggregate's OWN domain→wire serialization — `repo.to_wire(r)`
 *  — exactly what the aggregate's findAll route returns per row. No per-`select`
 *  projection dict is built. */
function projectionRoute(
  proj: ProjectionIR,
  dispatcherExpr: string,
  ctx: EnrichedBoundedContextIR,
): string {
  const source = proj.query!.source!;
  const isShorthand =
    (proj.query!.selects?.length ?? 0) === 0 && !!ctx.aggregates.find((a) => a.name === source);
  const slug = snake(proj.name);
  const fn = N.stem(proj.name);
  // A `requires` gate (default-deny) — or a currentUser-scoped where/select —
  // binds the request principal off the request scope; a failing gate raises
  // ForbiddenError (→ 403) BEFORE the query runs, the read-side twin of a find
  // `requires` gate.
  const [gate] = ladderPredicates(projectionLadder(proj));
  const needsUser = queryProjectionUsesCurrentUser(proj) || !!gate;
  // A parameterised projection binds its parameters from the QUERY STRING —
  // FastAPI infers that from a plain scalar function parameter, exactly as a
  // parameterised `find` route does.  They lead the signature so the
  // `request` / `session` dependencies keep their trailing position.
  const sig = [
    ...projectionParamSig(proj, ctx),
    ...(needsUser ? [`request: ${REQUEST}`] : []),
    "session: SessionDep",
  ].join(", ");
  const projArgs = projectionQueryParams(proj, ctx)
    .map((p) => pyWireToDomain(N.binding(p.name), p.type, ctx))
    .join(", ");
  const out: string[] = [
    `@router.get("/${slug}", response_model=${proj.name}Response, operation_id="${camelId(opProjection(proj.name))}")`,
    `async def ${fn}_projection(${sig}) -> list[dict[str, object]]:`,
    needsUser ? `    current_user: ${USER} = request.state.current_user` : null,
    ...(gate
      ? [
          // renderPyNegatedGuard: a `.contains(...)` membership gate emits
          // `x not in y`, not `not (x in y)` (ruff E713).
          `    if ${renderPyNegatedGuard(gate)}:`,
          `        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: projection ${proj.name}`)})`,
        ]
      : []),
    `    repo = ${repoClass(source)}(session, ${dispatcherExpr})`,
    `    rows = await repo.${N.op(proj.name)}(${projArgs})`,
  ].filter((l): l is string => l != null);
  // join alias → { mapVar, idRow } and the bulk-load lines (dependency order).
  const self = instanceVar({ name: source });
  const aliasMap = new Map<string, JoinedRows>();
  const joins = proj.query!.joins;
  const auxes = proj.query!.auxiliaries;
  for (let i = 0; i < auxes.length; i++) {
    const aux = auxes[i]!;
    const join = joins[i];
    const mapVar = N.binding(aux.mapVar);
    const rowVar = instanceVar({ name: aux.aggName });
    const repoVar = `${N.stem(aux.aggName)}_repo`;
    out.push(`    ${repoVar} = ${repoClass(aux.aggName)}(session, ${dispatcherExpr})`);
    // First hop reads the source aggregate rows (proper id types); later hops
    // read hydrated aggregates from the prior map.
    const idsSource =
      aux.path.length === 1
        ? `[${self}.${N.prop(aux.path[0]!)} for ${self} in rows]`
        : (() => {
            const prev = aliasMap.get(joins[i - 1]?.alias ?? "");
            const finalField = N.prop(aux.path[aux.path.length - 1]!);
            return prev
              ? `[${prev.rowVar}.${finalField} for ${prev.rowVar} in ${prev.mapVar}.values()]`
              : "[]";
          })();
    out.push(
      `    ${mapVar} = {str(${rowVar}.id): ${rowVar} for ${rowVar} in await ${repoVar}.find_many_by_ids(${idsSource})}`,
    );
    if (join)
      aliasMap.set(join.alias, {
        mapVar,
        rowVar,
        idRow: renderPyExpr(join.idRef, { thisName: self }),
      });
  }
  if (isShorthand) {
    // No declared fields / no `select`: each row is the source aggregate's own
    // domain→wire serialization, which equals `<Proj>Row` (same field
    // names/order/types, since `wireShape` was enriched to the aggregate's).
    out.push(`    return [repo.to_wire(${self}) for ${self} in rows]`);
    return out.join("\n");
  }
  // The row's DECLARED wire types, by field name.  A `select` reads DOMAIN
  // values (a hydrated aggregate, or a joined one), so each one is serialised
  // by the aggregate's own `to_wire` renderer — money through `money_str` at
  // the fixed RS-12 scale, datetimes through `iso`.  Without it the response
  // model (which declares `str`) is handed a raw `Decimal`/`datetime` and
  // FastAPI answers 500, and a `select` naming a money column would disagree
  // with that same column read through the aggregate's own route.
  const rowFieldType = new Map(proj.stateFields.map((f) => [f.name, f.type] as const));
  out.push("    return [");
  out.push("        {");
  // One walrus temp per join-alias-reading select, unique inside the dict
  // comprehension's scope (two selects off the same or different aliases are
  // two bindings in ONE scope).
  let joinTmp = 0;
  for (const s of proj.query!.selects ?? []) {
    const t = rowFieldType.get(s.field);
    const joined = joinAliasRead(s.expr, aliasMap);
    let valueExpr: string;
    if (joined) {
      // A select reading a JOIN alias goes through a TOTAL lookup (G2667-D3,
      // dotnet arm: #b75ce2c).  The bulk load is `find_many_by_ids` THROUGH
      // the joined aggregate's repository, so its capability filters apply —
      // a soft-deleted or out-of-tenant target, or an ordinary dangling
      // reference, is simply ABSENT from the map.  Indexing it directly threw
      // `KeyError` — a 500 on data the model permits, from a read that is not
      // even about the missing row.
      //
      // LEFT JOIN semantics (matching the dotnet ruling): the source row
      // survives, the joined field carries `None`.  Dropping the source row
      // instead would let a FOREIGN aggregate's filters change this
      // projection's row count while the source aggregate's own list still
      // shows the row — one silent failure traded for another.  The wire
      // transform (`iso(...)`/`money_str(...)`/…) sits INSIDE the guard, so
      // it never runs on the absent row (`.isoformat()` on `None` would
      // AttributeError right where the guard exists to prevent exactly that).
      const tmp = `__joined_${joinTmp++}`;
      const raw = `${tmp}.${N.prop(joined.member)}`;
      const wired = t ? wireValue(raw, t, ctx, false) : raw;
      valueExpr = `(${wired} if (${tmp} := ${joined.mapVar}.get(str(${joined.idRow}))) is not None else None)`;
    } else {
      const rendered = renderPyExpr(s.expr, { thisName: self });
      valueExpr = t ? wireValue(rendered, t, ctx, false) : rendered;
    }
    out.push(`            "${s.field}": ${valueExpr},`);
  }
  out.push("        }");
  out.push(`        for ${self} in rows`);
  out.push("    ]");
  return out.join("\n");
}

/** `GET /projections/<name>` for a WHOLE-TABLE AGGREGATION (M-T1.3):
 *  one SQL query with `COUNT(*)`/`SUM(...)` over the source table, no rows
 *  materialised.  The shape exists precisely to avoid the naive read — a
 *  `SELECT *` over the whole table with every row rehydrated into a domain
 *  object to produce one integer, which is the scaling failure M-T2.6 removed
 *  from `findAll`.  One row out, so the response is the row itself. */
function aggregateProjectionRoute(
  proj: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  pred: PyPredicate | null,
): string {
  const aggregates = wholeTableAggregates(proj)!;
  const source = proj.query!.source!;
  const agg = ctx.aggregates.find((a) => a.name === source);
  // The source's own row class — a TPH concrete's mapped subclass carries its
  // discriminator — the same row the filter lowering names.
  const row = schemaRow(rowClassName(source));
  const slug = snake(proj.name);
  const fn = N.stem(proj.name);
  const [gate] = ladderPredicates(projectionLadder(proj));
  const needsUser = queryProjectionUsesCurrentUser(proj) || !!gate;
  const sig = [
    ...projectionParamSig(proj, ctx),
    ...(needsUser ? [`request: ${REQUEST}`] : []),
    "session: SessionDep",
  ].join(", ");
  const cols = aggregates.map((s) => pyAggregate(s.aggregate, row, agg, ctx)).join(", ");
  const where = `${pred ? `.where(${pred.expr})` : ""}${pyIgnoringOption(proj.query)}`;
  const out: string[] = [
    `@router.get("/${slug}", response_model=${proj.name}Response, operation_id="${camelId(opProjection(proj.name))}")`,
    `async def ${fn}_projection(${sig}) -> dict[str, object]:`,
    needsUser ? `    current_user: ${USER} = request.state.current_user` : null,
    ...(gate
      ? [
          `    if ${renderPyNegatedGuard(gate)}:`,
          `        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: projection ${proj.name}`)})`,
        ]
      : []),
    `    row = (await session.execute(${SELECT}(${cols}).select_from(${row})${where})).one()`,
    "    return {",
    ...aggregates.map((s, i) => `        "${s.field}": ${pyCoerce(s, `row[${i}]`)},`),
    "    }",
  ].filter((l): l is string => l != null);
  return out.join("\n");
}

/** The SQLAlchemy aggregate call for one `select`.  `count` counts ROWS (no
 *  column — `COUNT(*)`); the rest take the aggregated column, which is
 *  source-row-rooted so it names the ORM row class's attribute. */
function pyAggregate(
  agg: ProjectionAggregateIR,
  row: string,
  src: AggregateIR | undefined,
  ctx: EnrichedBoundedContextIR,
): string {
  if (agg.op === "count" || !agg.arg) return `${FUNC}.count()`;
  // A VALUE-OBJECT LEAF (`sum(b.amount.amount)`) is ONE flattened column on the
  // row class — `amount_amount`, which is what `mapped_column` declared — not
  // the outermost member.  Emitting `arg.member` named an attribute the row
  // class does not have.
  return `${FUNC}.${agg.op}(${row}.${sqlColumnName(aggregateArgColumn(agg.arg, src, ctx))})`;
}

/** Coerce one aggregate result to the projection row's declared wire type.
 *  Postgres returns `numeric` aggregates as `Decimal`/`None` through asyncpg,
 *  so this is load-bearing: an uncoerced `sum` would fail the response model
 *  over an empty table, or ship a Decimal where the row declares a string. */
function pyCoerce(s: AggregateSelect, expr: string): string {
  const c = aggregateCoercion(s);
  if (c.isCount) return `int(${expr} or 0)`;
  // money pins the FIXED wire scale (RS-12) instead of echoing the aggregate's
  // own: `sum`/`max`/`min` come back at the scale the rows were STORED at, so a
  // `money("10.00")` write read back through a projection shipped `"40.00"`
  // where the aggregate's own `to_wire` sends `money_str(...)` → `"40.0000"`
  // (#2549).  `Decimal(_ or 0)` also carries the empty-table zero-default into
  // the same formatter, so it reads `"0.0000"` rather than a bare `"0"`.
  if (c.isMoney) {
    return c.optional
      ? `None if ${expr} is None else ${numericEncode(PY_NUMERIC, "money", "projection-read", expr)}`
      : numericEncode(PY_NUMERIC, "money", "projection-read", `${PY.Decimal}(${expr} or 0)`);
  }
  // An INTEGRAL declared field (`int` / `long`) is an integer on the wire
  // (NUMERIC_WIRE_CODEC), and `float(...)` is not an integer: past 2^53 it
  // corrupts silently (a `long` sum came back `9007199254740992.0` for
  // `…93`), and below it, it shipped `2.0` into a field pydantic declares as
  // `Int32` — accepted only because lax mode re-narrows an integral float
  // (M-T5.23 / F13).  `int(...)` is exact at any magnitude.
  const kind = numericKindOf(s.type);
  if (kind === "int" || kind === "long") {
    return c.optional
      ? `None if ${expr} is None else ${numericEncode(PY_NUMERIC, kind, "projection-read", expr)}`
      : numericEncode(PY_NUMERIC, kind, "projection-read", `${expr} or 0`);
  }
  if (c.optional) return `None if ${expr} is None else ${c.asString ? "str" : "float"}(${expr})`;
  return c.asString ? `str(${expr} or "0")` : `float(${expr} or 0)`;
}

/** `GET /projections/<name>` for a GROUPED aggregation (`group by …`, M-T4.2):
 *  one SQL query — `SELECT <keys>, <aggs> … GROUP BY <keys> ORDER BY <keys>` —
 *  one row per distinct group, no source rows materialised.  The ORDER BY over
 *  the grouping columns is REQUIRED (deterministic cross-backend reads), and
 *  unlike the whole-table singleton the response is the LIST shape
 *  (`RootModel[list[<P>Row]]`), one entry per group. */
function groupedProjectionRoute(
  proj: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  grouped: GroupedSelects,
  pred: PyPredicate | null,
): string {
  const source = proj.query!.source!;
  const agg = ctx.aggregates.find((a) => a.name === source);
  // The source's own row class — a TPH concrete's mapped subclass carries its
  // discriminator — the same row the filter lowering names.
  const row = schemaRow(rowClassName(source));
  const slug = snake(proj.name);
  const fn = N.stem(proj.name);
  const [gate] = ladderPredicates(projectionLadder(proj));
  const needsUser = queryProjectionUsesCurrentUser(proj) || !!gate;
  const sig = [
    ...projectionParamSig(proj, ctx),
    ...(needsUser ? [`request: ${REQUEST}`] : []),
    "session: SessionDep",
  ].join(", ");
  // ONE renderer for every key position (the `select`, the `group_by` and the
  // `order_by` below) so the three can never disagree — Postgres matches a
  // grouped select against the GROUP BY expression syntactically, so a bare
  // column selected against a truncated column grouped is a hard SQL error.
  // Validation pins the shape by emit time — a null here is an internal
  // invariant break.  A COMPUTED key (M-T4.2 date bucket) reuses the SAME
  // SQLAlchemy call the `where` position emits for that intrinsic.
  const keyCol = (e: ExprIR): string => {
    const key = groupKeyOf(e);
    if (!key) {
      throw new Error("internal: a grouped projection's grouping expr must name a source column");
    }
    const col = `${row}.${N.prop(key.column)}`;
    if (key.transform === undefined) return col;
    const sql = SQLALCHEMY_INTRINSIC_SQL[GROUP_KEY_TRANSFORM_INTRINSIC[key.transform]];
    if (!sql) {
      throw new Error(
        `internal: no SQLAlchemy rendering for grouping-key transform '${key.transform}'`,
      );
    }
    return sql(col, []);
  };
  const cols = [
    ...grouped.keys.map((k) => keyCol(k.expr)),
    ...grouped.aggregates.map((s) => pyAggregate(s.aggregate, row, agg, ctx)),
  ].join(", ");
  // GROUP BY and ORDER BY exactly the declared grouping columns — a superset of
  // the selected keys (a column may be grouped without being selected).
  const byCols = grouped.groupBy.map(keyCol).join(", ");
  const where = `${pred ? `.where(${pred.expr})` : ""}${pyIgnoringOption(proj.query)}`;
  const out: string[] = [
    `@router.get("/${slug}", response_model=${proj.name}Response, operation_id="${camelId(opProjection(proj.name))}")`,
    `async def ${fn}_projection(${sig}) -> list[dict[str, object]]:`,
    needsUser ? `    current_user: ${USER} = request.state.current_user` : null,
    ...(gate
      ? [
          // renderPyNegatedGuard: a `.contains(...)` membership gate emits
          // `x not in y`, not `not (x in y)` (ruff E713).
          `    if ${renderPyNegatedGuard(gate)}:`,
          `        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: projection ${proj.name}`)})`,
        ]
      : []),
    "    result = (",
    "        await session.execute(",
    `            ${SELECT}(${cols})`,
    `            .select_from(${row})${where}`,
    `            .group_by(${byCols})`,
    `            .order_by(${byCols})`,
    "        )",
    "    ).all()",
    "    return [",
    "        {",
    ...grouped.keys.map((k, i) => `            "${k.field}": ${pyKeyCoerce(k, `__row[${i}]`)},`),
    ...grouped.aggregates.map(
      (s, i) => `            "${s.field}": ${pyCoerce(s, `__row[${grouped.keys.length + i}]`)},`,
    ),
    "        }",
    "        for __row in result",
    "    ]",
  ].filter((l): l is string => l != null);
  return out.join("\n");
}

/** Coerce one grouping-key column to the projection row's declared wire type.
 *  Most key columns already carry the wire spelling off the ORM row (enums
 *  store their value text, ids/guids read as `str`, ints as `int`); only the
 *  `Decimal`-backed columns need mapping — `money` crosses the wire as its
 *  canonical decimal STRING, a plain `decimal` as a number.  Mirrors the
 *  per-row route, where the same fields pass through untouched. */
function pyKeyCoerce(k: GroupKeySelect, expr: string): string {
  const inner = k.type.kind === "optional" ? k.type.inner : k.type;
  const optional = k.type.kind === "optional";
  const conv =
    inner.kind === "primitive" && inner.name === "money"
      ? // The FIXED money scale (RS-12), not a bare `str`: a grouping KEY reads
        // the stored column, so it shipped whatever scale the row was written
        // at — the group-key twin of the aggregate fix in #2549.
        pyRef(PYM.dbWire, "money_str")
      : inner.kind === "primitive" && inner.name === "decimal"
        ? "float"
        : // A `datetime` key reads back as an aware `datetime` off the driver,
          // but the row declares it as the ISO-8601 wire STRING — the same
          // `iso()` every other datetime crosses the wire through, so the day
          // bucket serialises `2026-08-01T00:00:00Z` like the four other
          // backends instead of failing FastAPI's response validation.
          inner.kind === "primitive" && inner.name === "datetime"
          ? pyRef(PYM.dbWire, "iso")
          : null;
  // A `date` key is a `datetime.date` off the driver; its wire form is its own
  // ISO text, so the conversion is a method call rather than a helper.
  if (!conv && inner.kind === "primitive" && inner.name === "date") {
    return optional
      ? `None if ${expr} is None else ${pyCalendarDateWire(expr)}`
      : pyCalendarDateWire(expr);
  }
  if (!conv) return expr;
  return optional ? `None if ${expr} is None else ${conv}(${expr})` : `${conv}(${expr})`;
}

/** `GET /projections/<name>` for a `from <Workflow>` / `from <Projection>`
 *  projection: read the source's persisted row table (`<Wf>Row` saga-state, or a
 *  folded projection's `<Proj>Row` read-model) directly — neither source has a
 *  repository — with the `where` pushed to SQL, then project each row's fields
 *  through `select` (the candidate alias → the row).  A validated
 *  workflow/projection source carries no `join`/`ignoring`, so there is no
 *  bulk-load / alias-map step. */
function rowSourcedProjectionRoute(
  proj: ProjectionIR,
  row: string,
  pred: PyPredicate | null,
  ctx: EnrichedBoundedContextIR,
): string {
  const slug = snake(proj.name);
  const fn = N.stem(proj.name);
  const where = pred ? `.where(${pred.expr})` : "";
  // A `requires` gate (default-deny) — or a currentUser-scoped select — binds the
  // request principal off the request scope; a failing gate raises ForbiddenError
  // (→ 403) BEFORE the saga read runs.
  const [gate] = ladderPredicates(projectionLadder(proj));
  const needsUser = queryProjectionUsesCurrentUser(proj) || !!gate;
  const sig = [
    ...projectionParamSig(proj, ctx),
    ...(needsUser ? [`request: ${REQUEST}`] : []),
    "session: SessionDep",
  ].join(", ");
  const out: string[] = [
    `@router.get("/${slug}", response_model=${proj.name}Response, operation_id="${camelId(opProjection(proj.name))}")`,
    `async def ${fn}_projection(${sig}) -> list[dict[str, object]]:`,
    needsUser ? `    current_user: ${USER} = request.state.current_user` : null,
    ...(gate
      ? [
          // renderPyNegatedGuard: a `.contains(...)` membership gate emits
          // `x not in y`, not `not (x in y)` (ruff E713).
          `    if ${renderPyNegatedGuard(gate)}:`,
          `        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: projection ${proj.name}`)})`,
        ]
      : []),
    `    rows = (await session.execute(${SELECT}(${row})${where})).scalars().all()`,
    "    return [",
    "        {",
    ...(proj.query!.selects ?? []).map(
      (s) => `            "${s.field}": ${renderPyExpr(s.expr, { thisName: "__row" })},`,
    ),
    "        }",
    "        for __row in rows",
    "    ]",
  ].filter((l): l is string => l != null);
  return out.join("\n");
}

/** One join's bulk-loaded rows. */
interface JoinedRows {
  /** The dict of loaded aggregates by id. */
  mapVar: string;
  /** What a comprehension over them calls one. */
  rowVar: string;
  /** The joined id, read off the source row. */
  idRow: string;
}

/** Detect a `select` expression that reads a JOIN alias (`c.name`) rather
 *  than the source candidate (`o.id`, a bare field — those render off the source row).
 *  The caller (G2667-D3) turns this into a TOTAL lookup instead of the direct
 *  `<mapVar>[str(<idRow>)].<member>` index this used to render unconditionally
 *  — the joined aggregate's own capability filters can leave the id genuinely
 *  absent from the bulk-loaded map (soft-deleted / out-of-tenant / a dangling
 *  reference), so an unconditional index raised `KeyError` on ordinary,
 *  model-permitted data.  Mirrors `joinAliasRead` in the .NET emitter
 *  (query-projection-emit.ts), the sibling arm of the same row. */
function joinAliasRead(
  expr: ExprIR,
  aliasMap: Map<string, JoinedRows>,
): (JoinedRows & { member: string }) | undefined {
  if (expr.kind === "member" && expr.receiver.kind === "ref") {
    const alias = aliasMap.get(expr.receiver.name);
    if (alias) return { ...alias, member: expr.member };
  }
  return undefined;
}
