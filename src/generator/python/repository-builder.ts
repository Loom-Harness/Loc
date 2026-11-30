import { carriesFieldMask } from "../../ir/enrich/mask-taint.js";
import { type ReadOrderTerm, readSortFor } from "../../ir/enrich/read-scope.js";
import { clientSortTieBreak, singleReadOrder } from "../../ir/plan/index.js";
import {
  readFilterRestrictions,
  rowScopeRestrictions,
  rowScopeWriteGuard,
} from "../../ir/plan/row-scope.js";
import { codePointSortFields } from "../../ir/plan/sort-order.js";
import { absenceProbe } from "../../ir/plan/value-object-columns.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type { PayloadIR } from "../../ir/types/loom-ir.js";
import {
  type AssociationIR,
  type ContainmentIR,
  type EnrichedAggregateIR,
  type EnrichedBoundedContextIR,
  type EnrichedEntityPartIR,
  type ExprIR,
  exprUsesCurrentUser,
  type FieldIR,
  type FindIR,
  findUsesCurrentUser,
  isQueryTimeProjection,
  type ParamIR,
  type RepositoryIR,
  type RetrievalIR,
  type TypeIR,
  type WireField,
} from "../../ir/types/loom-ir.js";
import { findRaisesNotFound } from "../../ir/util/key-lookup.js";
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import type { WireMaskPlan } from "../../ir/util/response-wire.js";
import { responseMaskPlan, responseWireFor } from "../../ir/util/response-wire.js";
import { defaultSortOrder } from "../../ir/util/sortable-fields.js";
import { ROW_VERSION_COLUMN } from "../../util/row-version.js";
import { pyGuardedSaveTail } from "./guarded-save-py.js";
import { pyRefAdmissionHelper, pyRefAdmissionLines } from "./ref-admission.js";
import {
  deleteGuardParams,
  guardMethodLines,
  type PyGuardCtx,
  takesExpectedVersion,
} from "./save-precondition.js";
import { pyConflictRaise, pyNotFoundRaise } from "./wire-policy-py.js";

/** The minimal read shape the query-time projection reuse feeds
 *  `viewFindMethod` — a name, an aggregate source, an optional filter and
 *  capability bypass.  The synthesised `repo.<projName>()` read is emitted
 *  from this. */
export interface AggregateReadShape {
  name: string;
  source: { kind: "aggregate"; name: string };
  /** The projection's declared parameters.  Its inlined `where` references
   *  them by name, so the synthesised read must bind them — a parameterless
   *  method rendered a predicate over a free variable. */
  params?: ParamIR[];
  filter?: ExprIR;
  bypassAll?: boolean;
  bypassCaps?: string[];
}

import { rowVersionGuarded } from "../../ir/enrich/version-check.js";
import { aggHasAuditedTarget } from "../../ir/util/audit-capability.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { directParentName } from "../../ir/util/containment-parent.js";
import {
  baseOf,
  discriminatorValue,
  ownFieldsOf,
  tableOwnerName,
} from "../../ir/util/inheritance.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { sortableFields } from "../../ir/util/sortable-fields.js";
import { eventsCarryRowTenant } from "../../ir/util/tenant-stance.js";
import { type ValueCollectionIR, valueCollectionsFor } from "../../ir/util/value-collections.js";
import { mapExprChildren } from "../../ir/util/walk.js";
import { lines } from "../../util/code-builder.js";
import { snake } from "../../util/naming.js";
import { PY_IMPORTS, pyRef } from "../_imports/python.js";
import { numericEncode } from "../_numeric/target.js";
import { provenancedEntries } from "../_payload/provenanced-wire.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { pyCalendarDateWire } from "./codec-spelling.js";
import { renderPyHistoryRepoMethod } from "./emit/audit-history.js";
import { PY_PROV_SUFFIX, provColumn, provenancedFieldsOf } from "./emit/provenance.js";
import {
  documentWriteScopeBody,
  lowerToSqlAlchemy,
  type PyPredicate,
  requireLowered,
  writeScopeDeniesAll,
  writeScopePredicate,
} from "./find-predicate.js";
import { PY_NUMERIC } from "./numeric-codec.js";
import {
  columnsForFields,
  isValueCollectionField,
  joinRowClassName,
  pyColumnAttr,
  rowClassName,
  valueCollectionRowClassName,
} from "./py-columns.js";
import { PY, pyIdType, pyVoOrEnum } from "./py-symbols.js";
import { pyIgnoringOption } from "./read-scope-builder.js";
import { renderPyExpr, renderPyType } from "./render-expr.js";

// Imports derived from use (M-T9.84): the symbols the repository modules spell,
// as `ref()` markers — shared by the relational, embedded, document and
// event-sourced builders.  A repository module's import block is derived from
// the markers that survive into its text (`PY_IMPORTS`), never predicated.
const sa = (name: string): string => pyRef("sqlalchemy", name);
const authUser = (name: string): string => pyRef("app.auth.user", name);
const errors = (name: string): string => pyRef("app.domain.errors", name);
const obsLog = (name: string): string => pyRef("app.obs.log", name);
const wire = (name: string): string => pyRef("app.db.wire", name);
const N = DOMAIN_NAMES.python;
export const R = {
  select: sa("select"),
  delete: sa("delete"),
  func: sa("func"),
  and_: sa("and_"),
  insert: pyRef("sqlalchemy.dialects.postgresql", "insert"),
  IntegrityError: pyRef("sqlalchemy.exc", "IntegrityError"),
  AsyncSession: pyRef("sqlalchemy.ext.asyncio", "AsyncSession"),
  Sequence: pyRef("collections.abc", "Sequence"),
  uuid4: pyRef("uuid", "uuid4"),
  User: authUser("User"),
  current_user: authUser("current_user"),
  require_current_user: authUser("require_current_user"),
  AuditRecordRow: pyRef("app.db.audit", "AuditRecordRow"),
  audit_actor: pyRef("app.db.audit", "audit_actor"),
  ProvenanceRecord: pyRef("app.db.provenance", "ProvenanceRecord"),
  iso: wire("iso"),
  money_str: wire("money_str"),
  required: wire("required"),
  AggregateNotFoundError: errors("AggregateNotFoundError"),
  ConcurrencyError: errors("ConcurrencyError"),
  DomainEvent: pyRef("app.domain.events", "DomainEvent"),
  DomainEventDispatcher: pyRef("app.domain.events", "DomainEventDispatcher"),
  PagedResult: pyRef("app.domain.paging", "PagedResult"),
  ProvLineage: pyRef("app.domain.provenance", "ProvLineage"),
  drain: pyRef("app.domain.provenance", "drain"),
  actor_id: obsLog("actor_id"),
  correlation_id: obsLog("correlation_id"),
  parent_id: obsLog("parent_id"),
  scope_id: obsLog("scope_id"),
} as const;

/** `from app.db.schema import <Row>` — a SQLAlchemy row class. */
export const schemaRow = (name: string): string => pyRef("app.db.schema", name);

/** `from app.domain.<snake(agg)> import <Agg>` — the aggregate class. */
export const aggRef = (agg: { name: string }): string =>
  pyRef(`app.domain.${N.stem(agg.name)}`, agg.name);

/** `from app.domain.<snake(agg)> import <Part>` — a part lives in its
 *  aggregate's module. */
export const partRef = (agg: { name: string }, part: string): string =>
  pyRef(`app.domain.${N.stem(agg.name)}`, part);

// ---------------------------------------------------------------------------
// Repository emission — `app/db/repositories/<snake(agg)>_repository.py`.
//
// Fixed shape (parity with the Hono/.NET repositories):
//   - `find_by_id(id)` loads root + every contained collection + every
//     reference-collection join table, hydrates the aggregate tree
//   - `get_by_id(id)` raises AggregateNotFoundError on missing
//   - `save(agg)` upserts the root row, diff-syncs each contained
//     collection (insert new / update existing / delete removed) AND
//     each reference-collection join table (set semantics, no ordinal), drains
//     events through the dispatcher, commits
//   - `all()` loads + hydrates every root
//   - `delete(id)` — only when the aggregate declares a canonical destroy
//   - `to_wire(root)` — domain → wire dict projection from
//     `agg.wireShape` (the canonical ordered field list)
//
// User-declared finds (`find byX(...) where …`) land in S8.
// ---------------------------------------------------------------------------

/** User-declared finds the v1 surface emits — the auto `all` is the
 *  dedicated method/route pair; paged + union returns land in S12. */
export function emittableFinds(repo: RepositoryIR | undefined): FindIR[] {
  return (repo?.finds ?? []).filter((f) => f.name !== "all");
}

/** The paramless `all` find a repository declares (or the enrichment
 *  synthesises) — the read the dedicated `all()` method serves. */
export function allFindOf(repo: RepositoryIR | undefined): FindIR | undefined {
  return repo?.finds.find((f) => f.name === "all" && f.params.length === 0);
}

/** The lowered `where` of a DECLARED `find all(): X[] where <pred>`, or null
 *  when `all` carries no filter.  Refuses (throws) on a predicate the
 *  SQLAlchemy lowering cannot express, rather than dropping it. */
export function declaredAllFilterPredicate(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
): PyPredicate | null {
  const filter = allFindOf(repo)?.filter;
  if (!filter) return null;
  return requireLowered(
    `find 'all' on '${agg.name}'`,
    lowerToSqlAlchemy(filter, agg, ctx, principalOpts(filter)),
  );
}

/** The `ignoring` stance of the `all()` read, as the read-scope execution
 *  option it carries ("" when it bypasses nothing). */
export function allFindIgnoring(repo: RepositoryIR | undefined): string {
  const all = allFindOf(repo);
  return pyIgnoringOption(all && { bypassAll: all.bypassAll, bypassCaps: all.bypassCaps });
}

/** True when a read of `agg` applies at least one restriction through the
 *  read-scope hook (`read-scope-builder.ts`).  Such an aggregate's by-id read
 *  must run SQL: `session.get` answers from the identity map, so a row an
 *  `ignoring` read loaded earlier in the session would come back unfiltered. */
export function aggHasReadRestrictions(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): boolean {
  return readFilterRestrictions(rowScopeRestrictions(agg, ctx.aggregates)).length > 0;
}

/** The by-id read of a root row into `row`.  With read restrictions it is a
 *  `select` the hook narrows, re-populated so an identity-map object loaded by
 *  an earlier read cannot stand in for it; without, the primary-key get. */
export function byIdReadLine(root: string, scoped: boolean, indent = "        "): string {
  return scoped
    ? `${indent}row = (await self._session.execute(${R.select}(${root}).where(${root}.id == id).execution_options(populate_existing=True))).scalars().first()`
    : `${indent}row = await self._session.get(${root}, id)`;
}

/** How a read whose predicate references `currentUser` must render it.
 *
 *  A `find` DECLARES its principal: `relationalFindMethod` appends a trailing
 *  `current_user: User` parameter when `findUsesCurrentUser(find)`, and the
 *  route handler passes the request principal in — so the bare `current_user`
 *  name the lowerer defaults to is genuinely bound there.
 *
 *  A RETRIEVAL (`retrieval X of A { where: SomeCriterion() }`) and a query-time
 *  projection (`view`) have no such parameter and gain none: their signatures
 *  are `(self, <declared params>, offset, limit)`, fixed by the DSL.  Lowering
 *  their `where` with the default accessor emitted
 *  `WorkOrderRow.technician_user_id == current_user.id` into a method that
 *  binds no `current_user` — an unbound name (F-013).  Python binds at
 *  execution, so `python -m compileall` passes and the first request raises
 *  `NameError`; ruff sees it statically as `F821 Undefined name`.
 *
 *  So these read the AMBIENT accessor instead — `require_current_user()`, the
 *  module-level `ContextVar[User | None]` the auth middleware sets — exactly as
 *  the always-on capability filter does (DEBT-02), and exactly as node's
 *  reified criterion reads `requireCurrentUser()` and .NET's reads
 *  `RequestContext.Current!.CurrentUser!`.
 *
 *  `undefined` for a principal-free predicate, so its emission stays
 *  byte-identical. */
function principalOpts(where: ExprIR | undefined): { principalAccessor: string } | undefined {
  return exprUsesCurrentUser(where)
    ? { principalAccessor: `${R.require_current_user}()` }
    : undefined;
}

/** The `get_by_id_for_write` command-load method — a write-scope existence
 *  pre-guard then `get_by_id`.  Empty (byte-identical repo) when the aggregate
 *  carries no `writeScopeFilter`.  `root` is the SQLAlchemy row class of the
 *  aggregate's owning table; `writePred` the lowered write-scope predicate.
 *
 *  Shared by the relational and the EMBEDDED shapes — an embedded root is a
 *  normal queryable row, so its write scope pushes into the same SQL `where`.
 *  When the predicate has no SQL translation (`writePred` null on an aggregate
 *  that DOES carry a write scope) the guard falls back to the in-app check
 *  rather than silently vanishing — a dropped guard answers 200 to a denied
 *  write. */
export function writeGuardMethod(
  agg: EnrichedAggregateIR,
  root: string,
  writePred: PyPredicate | null,
): (string | null)[] {
  if (!rowScopeWriteGuard(agg)) return [];
  if (!writePred) return writeGuardInApp(agg);
  return [
    "",
    `    async def get_by_id_for_write(self, id: ${pyIdType(agg.name)}) -> ${aggRef(agg)}:`,
    `        __ok = (await self._session.execute(${R.select}(${root}.id).where(${root}.id == id, ${writePred.expr}))).first()`,
    "        if __ok is None:",
    `            ${pyNotFoundRaise(R.AggregateNotFoundError, agg.name, "id")}`,
    "        return await self.get_by_id(id)",
  ];
}

/** The `get_by_id_for_write` command load for a BLOB shape (`shape: document`,
 *  the event-sourced stream) — neither exposes the aggregate's fields as
 *  queryable columns, so the write-scope guard is checked IN-APP over the
 *  LOADED aggregate, exactly where those shapes already evaluate their
 *  capability READ filters.  A row the caller may READ but not WRITE (or a
 *  missing one) raises the same not-found the relational pre-guard does — no
 *  existence leak, and no 200 on a denied write.
 *
 *  `policy { deny write on X }` desugars in-app to the constant `False`, so no
 *  row is ever writable: answer not-found without loading (and without emitting
 *  the `if not (False)` a constant-condition lint would flag).
 *
 *  Empty (byte-identical repo) when the aggregate carries no `writeScopeFilter`;
 *  the routes layer only dispatches here when it is set. */
export function writeGuardInApp(agg: EnrichedAggregateIR): (string | null)[] {
  if (!rowScopeWriteGuard(agg)) return [];
  const notFound = `${pyNotFoundRaise(R.AggregateNotFoundError, agg.name, "id")}`;
  const sig = `    async def get_by_id_for_write(self, id: ${pyIdType(agg.name)}) -> ${aggRef(agg)}:`;
  if (writeScopeDeniesAll(agg)) {
    return [
      "",
      sig,
      `        # policy { deny write on ${agg.name} } — no row is in write scope.`,
      `        ${notFound}`,
    ];
  }
  const pred = documentWriteScopeBody(agg, "found");
  return [
    "",
    sig,
    pred?.usesPrincipal ? `        current_user = ${R.require_current_user}()` : null,
    "        found = await self.find_by_id(id)",
    "        if found is None:",
    `            ${notFound}`,
    ...(pred ? [`        if not (${pred.expr}):`, `            ${notFound}`] : []),
    "        return found",
  ];
}

export function buildPyRepositoryFile(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
): string {
  const aggVar = "aggregate";
  // Reads name the aggregate's own row class: a TPH concrete's is the mapped
  // subclass of its root's, so SQLAlchemy adds the discriminator itself.
  // Every read restriction is the read-scope hook's (`app/db/read_scope.py`).
  const root = schemaRow(rowClassName(agg.name));
  // The WRITE-scope guard predicate (authorization) — null unless
  // the aggregate's write scope is narrower than its read scope.
  const writePred = writeScopePredicate(agg, ctx);
  const scoped = aggHasReadRestrictions(agg, ctx);
  // Pin the enriched element type — the AggregateIR ∩ Enriched
  // intersection's `.parts` otherwise infers the un-enriched element.
  const parts: EnrichedEntityPartIR[] = agg.parts;

  const findByIdRead = byIdReadLine(root, scoped);

  // The implicit `all` findAll is paged (M-T2.6) for a plain relational
  // aggregate — the same predicate the enrichment applies (document / embedded /
  // event-sourced / inheritance subtype keep the bare list).  When paged, `all`
  // gains the page/pageSize/sort/dir controls and returns the `PagedResult`
  // carrier, mirroring an explicit paged find.
  const autoAllFind = repo?.finds.find(
    (f) => f.name === "all" && f.params.length === 0 && !f.filter,
  );
  const pagedAll = autoAllFind ? !!pagedReturn(autoAllFind.returnType) : false;
  // A DECLARED `find all(): X[] where <pred>` keeps its predicate: the `all`
  // read is excluded from `emittableFinds` (it is this dedicated method), so
  // its `where` must be AND-ed in here or the list silently returns every row
  // (eval-closure item 2).  A failed lowering refuses (`requireLowered`), and a
  // principal read weaves the ambient accessor in — `all()` takes no
  // `current_user` parameter.  Its `ignoring` stance narrows the capability
  // filter exactly as a declared find's does.
  const allPred = declaredAllFilterPredicate(agg, repo, ctx);
  const allWhere = `${whereClause(allPred)}${allFindIgnoring(repo)}`;
  const allSortMap = sortableFields(agg)
    .map((wf) => `${JSON.stringify(wf)}: ${JSON.stringify(N.prop(wf))}`)
    .join(", ");
  const allMethodLines = pagedAll
    ? [
        `    async def all(self, page: int, page_size: int, sort: str, dir: str) -> ${R.PagedResult}[${aggRef(agg)}]:`,
        "        offset = (page - 1) * page_size",
        `        _sort_columns = {${allSortMap}}`,
        `        _sort_attr = ${pyClientSortColumn(root, '_sort_columns.get(sort, "id")', agg)}`,
        `        _order = (_sort_attr.desc() if dir == "desc" else _sort_attr.asc(), ${pyOrderTerms(root, clientSortTieBreak())})`,
        "        total = (",
        `            await self._session.execute(${R.select}(${R.func}.count()).select_from(${root})${allWhere})`,
        "        ).scalar_one()",
        "        total_pages = (total + page_size - 1) // page_size if page_size > 0 else 0",
        "        rows = (",
        `            await self._session.execute(${R.select}(${root})${allWhere}.order_by(*_order).limit(page_size).offset(offset))`,
        "        ).scalars().all()",
        `        items = ${hydrateListExpr(agg)}`,
        findExecutedLine(agg, "all", "total"),
        `        return ${R.PagedResult}(items=items, page=page, page_size=page_size, total=total, total_pages=total_pages)`,
      ]
    : [
        `    async def all(self) -> list[${aggRef(agg)}]:`,
        `        rows = (await self._session.execute(${R.select}(${root})${allWhere})).scalars().all()`,
        `        return ${hydrateListExpr(agg)}`,
      ];

  const body = lines(
    // The refusal a reference-admission probe miss raises (ref-admission.ts).
    pyRefAdmissionHelper(agg, ctx),
    `class ${agg.name}Repository:`,
    `    def __init__(self, session: ${R.AsyncSession}, events: ${R.DomainEventDispatcher}) -> None:`,
    "        self._session = session",
    "        self._events = events",
    "",
    `    async def find_by_id(self, id: ${pyIdType(agg.name)}) -> ${aggRef(agg)} | None:`,
    findByIdRead,
    "        if row is None:",
    "            return None",
    "        return await self._hydrate(row)",
    "",
    `    async def get_by_id(self, id: ${pyIdType(agg.name)}) -> ${aggRef(agg)}:`,
    "        found = await self.find_by_id(id)",
    // aggregate_loaded (debug) — `found` is a bool so a downstream filter can
    // grep failed loads by (event="aggregate_loaded", found=false).  Mirrors the
    // Hono/.NET repo emission.
    `        ${PY.log}("debug", "aggregate_loaded", aggregate=${JSON.stringify(agg.name)}, id=str(id), found=found is not None)`,
    "        if found is None:",
    `            ${pyNotFoundRaise(R.AggregateNotFoundError, agg.name, "id")}`,
    "        return found",
    // The command-load path (authorization): a mutation route
    // loads through this when the aggregate's WRITE scope is narrower than its
    // READ scope.  A write-scope existence pre-guard runs first — a row the
    // caller may READ but not WRITE (or a missing one) → 404, no existence
    // leak; then `get_by_id` hydrates (its read filter is always ⊇ the write
    // scope).  Emitted only when `writeScopeFilter` is set.
    ...writeGuardMethod(agg, root, writePred),
    "",
    ...allMethodLines,
    ...emittableFinds(repo).flatMap((f) => ["", relationalFindMethod(agg, f, ctx)]),
    "",
    `    async def find_many_by_ids(self, ids: list[${pyIdType(agg.name)}]) -> list[${aggRef(agg)}]:`,
    `        rows = (await self._session.execute(${R.select}(${root}).where(${root}.id.in_(list(ids))))).scalars().all()`,
    `        return ${hydrateListExpr(agg)}`,
    ...queryProjectionViews(agg, ctx).flatMap((v) => ["", viewFindMethod(agg, v, ctx)]),
    ...aggregateRetrievals(agg, ctx).flatMap((r) => ["", runMethod(agg, r, ctx)]),
    "",
    saveMethod(agg, ctx, aggVar),
    canonicalDestroy(agg) ? ["", deleteMethod(agg, ctx)] : null,
    ...guardMethods(agg, ctx).flatMap((m) => ["", m]),
    "",
    hydrateMethod(agg, ctx),
    hasChildCollections(agg) ? ["", hydrateManyMethod(agg, ctx)] : null,
    ...parts.flatMap((p) => ["", partHydrateMethod(p, agg, ctx)]),
    "",
    toWireMethod(agg, ctx),
    aggHasFieldMask(agg) ? ["", toWireMaskedMethod(agg, ctx.payloads)] : null,
    ...parts.flatMap((p) => ["", partWireMethod(p, agg, ctx)]),
    aggHasAuditedTarget(agg) ? ["", recordAuditMethod()] : null,
    // Entity history (docs/audit.md) — the read over `audit_records`, gated on
    // the enrichment-derived find so it appears exactly where a route needs it.
    repo?.historyFind ? ["", renderPyHistoryRepoMethod(agg)] : null,
  );

  return lines(`"""${agg.name} repository.  Auto-generated."""`, "", PY_IMPORTS, "", "", body, "");
}

// --- finds -------------------------------------------------------------------

/** `Row.col.asc(), …` — a list of order terms over the row class's columns. */
function pyOrderTerms(
  root: string,
  terms: readonly ReadOrderTerm[],
  codePoint: ReadonlySet<string> = new Set(),
): string {
  return terms
    .map(
      (t) =>
        `${root}.${N.prop(t.field)}${codePoint.has(t.field) ? '.collate("C")' : ""}.${t.direction}()`,
    )
    .join(", ");
}

/** The ORDER BY operand of the caller's whitelisted `?sort=` attribute
 *  (`attr`): a text or enum column collates by code point like every other
 *  sort (`src/ir/plan/sort-order.ts`). */
function pyClientSortColumn(root: string, attr: string, agg: EnrichedAggregateIR): string {
  const collated = sortableFields(agg).filter((wf) => codePointSortFields(agg.fields).has(wf));
  const col = `getattr(${root}, ${attr})`;
  if (collated.length === 0) return col;
  const names = collated.map((wf) => JSON.stringify(N.prop(wf))).join(", ");
  return `(lambda __c: __c.collate("C") if ${attr} in {${names}} else __c)(${col})`;
}

/** The method behind a widened single-row read (`find(C) ignoring …` /
 *  `find(id) ignoring …` / `findBy(…) ignoring …`) — derived in enrichment,
 *  never route-exposed, called from workflow / handler / service bodies. */
function isWidenedRowRead(find: FindIR): boolean {
  return (
    !!find.synthesized &&
    find.returnType.kind === "optional" &&
    (!!find.bypassAll || (find.bypassCaps?.length ?? 0) > 0)
  );
}

/** One repository method per user-declared find.  A `where` clause
 *  lowers to a SQLAlchemy predicate; a clause-less find falls back to
 *  convention-matching its params to columns. */
export function relationalFindMethod(
  agg: EnrichedAggregateIR,
  find: FindIR,
  ctx: EnrichedBoundedContextIR,
  bulkHydrate = true,
): string {
  const root = schemaRow(rowClassName(agg.name));
  const params = find.params.map((p) => `${N.binding(p.name)}: ${renderPyType(p.type)}`);
  // currentUser-scoped finds take the actor as the trailing parameter;
  // the predicate renders `current_user.<claim>` as a plain bind value.  A
  // widened single-row read's method is called from bodies only, which hold
  // no `current_user` to pass, so it reads the AMBIENT principal instead —
  // exactly as the criterion's shared retrieval does (`principalOpts`).
  const ambient = isWidenedRowRead(find);
  if (findUsesCurrentUser(find) && !ambient) params.push(`current_user: ${R.User}`);
  // §F2 (Wave 2 packet 2.4): a DECLARED `find.filter` that fails to lower
  // must REFUSE, not silently fall through as "no filter" — `requireLowered`
  // is what stops a validator gap here from becoming an unfiltered read.
  const pred = find.filter
    ? requireLowered(
        `find '${find.name}' on '${agg.name}'`,
        lowerToSqlAlchemy(find.filter, agg, ctx, ambient ? principalOpts(find.filter) : undefined),
      )
    : null;
  // A `find … ignoring <Cap>`/`ignoring *` drops the named restrictions for
  // this read only, through the read-scope hook's execution option.
  const where = `${whereClause(pred)}${pyIgnoringOption(find)}`;
  const isList = find.returnType.kind === "array";
  // Paged find (P3b): count + limit/offset against the same predicate,
  // returning the shared PagedResult carrier (1-based page).
  if (pagedReturn(find.returnType)) {
    const sig = ["self", ...params, "page: int", "page_size: int", "sort: str", "dir: str"].join(
      ", ",
    );
    // Server-side sort (M-T2.6): whitelist maps each wire key to its snake
    // column attr; an unknown key falls back to `id` (stable default order).
    const sortMap = sortableFields(agg)
      .map((wf) => `${JSON.stringify(wf)}: ${JSON.stringify(N.prop(wf))}`)
      .join(", ");
    const declaredTerms = defaultSortOrder(find.defaultSort);
    const declaredOrder = declaredTerms
      ? pyOrderTerms(root, declaredTerms, codePointSortFields(agg.fields))
      : undefined;
    return lines(
      `    async def ${N.op(find.name)}(${sig}) -> ${R.PagedResult}[${aggRef(agg)}]:`,
      "        offset = (page - 1) * page_size",
      `        _sort_columns = {${sortMap}}`,
      ...(declaredOrder
        ? [
            // An unwhitelisted `sort` (the route's `""` default) takes the
            // read's declared order (`defaultSortOrder`).
            "        _sort_key = _sort_columns.get(sort)",
            `        _order = (${pyClientSortColumn(root, "_sort_key", agg)}.desc() if dir == "desc" else ${pyClientSortColumn(root, "_sort_key", agg)}.asc(), ${pyOrderTerms(root, clientSortTieBreak())}) if _sort_key is not None else (${declaredOrder},)`,
          ]
        : [
            `        _sort_attr = ${pyClientSortColumn(root, '_sort_columns.get(sort, "id")', agg)}`,
            `        _order = (_sort_attr.desc() if dir == "desc" else _sort_attr.asc(), ${pyOrderTerms(root, clientSortTieBreak())})`,
          ]),
      `        total = (`,
      `            await self._session.execute(${R.select}(${R.func}.count()).select_from(${root})${where})`,
      "        ).scalar_one()",
      "        total_pages = (total + page_size - 1) // page_size if page_size > 0 else 0",
      `        rows = (`,
      `            await self._session.execute(${R.select}(${root})${where}.order_by(*_order).limit(page_size).offset(offset))`,
      "        ).scalars().all()",
      `        items = ${hydrateListExpr(agg, bulkHydrate)}`,
      findExecutedLine(agg, find.name, "total"),
      `        return ${R.PagedResult}(items=items, page=page, page_size=page_size, total=total, total_pages=total_pages)`,
    );
  }
  const sig = ["self", ...params].join(", ");
  if (isList) {
    return lines(
      `    async def ${N.op(find.name)}(${sig}) -> list[${aggRef(agg)}]:`,
      `        rows = (await self._session.execute(${R.select}(${root})${where})).scalars().all()`,
      `        items = ${hydrateListExpr(agg, bulkHydrate)}`,
      findExecutedLine(agg, find.name, "len(items)"),
      "        return items",
    );
  }
  // A natural-key `getBy` answers the find-absence 404, never a `None`.
  const raises = findRaisesNotFound(find);
  const firstMatch = singleReadOrder(find);
  const orderBy = firstMatch ? `.order_by(${pyOrderTerms(root, firstMatch)})` : "";
  return lines(
    `    async def ${N.op(find.name)}(${sig}) -> ${aggRef(agg)}${raises ? "" : " | None"}:`,
    `        row = (await self._session.execute(${R.select}(${root})${where}${orderBy})).scalars().first()`,
    findExecutedLine(agg, find.name, "0 if row is None else 1"),
    "        if row is None:",
    raises
      ? `            raise ${R.AggregateNotFoundError}("not_found")`
      : "            return None",
    "        return await self._hydrate(row)",
  );
}

/**
 * An IN-MEMORY paged find over a NON-RELATIONAL carrier (`shape: document`,
 * `persistedAs: eventLog`) — ledger row `F2-CB-C1`.
 *
 * Both those repositories rehydrate the whole set and filter it in Python, and
 * neither had a paged branch: the route, the port Protocol and the response
 * model all read `pagedReturn(find.returnType)` and were built for the
 * `PagedResult` contract with four extra arguments, while the implementation
 * kept emitting the unpaged `async def in_region(self, region) -> Order`.  The
 * route then called it with five arguments and read `.items` off the answer —
 * a `TypeError` on the first request, from a model that generates and validates
 * clean.
 *
 * Semantics follow java's shipped in-memory implementation (the reference the
 * ledger names): filter, then a WHITELISTED sort, then the slice, with `total`
 * counted BEFORE the page.  `sortableFields` is the same allowlist the
 * relational branch uses, so an unknown `?sort=` key can never reach an
 * attribute name, and the default order is the id.
 *
 * `loadLines` binds `items`; `filteredExpr` is the caller's own comprehension
 * over it, so each builder keeps its capability-filter composition.
 */
export function pyInMemoryPagedFind(
  agg: EnrichedAggregateIR,
  find: FindIR,
  opts: { sig: string; loadLines: readonly string[]; filteredExpr: string },
): string {
  const sortMap = sortableFields(agg)
    .map((wf) => `${JSON.stringify(wf)}: ${JSON.stringify(N.prop(wf))}`)
    .join(", ");
  return lines(
    `    async def ${N.op(find.name)}(${opts.sig}) -> ${R.PagedResult}[${aggRef(agg)}]:`,
    ...opts.loadLines,
    `        matched = ${opts.filteredExpr}`,
    "        total = len(matched)",
    "        total_pages = (total + page_size - 1) // page_size if page_size > 0 else 0",
    `        _sort_columns = {${sortMap}}`,
    '        _sort_attr = _sort_columns.get(sort, "id")',
    // An absent key sorts last ascending (first descending); text compares by
    // code point (`src/ir/plan/sort-order.ts`).  An unwhitelisted `sort` (the
    // route's `""` default) takes the read's declared order, one stable pass
    // per term from the last.
    ...pyDeclaredOrderLines(find),
    `        ${pyDeclaredOrderLines(find).length > 0 ? "else:\n            " : ""}matched = sorted(matched, key=lambda x: (lambda __k: (__k is None, __k))(getattr(x, _sort_attr)), reverse=dir == "desc")`,
    "        offset = (page - 1) * page_size",
    "        page_items = matched[offset : offset + page_size]",
    findExecutedLine(agg, find.name, "len(page_items)"),
    `        return ${R.PagedResult}(items=page_items, page=page, page_size=page_size, total=total, total_pages=total_pages)`,
  );
}

/** The `if` head and per-term passes of a paged in-memory read's declared
 *  order (`defaultSortOrder`), taken when the caller's `sort` names no
 *  whitelisted column; empty when the read declares none. */
function pyDeclaredOrderLines(find: FindIR): string[] {
  const declared = defaultSortOrder(find.defaultSort);
  if (!declared) return [];
  return [
    "        if sort not in _sort_columns:",
    ...[...declared]
      .reverse()
      .map(
        (t) =>
          `            matched = sorted(matched, key=lambda x: (lambda __k: (__k is None, __k))(x.${N.prop(t.field)}), reverse=${t.direction === "desc" ? "True" : "False"})`,
      ),
  ];
}

/** The paged find's four extra wire parameters, in the order every backend's
 *  route passes them. */
export const PY_PAGED_FIND_PARAMS: readonly string[] = [
  "page: int",
  "page_size: int",
  "sort: str",
  "dir: str",
];

/** The `find_executed` (debug) catalog line for a repository find method —
 *  `rows` is an integer count expression (cardinality-mapped by the caller).
 *  Mirrors the Hono/.NET repo emission so cross-backend log consumers see the
 *  same event identity + field set.  Shared with the document / embedded /
 *  event-sourced repository builders. */
export function findExecutedLine(
  agg: EnrichedAggregateIR,
  findName: string,
  rowsExpr: string,
): string {
  return `        ${PY.log}("debug", "find_executed", aggregate=${JSON.stringify(agg.name)}, find=${JSON.stringify(findName)}, rows=${rowsExpr})`;
}

/** The `.where(...)` suffix of a root read's own predicate (its find /
 *  retrieval `where`), or "" when it has none.  The read's restrictions — the
 *  TPH discriminator, capability filters, tenancy — are never spelled here:
 *  the mapped subclass carries the discriminator and the read-scope hook
 *  carries the rest. */
export function whereClause(pred: PyPredicate | null): string {
  return pred ? `.where(${pred.expr})` : "";
}

// --- query-time projection reads + retrievals ----------------------------------

/** Query-time projections (read-path-architecture.md rev.13) sourced from this
 *  aggregate, adapted to the read shape `viewFindMethod` consumes so the
 *  synthesised `repo.<projName>()` read follows (`join`) + projects (`select`)
 *  from a plain filtered aggregate read. */
export function queryProjectionViews(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): AggregateReadShape[] {
  return (ctx.projections ?? [])
    .filter((p) => isQueryTimeProjection(p) && p.query?.source === agg.name)
    .map((p) => ({
      name: p.name,
      source: { kind: "aggregate" as const, name: agg.name },
      params: p.params ?? [],
      ...(p.query?.filter ? { filter: p.query.filter } : {}),
      ...(p.query?.bypassAll ? { bypassAll: true } : {}),
      ...(p.query?.bypassCaps ? { bypassCaps: p.query.bypassCaps } : {}),
    }));
}

export function aggregateRetrievals(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): RetrievalIR[] {
  return (ctx.retrievals ?? []).filter(
    (r) => r.targetType.kind === "entity" && r.targetType.name === agg.name,
  );
}

/** Per-query-projection repository find — the lowered filter over the source
 *  aggregate (no filter → all).  The query-projection router calls this. */
function viewFindMethod(
  agg: EnrichedAggregateIR,
  view: AggregateReadShape,
  ctx: EnrichedBoundedContextIR,
): string {
  const root = schemaRow(rowClassName(agg.name));
  // Same refusal discipline as `findQueryMethod` above — a declared
  // `view.filter` that fails to lower must not silently drop.
  const pred = view.filter
    ? requireLowered(
        `query-time projection '${view.name}' on '${agg.name}'`,
        lowerToSqlAlchemy(view.filter, agg, ctx, principalOpts(view.filter)),
      )
    : null;
  // A read `… ignoring <Cap>`/`ignoring *` drops the named restrictions for
  // this read only.
  const where = `${whereClause(pred)}${pyIgnoringOption(view)}`;
  const viewParams = (view.params ?? []).map(
    (p) => `${N.binding(p.name)}: ${renderPyType(p.type)}`,
  );
  const viewSig = ["self", ...viewParams].join(", ");
  return lines(
    `    async def ${N.op(view.name)}(${viewSig}) -> list[${aggRef(agg)}]:`,
    `        rows = (await self._session.execute(${R.select}(${root})${where})).scalars().all()`,
    `        items = ${hydrateListExpr(agg)}`,
    findExecutedLine(agg, view.name, "len(items)"),
    "        return items",
  );
}

/** Retrieval runner — `where` + `sort` + call-site offset/limit paging
 *  (retrieval.md: page is never part of the declaration).  The
 *  criterion is inlined (`where` carries the substituted predicate) —
 *  the IR contract explicitly supports non-reifying backends. */
export function runMethod(
  agg: EnrichedAggregateIR,
  retrieval: RetrievalIR,
  ctx: EnrichedBoundedContextIR,
  /** False on the embedded repository, which hydrates per row (no
   *  `_hydrate_many`) — the same switch `relationalFindMethod` takes. */
  bulkHydrate = true,
): string {
  const root = schemaRow(rowClassName(agg.name));
  const name = `run_${N.stem(retrieval.name)}`;
  // The runner appends its own `offset` / `limit` paging keywords (callers
  // pass them by name), so a criterion param of either name would be a
  // duplicate argument — a SyntaxError.  The colliding param is renamed in the
  // signature and the predicate instead; callers pass criterion args
  // positionally, so the rename is invisible to them.
  const renames = runnerParamRenames(retrieval.params.map((p) => p.name));
  const where = renames.size > 0 ? renameParamRefs(retrieval.where, renames) : retrieval.where;
  const pred = requireLowered(
    `retrieval '${retrieval.name}' on '${agg.name}'`,
    lowerToSqlAlchemy(where, agg, ctx, principalOpts(where)),
  );
  // The declared terms with the `id` tie-break, or `id` alone (`readSortFor`)
  // — never the database's physical order, so a criterion `find` taking the
  // first match answers the same row as every other backend.
  // A text or enum column sorts by code point (`COLLATE "C"`, the one sort
  // order — `src/ir/plan/sort-order.ts`).
  const codePoint = codePointSortFields(agg.fields);
  const orderBy = `.order_by(${readSortFor(retrieval.sort)
    .map((t) => {
      const name = t.path[0]!.name;
      const col = `${root}.${N.prop(name)}`;
      return `${codePoint.has(name) ? `${col}.collate("C")` : col}.${t.direction}()`;
    })
    .join(", ")})`;
  const params = [
    "self",
    ...retrieval.params.map(
      (p) => `${N.binding(renames.get(p.name) ?? p.name)}: ${renderPyType(p.type)}`,
    ),
    "offset: int | None = None",
    "limit: int | None = None",
  ];
  return lines(
    `    async def ${name}(${params.join(", ")}) -> list[${aggRef(agg)}]:`,
    // A widened read's own retrieval (`… ignoring …`) drops the restrictions
    // its stance names; the shared retrieval carries none.
    `        query = ${R.select}(${root})${whereClause(pred)}${orderBy}${pyIgnoringOption(retrieval)}`,
    "        if offset is not None:",
    "            query = query.offset(offset)",
    "        if limit is not None:",
    "            query = query.limit(limit)",
    "        rows = (await self._session.execute(query)).scalars().all()",
    `        items = ${hydrateListExpr(agg, bulkHydrate)}`,
    findExecutedLine(agg, name, "len(items)"),
    "        return items",
  );
}

/** Retrieval runner over a carrier whose state is not queryable columns — the
 *  document blob and the event-sourced fold.  Same `run_<retrieval>` contract
 *  as the relational {@link runMethod} (the handler calls it whatever the
 *  saving shape): the `where` is evaluated in-app over the rehydrated
 *  instances bound to `x`, AND-ed with the carrier's in-app capability
 *  predicate, then the `sort:` terms and the call-site
 *  `offset`/`limit` page apply to the list.  `loadLines` must bind `items` to
 *  every candidate instance. */
export function pyInMemoryRunMethod(
  agg: EnrichedAggregateIR,
  retrieval: RetrievalIR,
  opts: {
    loadLines: readonly string[];
    /** The carrier's in-app capability conjunct over `x`, if any. */
    capability?: { expr: string; usesPrincipal: boolean } | null;
  },
): string {
  const name = `run_${N.stem(retrieval.name)}`;
  const renames = runnerParamRenames(retrieval.params.map((p) => p.name));
  const where = renames.size > 0 ? renameParamRefs(retrieval.where, renames) : retrieval.where;
  const params = [
    "self",
    ...retrieval.params.map(
      (p) => `${N.binding(renames.get(p.name) ?? p.name)}: ${renderPyType(p.type)}`,
    ),
    "offset: int | None = None",
    "limit: int | None = None",
  ];
  const conds = [opts.capability?.expr, renderPyExpr(where, { thisName: "x" })]
    .filter((c): c is string => c != null)
    .map((c) => `(${c})`);
  // A capability or criterion naming `currentUser` reads the ambient
  // principal — the call site passes none, exactly as for the relational runner.
  const bindPrincipal = !!opts.capability?.usesPrincipal || exprUsesCurrentUser(where);
  // Stable sorts applied last-key-first give the multi-key order with a
  // per-term direction; an absent key sorts last ascending and first
  // descending, text by code point (`src/ir/plan/sort-order.ts`).
  const sorts = [...retrieval.sort]
    .reverse()
    .map(
      (t) =>
        `        result.sort(key=lambda x: (lambda __k: (__k is None, __k))(x.${t.path.map((s) => N.prop(s.name)).join(".")})${t.direction === "desc" ? ", reverse=True" : ""})`,
    );
  return lines(
    `    async def ${name}(${params.join(", ")}) -> list[${aggRef(agg)}]:`,
    ...opts.loadLines,
    ...(bindPrincipal ? [`        current_user = ${R.require_current_user}()`] : []),
    `        result = [x for x in items if ${conds.join(" and ")}]`,
    ...sorts,
    "        if offset is not None:",
    "            result = result[offset:]",
    "        if limit is not None:",
    "            result = result[:limit]",
    findExecutedLine(agg, name, "len(result)"),
    "        return result",
  );
}

/** The runner's own paging keywords, which a criterion param must not reuse. */
const RUNNER_PAGING_PARAMS: ReadonlySet<string> = new Set(["offset", "limit"]);

/** Criterion param name → the name the runner declares it under: a param that
 *  collides with a paging keyword takes a trailing `_` (repeated until it is
 *  free of every other param).  Empty when nothing collides. */
function runnerParamRenames(params: readonly string[]): Map<string, string> {
  const renames = new Map<string, string>();
  const taken = new Set(params.map((p) => N.binding(p)));
  for (const p of params) {
    if (!RUNNER_PAGING_PARAMS.has(N.binding(p))) continue;
    let name = `${p}_`;
    while (taken.has(N.binding(name))) name = `${name}_`;
    taken.add(N.binding(name));
    renames.set(p, name);
  }
  return renames;
}

/** `e` with every reference to a renamed PARAM spelled by its new name. */
function renameParamRefs(e: ExprIR, renames: ReadonlyMap<string, string>): ExprIR {
  if (e.kind === "ref" && e.refKind === "param") {
    const name = renames.get(e.name);
    return name ? { ...e, name } : e;
  }
  return mapExprChildren(e, (c) => renameParamRefs(c, renames));
}

// --- hydration (row → domain) ----------------------------------------------

/** Row attribute → domain ctor kwarg conversion for one scalar column. */
function hydrateScalar(expr: string, t: TypeIR, optional: boolean): string {
  const inner = t.kind === "optional" ? t.inner : t;
  const opt = optional || t.kind === "optional";
  const wrap = (conv: string): string =>
    opt ? `(${conv} if ${expr} is not None else None)` : conv;
  if (inner.kind === "primitive" && inner.name === "decimal")
    return wrap(numericEncode(PY_NUMERIC, "decimal", "repo-read", expr));
  if (inner.kind === "enum") return wrap(`${pyVoOrEnum(inner.name)}(${expr})`);
  if (inner.kind === "id") return wrap(`${pyIdType(inner.targetName)}(${expr})`);
  if (inner.kind === "array") {
    if (inner.element.kind === "enum") {
      return wrap(`[${pyVoOrEnum(inner.element.name)}(__v) for __v in ${expr}]`);
    }
    if (inner.element.kind === "primitive" && inner.element.name === "decimal") {
      return wrap(
        `[${numericEncode(PY_NUMERIC, "decimal", "repo-read", "__v")} for __v in ${expr}]`,
      );
    }
    return wrap(`list(${expr})`);
  }
  return expr;
}

/** Domain ctor call for one value-object field, reading the flattened leaf
 *  columns off `rowVar`.  Recurses through a nested value object (`Addr.geo:
 *  Geo` → `Addr(row.home_line1, Geo(row.home_geo_lat, row.home_geo_lng))`) so
 *  the columns read are exactly the ones `py-columns.columnsFor` created. */
function hydrateVo(
  rowVar: string,
  voName: string,
  prefix: string,
  optional: boolean,
  ctx: EnrichedBoundedContextIR,
  /** True when this group's leaf columns are ALL nullable because this value
   *  object — or one enclosing it — is optional.  Distinct from `optional`,
   *  which is only about THIS field: a required `Geo` nested inside an optional
   *  `Addr` has non-null-looking leaves in the IR and nullable columns in the
   *  schema, so the unwrap below has to follow the enclosing group, not the
   *  field. */
  nullableGroup: boolean = optional,
): string | undefined {
  const vo = findValueObjectInScope(ctx, voName);
  if (!vo) return undefined;
  const args = vo.fields
    .map((vf) => {
      const inner = vf.type.kind === "optional" ? vf.type.inner : vf.type;
      const leafOptional = vf.optional || vf.type.kind === "optional";
      const path = `${prefix}_${vf.name}`;
      if (inner.kind === "valueobject") {
        const nested = hydrateVo(
          rowVar,
          inner.name,
          path,
          leafOptional,
          ctx,
          nullableGroup || leafOptional,
        );
        if (nested !== undefined) return nested;
      }
      // An optional value object makes EVERY one of its flattened leaf columns
      // nullable, but the `is not None` probe below narrows only the ONE column
      // it reads — the rest stay `str | None` (`Decimal | None`, …) against a
      // constructor wanting `str`, which mypy --strict rejects once per
      // required subfield per read path.  Inside the guard the value object is
      // known present, so each REQUIRED leaf is unwrapped by `required()` — the
      // python spelling of the node backend's `!`.  A subfield that is optional
      // IN the value object keeps its own null: with the VO present that one
      // really can be absent.  (Ported from #2872, which fixed the pre-recursion
      // inline version this helper replaced.)
      const col = `${rowVar}.${N.prop(path)}`;
      return hydrateScalar(
        nullableGroup && !leafOptional ? `${R.required}(${col})` : col,
        vf.type,
        false,
      );
    })
    .join(", ");
  const ctor = `${pyVoOrEnum(voName)}(${args})`;
  if (!optional) return ctor;
  // Absent exactly when every leaf the shared rule probes is NULL.
  const probe = absenceProbe(prefix, { kind: "valueobject", name: voName }, ctx);
  if (probe.length === 0) return ctor;
  const absent = probe.map((l) => `${rowVar}.${N.prop(l.prop)} is None`).join(" and ");
  return `(None if ${absent} else ${ctor})`;
}

/** Domain ctor kwarg for one declared field, reading flattened columns
 *  off `rowVar`.  Ref collections are passed in as pre-loaded locals. */
export function hydrateField(rowVar: string, f: FieldIR, ctx: EnrichedBoundedContextIR): string {
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  const opt = f.optional || f.type.kind === "optional";
  if (t.kind === "valueobject") {
    const hydrated = hydrateVo(rowVar, t.name, f.name, opt, ctx);
    if (hydrated !== undefined) return hydrated;
  }
  return hydrateScalar(`${rowVar}.${N.prop(f.name)}`, f.type, f.optional);
}

/** Reconstruct a value-object-collection list from its loaded child rows
 *  (`<field>_rows`).  Each row → the VO ctor over its flattened columns,
 *  read with the same `hydrateScalar` conversions as a single VO field; the
 *  ctor re-checks the VO invariant.  Elements are identity-less, so the list
 *  is rebuilt wholesale (ordinal order preserved by the SELECT's order_by). */
export function hydrateValueCollection(
  vc: ValueCollectionIR,
  rowVar: string,
  ctx: EnrichedBoundedContextIR,
): string {
  const vo = findValueObjectInScope(ctx, vc.voName);
  const args = (vo?.fields ?? [])
    .map((vf) => hydrateScalar(`${rowVar}.${N.prop(vf.name)}`, vf.type, false))
    .join(", ");
  return `[${pyVoOrEnum(vc.voName)}(${args}) for ${rowVar} in ${N.stem(vc.fieldName)}_rows]`;
}

/** True when the aggregate carries at least one child collection that
 *  `_hydrate` would load with its own per-row SELECT (contained parts,
 *  reference-collection join tables, or value-object collections).  Only
 *  these aggregates suffer the list-hydration N+1, so only these get a
 *  bulk `_hydrate_many`; a scalar-only aggregate's `_hydrate` touches the
 *  DB zero extra times, so list sites stay on the plain comprehension. */
function hasChildCollections(agg: EnrichedAggregateIR): boolean {
  return (
    agg.contains.length > 0 ||
    agg.fields.some((f) => isRefCollectionType(f.type)) ||
    valueCollectionsFor(agg).length > 0
  );
}

/** How a list-returning method hydrates its `rows`: aggregates with child
 *  collections route through the bulk `_hydrate_many` (one `WHERE … IN` per
 *  child type instead of one SELECT per row); scalar-only aggregates keep the
 *  per-row comprehension (no N+1 to avoid).
 *
 *  `bulkHydrate` gates whether the batch path exists at all: it does for the
 *  relational repository, but NOT for the embedded/document repositories, which
 *  reuse the shared find emitters yet load the whole aggregate from a single
 *  jsonb column (no per-row child SELECT → no `_hydrate_many` emitted).  Those
 *  callers pass `false` so the find methods stay on the per-row comprehension. */
function hydrateListExpr(agg: EnrichedAggregateIR, bulkHydrate = true): string {
  return bulkHydrate && hasChildCollections(agg)
    ? "await self._hydrate_many(rows)"
    : "[await self._hydrate(row) for row in rows]";
}

/** TPH assert-narrow lines: a concrete kind's OWN columns are nullable on the
 *  shared table (only its rows populate them), so narrow them before hydration
 *  or the non-optional domain fields don't type-check. */
function tphAssertNarrow(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  ind: string,
): string[] {
  if (!discriminatorValue(agg, ctx.aggregates)) return [];
  const base = baseOf(agg, ctx.aggregates);
  const own = base ? ownFieldsOf(agg, base) : [];
  const out: string[] = [];
  for (const f of own) {
    if (f.optional || f.type.kind === "optional") continue;
    if (isRefCollectionType(f.type) || isValueCollectionField(f)) continue;
    for (const col of columnsForFields([f], ctx)) {
      out.push(`${ind}assert row.${pyColumnAttr(col)} is not None`);
    }
  }
  return out;
}

type ConstructSink = { kind: "return" } | { kind: "append"; into: string };

/** Build the `<Agg>._rehydrate(...)` construction from `row` + the in-scope
 *  `<collection>_rows` variables — the shared tail of `_hydrate` (one row) and
 *  `_hydrate_many` (bulk).  `ind` is the leading indent; `sink` is whether the
 *  built aggregate is returned or appended to a result list. */
function buildAggConstruction(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  ind: string,
  sink: ConstructSink,
): string[] {
  const kwargs: string[] = [`id=${pyIdType(agg.name)}(row.id)`];
  for (const f of agg.fields) {
    if (isValueCollectionField(f)) {
      const vc = valueCollectionsFor(agg).find((c) => c.fieldName === f.name);
      if (vc) kwargs.push(`${N.binding(f.name)}=${hydrateValueCollection(vc, "__r", ctx)}`);
      continue;
    }
    if (isRefCollectionType(f.type)) {
      const assoc = assocFor(agg, f.name);
      if (!assoc) continue;
      kwargs.push(
        `${N.binding(f.name)}=[${pyIdType(assoc.targetAgg)}(__r.${assoc.targetFk}) for __r in ${N.stem(f.name)}_rows]`,
      );
      continue;
    }
    kwargs.push(`${N.binding(f.name)}=${hydrateField("row", f, ctx)}`);
  }
  for (const c of agg.contains) {
    const v = N.stem(c.name);
    kwargs.push(
      c.collection
        ? `${N.binding(c.name)}=[${hydratePartCall(agg, c.partName, "__r")} for __r in ${v}_rows]`
        : `${N.binding(c.name)}=(${hydratePartCall(agg, c.partName, `${v}_rows[0]`)} if ${v}_rows else None)`,
    );
  }
  const provFields = provenancedFieldsOf(agg);
  // Fast path: a plain `return <Agg>._rehydrate(...)` when nothing needs the
  // instance bound after construction (byte-identical to the pre-refactor
  // single-row emission).
  if (sink.kind === "return" && provFields.length === 0) {
    return [
      `${ind}return ${aggRef(agg)}._rehydrate(`,
      ...kwargs.map((k) => `${ind}    ${k},`),
      `${ind})`,
    ];
  }
  const out: string[] = [`${ind}__agg = ${aggRef(agg)}._rehydrate(`];
  out.push(...kwargs.map((k) => `${ind}    ${k},`));
  out.push(`${ind})`);
  // Restore co-located provenance lineage from the row's jsonb column — the
  // full-state ctor doesn't take provenance, so set the backing fields after.
  for (const f of provFields) {
    const col = provColumn(f.name);
    out.push(
      `${ind}__agg._${col} = (`,
      `${ind}    ${R.ProvLineage}.from_wire(row.${col}) if row.${col} is not None else None`,
      `${ind})`,
    );
  }
  out.push(sink.kind === "return" ? `${ind}return __agg` : `${ind}${sink.into}.append(__agg)`);
  return out;
}

function hydrateMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  const root = schemaRow(rowClassName(agg.name));
  const out: string[] = [`    async def _hydrate(self, row: ${root}) -> ${aggRef(agg)}:`];
  out.push(...tphAssertNarrow(agg, ctx, "        "));
  // Load contained collections…
  for (const c of agg.contains) {
    const partRow = schemaRow(rowClassName(c.partName));
    const v = N.stem(c.name);
    out.push(
      `        ${v}_rows = (`,
      "            await self._session.execute(",
      `                ${R.select}(${partRow}).where(${partRow}.parent_id == row.id)`,
      "            )",
      "        ).scalars().all()",
    );
  }
  // …and reference-collection join rows (ordered by the target FK id).
  for (const f of agg.fields.filter((f) => isRefCollectionType(f.type))) {
    const assoc = assocFor(agg, f.name);
    if (!assoc) continue;
    const joinRow = schemaRow(joinRowClassName(assoc));
    const v = N.stem(f.name);
    out.push(
      `        ${v}_rows = (`,
      "            await self._session.execute(",
      `                ${R.select}(${joinRow})`,
      `                .where(${joinRow}.${assoc.ownerFk} == row.id)`,
      `                .order_by(${joinRow}.${assoc.targetFk})`,
      "            )",
      "        ).scalars().all()",
    );
  }
  // …and value-object-collection child rows (ordinal-ordered → VO list).
  for (const vc of valueCollectionsFor(agg)) {
    const vcRow = schemaRow(valueCollectionRowClassName(vc.childTable));
    const v = N.stem(vc.fieldName);
    out.push(
      `        ${v}_rows = (`,
      "            await self._session.execute(",
      `                ${R.select}(${vcRow})`,
      `                .where(${vcRow}.${vc.parentFk} == row.id)`,
      `                .order_by(${vcRow}.ordinal)`,
      "            )",
      "        ).scalars().all()",
    );
  }
  out.push(...buildAggConstruction(agg, ctx, "        ", { kind: "return" }));
  return out.join("\n");
}

/** Bulk sibling of `_hydrate`: load every child collection for the whole `rows`
 *  batch with one `WHERE <fk> IN (root_ids)` query per child type, group by
 *  parent id, then construct each aggregate from its row + grouped children.
 *  Turns the list-hydration cost from O(rows × child-types) SELECTs into
 *  O(child-types).  Only emitted for aggregates with child collections. */
function hydrateManyMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  const root = schemaRow(rowClassName(agg.name));
  const out: string[] = [
    `    async def _hydrate_many(self, rows: ${R.Sequence}[${root}]) -> list[${aggRef(agg)}]:`,
    "        if not rows:",
    "            return []",
    "        root_ids = [row.id for row in rows]",
  ];
  // Bulk-load + group each contained collection by its parent id.
  for (const c of agg.contains) {
    const partRow = schemaRow(rowClassName(c.partName));
    const v = N.stem(c.name);
    out.push(
      `        ${v}_all = (`,
      "            await self._session.execute(",
      `                ${R.select}(${partRow}).where(${partRow}.parent_id.in_(root_ids))`,
      "            )",
      "        ).scalars().all()",
      `        ${v}_by_parent: dict[object, list[${partRow}]] = {}`,
      `        for __${v} in ${v}_all:`,
      `            ${v}_by_parent.setdefault(__${v}.parent_id, []).append(__${v})`,
    );
  }
  // …reference-collection join rows (ordered by the target FK id).
  for (const f of agg.fields.filter((f) => isRefCollectionType(f.type))) {
    const assoc = assocFor(agg, f.name);
    if (!assoc) continue;
    const joinRow = schemaRow(joinRowClassName(assoc));
    const v = N.stem(f.name);
    out.push(
      `        ${v}_all = (`,
      "            await self._session.execute(",
      `                ${R.select}(${joinRow})`,
      `                .where(${joinRow}.${assoc.ownerFk}.in_(root_ids))`,
      `                .order_by(${joinRow}.${assoc.targetFk})`,
      "            )",
      "        ).scalars().all()",
      `        ${v}_by_parent: dict[object, list[${joinRow}]] = {}`,
      `        for __${v} in ${v}_all:`,
      `            ${v}_by_parent.setdefault(__${v}.${assoc.ownerFk}, []).append(__${v})`,
    );
  }
  // …value-object-collection child rows (ordinal-ordered → VO list).
  for (const vc of valueCollectionsFor(agg)) {
    const vcRow = schemaRow(valueCollectionRowClassName(vc.childTable));
    const v = N.stem(vc.fieldName);
    out.push(
      `        ${v}_all = (`,
      "            await self._session.execute(",
      `                ${R.select}(${vcRow})`,
      `                .where(${vcRow}.${vc.parentFk}.in_(root_ids))`,
      `                .order_by(${vcRow}.ordinal)`,
      "            )",
      "        ).scalars().all()",
      `        ${v}_by_parent: dict[object, list[${vcRow}]] = {}`,
      `        for __${v} in ${v}_all:`,
      `            ${v}_by_parent.setdefault(__${v}.${vc.parentFk}, []).append(__${v})`,
    );
  }
  out.push(`        result: list[${aggRef(agg)}] = []`, "        for row in rows:");
  out.push(...tphAssertNarrow(agg, ctx, "            "));
  // Bind the same `<collection>_rows` locals `buildAggConstruction` expects,
  // this time sliced from the grouped maps instead of a fresh per-row SELECT.
  for (const c of agg.contains) {
    const v = N.stem(c.name);
    out.push(`            ${v}_rows = ${v}_by_parent.get(row.id, [])`);
  }
  for (const f of agg.fields.filter((f) => isRefCollectionType(f.type))) {
    if (!assocFor(agg, f.name)) continue;
    const v = N.stem(f.name);
    out.push(`            ${v}_rows = ${v}_by_parent.get(row.id, [])`);
  }
  for (const vc of valueCollectionsFor(agg)) {
    const v = N.stem(vc.fieldName);
    out.push(`            ${v}_rows = ${v}_by_parent.get(row.id, [])`);
  }
  out.push(...buildAggConstruction(agg, ctx, "            ", { kind: "append", into: "result" }));
  out.push("        return result");
  return out.join("\n");
}

/** True when `_hydrate_<part>` must be `async` — a part with its own nested
 *  containments loads their child rows (an `await`ed SELECT), so its hydrate
 *  becomes a coroutine.  A leaf part (no `contains`) stays a plain sync `def`,
 *  so single-level output is byte-identical. */
function partHydrateIsAsync(agg: EnrichedAggregateIR, partName: string): boolean {
  const part = agg.parts.find((p) => p.name === partName);
  return !!part && (part.contains.length > 0 || valueCollectionsFor(part).length > 0);
}

/** The `_hydrate_<part>(<arg>)` call, `await`ed iff that part's hydrate is a
 *  coroutine (it loads nested children).  The enclosing hydrate is always
 *  `async`, so awaiting is safe. */
function hydratePartCall(agg: EnrichedAggregateIR, partName: string, argExpr: string): string {
  const prefix = partHydrateIsAsync(agg, partName) ? "await " : "";
  return `${prefix}self._hydrate_${N.stem(partName)}(${argExpr})`;
}

function partHydrateMethod(
  p: EnrichedEntityPartIR,
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string {
  const partRow = schemaRow(rowClassName(p.name));
  // A nested part FKs to (and brands its `parent_id` from) its DIRECT parent —
  // a sibling part for a part-in-part, else the aggregate root.
  const parentName = directParentName(agg, p.name, agg.name);
  const isAsync = partHydrateIsAsync(agg, p.name);
  const out: string[] = [
    `    ${isAsync ? "async def" : "def"} _hydrate_${N.stem(p.name)}(self, row: ${partRow}) -> ${partRef(agg, p.name)}:`,
  ];
  // Load each nested containment's child rows, keyed by THIS part's own id.
  for (const c of p.contains) {
    const nestedRow = schemaRow(rowClassName(c.partName));
    const v = N.stem(c.name);
    out.push(
      `        ${v}_rows = (`,
      "            await self._session.execute(",
      `                ${R.select}(${nestedRow}).where(${nestedRow}.parent_id == row.id)`,
      "            )",
      "        ).scalars().all()",
    );
  }
  // …and each of its own value-object collections (ordinal-ordered → VO list).
  const partValues = valueCollectionsFor(p);
  for (const vc of partValues) {
    const vcRow = schemaRow(valueCollectionRowClassName(vc.childTable));
    out.push(
      `        ${N.stem(vc.fieldName)}_rows = (`,
      "            await self._session.execute(",
      `                ${R.select}(${vcRow})`,
      `                .where(${vcRow}.${vc.parentFk} == row.id)`,
      `                .order_by(${vcRow}.ordinal)`,
      "            )",
      "        ).scalars().all()",
    );
  }
  const kwargs = [
    `id=${pyIdType(p.name)}(row.id)`,
    `parent_id=${pyIdType(parentName)}(row.parent_id)`,
    ...p.fields
      .filter((f) => !isRefCollectionType(f.type))
      .flatMap((f) => {
        if (!isValueCollectionField(f)) {
          return [`${N.binding(f.name)}=${hydrateField("row", f, ctx)}`];
        }
        const vc = partValues.find((c) => c.fieldName === f.name);
        return vc ? [`${N.binding(f.name)}=${hydrateValueCollection(vc, "__r", ctx)}`] : [];
      }),
    ...p.contains.map((c) => {
      const v = N.stem(c.name);
      return c.collection
        ? `${N.binding(c.name)}=[${hydratePartCall(agg, c.partName, "__r")} for __r in ${v}_rows]`
        : `${N.binding(c.name)}=(${hydratePartCall(agg, c.partName, `${v}_rows[0]`)} if ${v}_rows else None)`;
    }),
  ];
  out.push(
    `        return ${partRef(agg, p.name)}._rehydrate(`,
    ...kwargs.map((k) => `            ${k},`),
    "        )",
  );
  return out.join("\n");
}

// --- persistence (domain → row) ---------------------------------------------

function persistScalar(expr: string, t: TypeIR, optional: boolean): string {
  const inner = t.kind === "optional" ? t.inner : t;
  const opt = optional || t.kind === "optional";
  const wrap = (conv: string): string =>
    opt ? `(${conv} if ${expr} is not None else None)` : conv;
  // asyncpg binds NUMERIC parameters as Decimal — coerce the float-typed
  // `decimal` domain values through a str round-trip (no float artifacts).
  if (inner.kind === "primitive" && inner.name === "decimal") {
    return wrap(`${PY.Decimal}(str(${expr}))`);
  }
  if (inner.kind === "array") {
    if (inner.element.kind === "primitive" && inner.element.name === "decimal") {
      return wrap(`[${PY.Decimal}(str(__v)) for __v in ${expr}]`);
    }
    return wrap(`list(${expr})`);
  }
  return expr;
}

/** `(sql column attr, value expr)` pairs for one value-object field, written
 *  to the flattened leaf columns.  Recurses through a nested value object so
 *  the columns written are exactly the ones `py-columns.columnsFor` created —
 *  a one-level flattening would bind `home_geo` (the VO itself) to a column
 *  that exists in neither the SQLAlchemy model nor the DDL.
 *
 *  `guards` are the enclosing optional VO accesses, innermost last.  Each leaf
 *  is written under `a is not None and a.b is not None`, which short-circuits
 *  left to right — so the deeper access is never dereferenced through a `None`
 *  ancestor. */
function persistVoLeaves(
  access: string,
  voName: string,
  prefix: string,
  guards: readonly string[],
  ctx: EnrichedBoundedContextIR,
): Array<[string, string]> | undefined {
  const vo = findValueObjectInScope(ctx, voName);
  if (!vo) return undefined;
  return vo.fields.flatMap((vf): Array<[string, string]> => {
    const inner = vf.type.kind === "optional" ? vf.type.inner : vf.type;
    const sub = `${access}.${N.prop(vf.name)}`;
    const path = `${prefix}_${vf.name}`;
    if (inner.kind === "valueobject") {
      const nestedGuards = vf.optional || vf.type.kind === "optional" ? [...guards, sub] : guards;
      const nested = persistVoLeaves(sub, inner.name, path, nestedGuards, ctx);
      if (nested !== undefined) return nested;
    }
    const value = persistScalar(sub, vf.type, false);
    const guarded =
      guards.length === 0
        ? value
        : `(${value} if ${guards.map((g) => `${g} is not None`).join(" and ")} else None)`;
    return [[snake(path), guarded]];
  });
}

/** `(sql column attr, value expr)` pairs for one declared field. */
export function persistField(
  ownerExpr: string,
  f: FieldIR,
  ctx: EnrichedBoundedContextIR,
): Array<[string, string]> {
  return persistFieldValue(`${ownerExpr}.${N.prop(f.name)}`, f, ctx);
}

/** {@link persistField} over an arbitrary value expression `access` (the
 *  field's current value) rather than `<owner>.<field>` — the workflow-state
 *  row's value-object property setter writes its leaves from `value`. */
export function persistFieldValue(
  access: string,
  f: FieldIR,
  ctx: EnrichedBoundedContextIR,
): Array<[string, string]> {
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  const opt = f.optional || f.type.kind === "optional";
  if (t.kind === "valueobject") {
    const pairs = persistVoLeaves(access, t.name, f.name, opt ? [access] : [], ctx);
    if (pairs !== undefined) return pairs;
  }
  return [[snake(f.name), persistScalar(access, f.type, f.optional)]];
}

function assocFor(agg: EnrichedAggregateIR, fieldName: string): AssociationIR | undefined {
  return (agg.associations ?? []).find((a) => a.fieldName === fieldName);
}

function saveMethod(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  aggVar: string,
): string {
  const root = schemaRow(rowClassName(tableOwnerName(agg, ctx.aggregates)));
  const kind = discriminatorValue(agg, ctx.aggregates);
  const provFields = provenancedFieldsOf(agg);
  const versioned = rowVersionGuarded(agg);
  // A save-time precondition's token field is the client's `If-Match` echo,
  // compared inside the guarded write instead of against the row version.
  const takesToken = takesExpectedVersion(agg);
  const guarded = guardedWrites(agg, ctx).update;
  // A `versioned` aggregate opts into optimistic concurrency: the caller's
  // expected version (the `If-Match` header, threaded by the operation route)
  // rides in as `expected_version`; absent, the loaded version is used
  // (write-time CAS).  The guarded upsert only writes when the row's version
  // still matches, so a competing write is detected as a 0-row update.
  const out: string[] = [
    versioned || takesToken
      ? `    async def save(self, ${aggVar}: ${aggRef(agg)}, expected_version: int | None = None) -> None:`
      : `    async def save(self, ${aggVar}: ${aggRef(agg)}) -> None:`,
  ];
  // Reference admission runs first, so a refused reference raises before
  // anything is written.
  out.push(...pyRefAdmissionLines(agg, ctx, aggVar));
  // The save-time precondition guard locks and checks the stored row before
  // the upsert writes it.
  if (guarded) {
    out.push(
      `        await self._guard_update(${aggVar}${takesToken ? ", expected_version" : ""})`,
    );
  }
  const rootPairs: Array<[string, string]> = [["id", `${aggVar}.id`]];
  if (kind) rootPairs.push(["kind", JSON.stringify(kind)]);
  for (const f of agg.fields) {
    if (isRefCollectionType(f.type) || isValueCollectionField(f)) continue;
    rootPairs.push(...persistField(aggVar, f, ctx));
  }
  // Co-located provenance lineage (provenance.md): the current `<field>_provenance`
  // jsonb column, serialised from the `ProvLineage` dataclass.
  for (const f of provFields) {
    rootPairs.push([
      provColumn(f.name),
      `(${aggVar}.${provColumn(f.name)}.to_wire() if ${aggVar}.${provColumn(f.name)} is not None else None)`,
    ]);
  }
  out.push("        root = {");
  out.push(...rootPairs.map(([k, v]) => `            "${k}": ${v},`));
  out.push("        }");
  // TPH: the conflict branch of the upsert must only ever rewrite a row of
  // THIS concrete.  Every read on the shared table is `kind`-scoped; the write
  // was not, so `car_repo.save(x)` on a truck's id conflicted on the id, took
  // the DO UPDATE branch and flipped that row's `kind` to "Car" (review-B D1,
  // the python twin of the hono defect).  The `index_elements` target stays the
  // bare primary key — the conflict IS the id, across the whole shared table —
  // and the guard rides the DO UPDATE's `where`, so a foreign-subtype id
  // matches nothing and raises the same ConcurrencyError a lost race raises.
  // `null` for a non-TPH aggregate ⇒ byte-identical emission.
  const kindGuard = kind ? `${root}.kind == ${JSON.stringify(kind)}` : null;
  if (versioned) {
    // Guarded upsert (optimistic concurrency): on an INSERT-conflict, only
    // overwrite when the stored `version` still equals the caller's expected
    // value, bumping it by one; a stale write matches the `where` against no
    // row, so `RETURNING version` comes back empty → ConcurrencyError → 409.  A
    // fresh INSERT never conflicts, so create/seed writes are unaffected.
    const setEntries = rootPairs
      .map(([k]) => k)
      .filter((k) => k !== "id" && k !== ROW_VERSION_COLUMN)
      .map((k) => `"${k}": root[${JSON.stringify(k)}]`);
    setEntries.push(`"${ROW_VERSION_COLUMN}": ${root}.${ROW_VERSION_COLUMN} + 1`);
    out.push(
      `        _expected = ${aggVar}.${ROW_VERSION_COLUMN} if expected_version is None else expected_version`,
    );
    out.push("        _guarded = await self._session.execute(");
    out.push(`            ${R.insert}(${root})`);
    out.push("            .values(**root)");
    out.push("            .on_conflict_do_update(");
    out.push('                index_elements=["id"],');
    out.push(`                set_={${setEntries.join(", ")}},`);
    out.push(
      kindGuard
        ? `                where=${R.and_}(${root}.${ROW_VERSION_COLUMN} == _expected, ${kindGuard}),`
        : `                where=${root}.${ROW_VERSION_COLUMN} == _expected,`,
    );
    out.push("            )");
    out.push(
      ...pyGuardedSaveTail(
        root,
        aggVar,
        pyConflictRaise(R.ConcurrencyError, agg.name, `${aggVar}.id`),
      ),
    );
  } else {
    out.push("        await self._session.execute(");
    out.push(
      // The unversioned arm carries no `kind` guard: it is reached only by an
      // aggregate whose save-time preconditions replace the row-version guard,
      // and that guard (`_guard_update`) refuses a foreign TPH subtype's id
      // before this upsert can flip its `kind`.
      `            ${R.insert}(${root}).values(**root).on_conflict_do_update(index_elements=["id"], set_=root)`,
    );
    out.push("        )");
  }

  // Diff-sync each contained collection (recursing into nested part-in-part
  // containments, each keyed by its DIRECT parent's id).
  // Every level's locals share one function scope and are named by DEPTH
  // (`child` at the root, `__c<depth>` below), so two containment edges at
  // the same depth rebind one name across part types — a `child` rebound from
  // `Line` to `Photo` is a mypy --strict `Incompatible types in assignment`
  // (eval-closure item 15a).  Such a tree names each level by its containment
  // PATH instead; a single chain keeps the historical names byte-identical.
  const pathNames = containmentDepthCollides(agg);
  for (const c of agg.contains) {
    out.push(
      ...syncContainment(agg, c, ctx, aggVar, `${aggVar}.id`, "        ", 0, pathNames ? "" : null),
    );
  }
  // Diff-sync each reference-collection join table.
  for (const f of agg.fields.filter((f) => isRefCollectionType(f.type))) {
    const assoc = assocFor(agg, f.name);
    if (assoc) out.push(...syncJoinTable(assoc, f, aggVar));
  }
  // Replace each value-object collection wholesale: the elements are
  // identity-less, so there is nothing to diff on.  Delete every child row
  // for this owner, then re-insert the current list with its ordinals.
  for (const vc of valueCollectionsFor(agg)) {
    out.push(...syncValueCollection(vc, ctx, aggVar));
  }
  if (ctx.events.length > 0) {
    out.push("        for event in aggregate.pull_events():");
    out.push(
      `            ${PY.log}("info", "event_dispatched", event_type=type(event).__name__, aggregate=${JSON.stringify(agg.name)}, id=str(${aggVar}.id))`,
    );
    if (eventsCarryRowTenant(agg)) {
      out.push(`            with ${PY.row_tenant_frame}(${aggVar}.tenant_id):`);
      out.push("                await self._events.dispatch(event)");
    } else {
      out.push("            await self._events.dispatch(event)");
    }
  }
  // Provenance flush (provenance.md): drain the per-request trace buffer and
  // insert one `provenance_records` row per write, stamped with the ambient
  // request-context ids.  Done BEFORE the save `flush()` (no nested
  // transaction) so the history commits atomically with the aggregate in the
  // request-scoped session — the Python mirror of the .NET `DrainProv()`
  // pre-SaveChanges insert / the elixir-vanilla `flush(Repo)`.
  if (provFields.length > 0) {
    out.push(`        __traces = ${R.drain}()`);
    out.push("        if __traces:");
    out.push("            await self._session.execute(");
    out.push(`                ${R.insert}(${R.ProvenanceRecord}),`);
    out.push("                [");
    out.push("                    {");
    out.push(`                        "trace_id": str(${R.uuid4}()),`);
    out.push('                        "snapshot_id": __lin.snapshot_id,');
    out.push('                        "target_type": __lin.target.type,');
    out.push('                        "field": __lin.target.field,');
    out.push(
      '                        "inputs": [{"path": __i.path, "value": __i.value} for __i in __lin.inputs],',
    );
    out.push('                        "computed_value": __lin.computed_value,');
    out.push(`                        "at": ${PY.datetime}.now(${PY.UTC}),`);
    out.push(`                        "correlation_id": ${R.correlation_id}(),`);
    out.push(`                        "scope_id": ${R.scope_id}(),`);
    out.push(`                        "actor_id": ${R.actor_id}(),`);
    out.push(`                        "parent_id": ${R.parent_id}(),`);
    out.push("                    }");
    out.push("                    for __lin in __traces");
    out.push("                ],");
    out.push("            )");
    out.push(
      `            ${PY.log}("debug", "provenance_recorded", aggregate=${JSON.stringify(agg.name)}, count=len(__traces))`,
    );
  }
  // One transaction per request: the session dependency commits.
  out.push("        await self._session.flush()");
  // repository_save (debug) — after the flush; (aggregate, id) prefix mirrors
  // the Hono/.NET emission (children omitted — not cheaply available here).
  out.push(
    `        ${PY.log}("debug", "repository_save", aggregate=${JSON.stringify(agg.name)}, id=str(${aggVar}.id))`,
  );
  return out.join("\n");
}

/** Diff-sync one containment level and RECURSE into each part's own nested
 *  containments.  `ownerExpr` is the domain object holding this collection
 *  (`aggregate` at the root, the loop var `__c<depth>` for a nested level) and
 *  `ownerIdExpr` its id — child rows are reconciled against the DB rows whose
 *  direct-parent FK equals it.  `indent`/`depth` place + uniquify the emitted
 *  block so a two-level nest (`Order → Shipment[] → Label[]`) reads/writes each
 *  child under its DIRECT parent, not the aggregate root.  Root-level output is
 *  byte-identical (the FK column resolves to the root, `depth` 0, indent 8). */
function syncContainment(
  agg: EnrichedAggregateIR,
  c: ContainmentIR,
  ctx: EnrichedBoundedContextIR,
  ownerExpr: string,
  ownerIdExpr: string,
  indent: string,
  depth: number,
  /** The enclosing containment path (`""` at the root) when the aggregate has
   *  more than one containment edge — every local this level binds is then
   *  prefixed by it, so two sibling collections (or two same-named ones under
   *  different parents) never rebind one name to a different part type.
   *  `null` keeps the historical names (a single edge: byte-identical). */
  pathPrefix: string | null = null,
): string[] {
  const partRow = schemaRow(rowClassName(c.partName));
  const part = agg.parts.find((p) => p.name === c.partName);
  const path =
    pathPrefix === null ? null : pathPrefix ? `${pathPrefix}_${N.stem(c.name)}` : N.stem(c.name);
  const v = path ?? N.stem(c.name);
  // Depth 0 keeps the historical `child` / `child_row` / `__<v>_items` names so
  // single-level containment output is byte-identical; nested levels uniquify.
  const loopVar = path !== null ? `__${path}` : depth === 0 ? "child" : `__c${depth}`;
  const rowVar = path !== null ? `__${path}_row` : depth === 0 ? "child_row" : `__c${depth}_row`;
  const itemsVar =
    path !== null ? `__${path}_items` : depth === 0 ? `__${v}_items` : `__${v}_items${depth}`;
  // FK column = the child's DIRECT parent (`shipment_id` for a nested Label,
  // `order_id` for a root-level Shipment) — matching the shared migration DDL.
  const fkCol = `${snake(directParentName(agg, c.partName, tableOwnerName(agg, ctx.aggregates)))}_id`;
  // A root-level part carries its correct parent id; a NESTED part is stamped
  // from TREE POSITION (the enclosing parent id in scope) — its construction-time
  // parent_id isn't reliable (a `new Label` inside `new Shipment` has no shipment
  // id yet).  Depth 0 keeps `${loopVar}.parent_id` (byte-identical).
  const childPairs: Array<[string, string]> = [
    ["id", `${loopVar}.id`],
    [fkCol, depth > 0 ? ownerIdExpr : `${loopVar}.parent_id`],
  ];
  for (const f of part?.fields ?? []) {
    if (isRefCollectionType(f.type) || isValueCollectionField(f)) continue;
    childPairs.push(...persistField(loopVar, f, ctx));
  }
  const field = N.prop(c.name);
  const items = c.collection ? `${ownerExpr}.${field}` : itemsVar;
  const out: string[] = [];
  if (!c.collection) {
    out.push(
      `${indent}${itemsVar} = [${ownerExpr}.${field}] if ${ownerExpr}.${field} is not None else []`,
    );
  }
  out.push(
    `${indent}${v}_existing = (`,
    `${indent}    await self._session.execute(`,
    `${indent}        ${R.select}(${partRow}.id).where(${partRow}.parent_id == ${ownerIdExpr})`,
    `${indent}    )`,
    `${indent}).scalars().all()`,
    `${indent}${v}_current = {${loopVar}.id for ${loopVar} in ${items}}`,
    `${indent}${v}_stale = [__id for __id in ${v}_existing if __id not in ${v}_current]`,
    `${indent}if ${v}_stale:`,
    `${indent}    await self._session.execute(`,
    // A stale parent's own nested children cascade (the FK is ON DELETE CASCADE).
    `${indent}        ${R.delete}(${partRow}).where(${partRow}.id.in_(${v}_stale))`,
    `${indent}    )`,
    `${indent}for ${loopVar} in ${items}:`,
    `${indent}    ${rowVar} = {`,
    ...childPairs.map(([k, val]) => `${indent}        "${k}": ${val},`),
    `${indent}    }`,
    `${indent}    await self._session.execute(`,
    `${indent}        ${R.insert}(${partRow}).values(**${rowVar}).on_conflict_do_update(index_elements=["id"], set_=${rowVar})`,
    `${indent}    )`,
  );
  // Each part's OWN value-object collections, replaced under this child's id.
  for (const vc of part ? valueCollectionsFor(part) : []) {
    out.push(...syncValueCollection(vc, ctx, loopVar, `${indent}    `, true));
  }
  // Recurse: each part's OWN nested containments, keyed by this child's id.
  for (const nested of part?.contains ?? []) {
    out.push(
      ...syncContainment(
        agg,
        nested,
        ctx,
        loopVar,
        `${loopVar}.id`,
        `${indent}    `,
        depth + 1,
        path,
      ),
    );
  }
  return out;
}

/** True when two containment edges sit at the same depth of the aggregate's
 *  containment tree — the case the depth-named save locals collide on. */
function containmentDepthCollides(agg: EnrichedAggregateIR): boolean {
  let level: readonly ContainmentIR[] = agg.contains;
  const seen = new Set<string>();
  while (level.length > 0) {
    if (level.length > 1) return true;
    const next: ContainmentIR[] = [];
    for (const c of level) {
      if (seen.has(c.partName)) continue;
      seen.add(c.partName);
      next.push(...(agg.parts.find((p) => p.name === c.partName)?.contains ?? []));
    }
    level = next;
  }
  return false;
}

function syncJoinTable(assoc: AssociationIR, f: FieldIR, aggVar: string): string[] {
  const joinRow = schemaRow(joinRowClassName(assoc));
  const v = N.stem(f.name);
  return [
    `        ${v}_current = [str(__t) for __t in ${aggVar}.${N.prop(f.name)}]`,
    `        ${v}_existing = (`,
    "            await self._session.execute(",
    `                ${R.select}(${joinRow}.${assoc.targetFk}).where(${joinRow}.${assoc.ownerFk} == ${aggVar}.id)`,
    "            )",
    "        ).scalars().all()",
    `        ${v}_stale = [__t for __t in ${v}_existing if __t not in ${v}_current]`,
    `        if ${v}_stale:`,
    "            await self._session.execute(",
    `                ${R.delete}(${joinRow}).where(`,
    `                    ${joinRow}.${assoc.ownerFk} == ${aggVar}.id, ${joinRow}.${assoc.targetFk}.in_(${v}_stale)`,
    "                )",
    "            )",
    `        for __t in ${v}_current:`,
    `            pair = {"${assoc.ownerFk}": ${aggVar}.id, "${assoc.targetFk}": __t}`,
    "            await self._session.execute(",
    `                ${R.insert}(${joinRow}).values(**pair).on_conflict_do_nothing(`,
    `                    index_elements=["${assoc.ownerFk}", "${assoc.targetFk}"]`,
    "                )",
    "            )",
  ];
}

/** Persist a value-object collection (`<VO>[]`) to its id-less child table.
 *  The elements are identity-less, so the list is replaced wholesale: delete
 *  every child row for the owner, then insert the current list ordered by
 *  ordinal.  Each row is the owner FK + ordinal + the value object's flattened
 *  columns (bare VO field names), persisted with the same `persistScalar`
 *  conversions a single VO field uses.  An optional field (`<VO>[]?`) that is
 *  None reduces to the empty list (parity with node's `?? []`). */
function syncValueCollection(
  vc: ValueCollectionIR,
  ctx: EnrichedBoundedContextIR,
  aggVar: string,
  /** Leading indent; a part's list syncs inside its containment loop. */
  ind = "        ",
  /** A part's list names its loop variables for its child table, so a part's
   *  `tags` never rebinds the root's `tags` loop variable to another type. */
  isPart = false,
): string[] {
  const vcRow = schemaRow(valueCollectionRowClassName(vc.childTable));
  const vo = findValueObjectInScope(ctx, vc.voName);
  // Loop variables are named per collection: one save method holds several
  // loops, and `mypy --strict` rejects a name rebound to a different element type.
  const field = isPart ? vc.childTable : N.stem(vc.fieldName);
  const idx = `__i_${field}`;
  const elem = `__e_${field}`;
  // Flattened VO column kwargs: `amount=Decimal(str(__e_<field>.amount)), …`.
  const voKwargs = (vo?.fields ?? []).map(
    (vf) => `${N.prop(vf.name)}=${persistScalar(`${elem}.${N.prop(vf.name)}`, vf.type, false)}`,
  );
  return [
    `${ind}await self._session.execute(`,
    `${ind}    ${R.delete}(${vcRow}).where(${vcRow}.${vc.parentFk} == ${aggVar}.id)`,
    `${ind})`,
    `${ind}for ${idx}, ${elem} in enumerate(${aggVar}.${N.prop(vc.fieldName)} or []):`,
    `${ind}    await self._session.execute(`,
    `${ind}        ${R.insert}(${vcRow}).values(`,
    `${ind}            ${vc.parentFk}=${aggVar}.id,`,
    `${ind}            ordinal=${idx},`,
    ...voKwargs.map((p) => `${ind}            ${p},`),
    `${ind}        )`,
    `${ind}    )`,
  ];
}

/** The per-operation audit insert — staged in the request's own session so
 *  the audit row commits in the SAME transaction as the aggregate save
 *  (atomic).  before/after are the wire-DTO snapshots the route captures
 *  either side of the mutation; the actor + correlation / scope / parent ids
 *  are the ambient RequestContext slices.  Parity with the .NET IAuditWriter
 *  staging + the Java service insert. */
/** `record_audit(...)` — the audit-trail insert.  Shape-INDEPENDENT: it writes an
 *  `AuditRecordRow` and touches nothing about how the aggregate itself is
 *  stored, so the document / embedded builders emit the identical method
 *  (pairwise F7).  Exported for exactly that reuse. */
export function recordAuditMethod(): string {
  return lines(
    "    async def record_audit(",
    "        self,",
    "        *,",
    "        operation_id: str,",
    "        action: str,",
    "        target_type: str,",
    "        target_id: str,",
    // `before` / `after` are the wire-DTO snapshots either side of the mutation.
    // A lifecycle action passes `JSON.NULL` on the asymmetric side (create → no
    // before, destroy → no after): it stores the JSON `null` literal, satisfying
    // the NOT NULL jsonb column (parity with the Hono route's `before: null`).
    "        before: object,",
    "        after: object,",
    '        status: str = "ok",',
    "    ) -> None:",
    // The actor is the ambient principal's declared shape, read here rather
    // than threaded through every call site (RS-45).
    `        actor = ${R.audit_actor}()`,
    "        self._session.add(",
    `            ${R.AuditRecordRow}(`,
    `                audit_id=${R.uuid4}().hex,`,
    "                operation_id=operation_id,",
    "                action=action,",
    "                target_type=target_type,",
    "                target_id=target_id,",
    "                actor=actor,",
    "                before=before,",
    "                after=after,",
    `                at=${PY.datetime}.now(${PY.UTC}),`,
    "                status=status,",
    `                correlation_id=${R.correlation_id}(),`,
    `                scope_id=${R.scope_id}(),`,
    `                parent_id=${R.parent_id}(),`,
    "            )",
    "        )",
    "        await self._session.flush()",
    `        ${PY.log}("debug", "audit_recorded", action=action, target=target_type, actor=actor)`,
  );
}

function guardCtx(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): PyGuardCtx {
  return {
    agg,
    ctx,
    row: schemaRow(rowClassName(tableOwnerName(agg, ctx.aggregates))),
    aggClass: aggRef(agg),
    idType: pyIdType(agg.name),
    kind: discriminatorValue(agg, ctx.aggregates),
    persisted(f, access) {
      const pairs = persistFieldValue(access, f, ctx);
      return pairs.length === 1 ? pairs[0]![1] : access;
    },
  };
}

/** The `_guard_update` / `_guard_delete` methods of a repository whose
 *  aggregate declares save-time preconditions (none otherwise). */
export function guardMethods(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string[] {
  const g = guardCtx(agg, ctx);
  return [guardMethodLines(g, "update"), canonicalDestroy(agg) ? guardMethodLines(g, "delete") : []]
    .filter((m) => m.length > 0)
    .map((m) => m.join("\n").trimEnd());
}

/** Which writes of the aggregate's repository carry a save-time guard. */
export function guardedWrites(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): { update: boolean; delete: boolean } {
  const g = guardCtx(agg, ctx);
  return {
    update: guardMethodLines(g, "update").length > 0,
    delete: canonicalDestroy(agg) !== undefined && guardMethodLines(g, "delete").length > 0,
  };
}

/** The signature suffix and guard call of a guarded `delete`. */
export function deleteGuard(agg: EnrichedAggregateIR): { params: string; call: string[] } {
  const d = deleteGuardParams(agg);
  const params = [
    ...(d.loaded ? [`loaded: ${aggRef(agg)} | None = None`] : []),
    ...(d.expected ? ["expected_version: int | None = None"] : []),
  ];
  const args = [...(d.loaded ? ["loaded"] : []), ...(d.expected ? ["expected_version"] : [])];
  return {
    params: params.length > 0 ? `, ${params.join(", ")}` : "",
    call: [`        await self._guard_delete(id${args.length > 0 ? `, ${args.join(", ")}` : ""})`],
  };
}

function deleteMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  const guard = guardedWrites(agg, ctx).delete ? deleteGuard(agg) : null;
  const out: string[] = [
    `    async def delete(self, id: ${pyIdType(agg.name)}${guard?.params ?? ""}) -> None:`,
    ...(guard?.call ?? []),
  ];
  for (const c of agg.contains) {
    const partRow = schemaRow(rowClassName(c.partName));
    out.push(
      `        await self._session.execute(${R.delete}(${partRow}).where(${partRow}.parent_id == id))`,
    );
  }
  for (const assoc of agg.associations ?? []) {
    const joinRow = schemaRow(joinRowClassName(assoc));
    out.push(
      `        await self._session.execute(${R.delete}(${joinRow}).where(${joinRow}.${assoc.ownerFk} == id))`,
    );
  }
  // A TPH concrete deletes through its mapped subclass: the ORM DELETE carries
  // `kind IN ('<Concrete>')`, so `car_repo.delete(id)` never removes a Truck
  // row that shares the table.
  const root = schemaRow(rowClassName(agg.name));
  out.push(`        await self._session.execute(${R.delete}(${root}).where(${root}.id == id))`);
  out.push("        await self._session.flush()");
  return out.join("\n");
}

// --- wire projection ----------------------------------------------------------

/** Render one DOMAIN value to its wire form.  Exported because the query-time
 *  projection route emitter must serialise a `select`ed domain value EXACTLY as
 *  the aggregate's own `to_wire` does — money through `money_str` at the fixed
 *  RS-12 scale, datetimes through `iso` — or the response model (which declares
 *  `str`) rejects the raw `Decimal`/`datetime` at runtime with a 500. */
export function wireValue(
  expr: string,
  t: TypeIR,
  ctx: EnrichedBoundedContextIR,
  optional: boolean,
): string {
  if (t.kind === "optional") {
    return `(None if ${expr} is None else ${wireValue(expr, t.inner, ctx, false)})`;
  }
  if (t.kind === "primitive" && t.name === "datetime") {
    return optional ? `(None if ${expr} is None else ${R.iso}(${expr}))` : `${R.iso}(${expr})`;
  }
  if (t.kind === "primitive" && t.name === "date") {
    return optional
      ? `(None if ${expr} is None else ${pyCalendarDateWire(expr)})`
      : pyCalendarDateWire(expr);
  }
  if (t.kind === "primitive" && t.name === "money") {
    // Money crosses the wire as its canonical decimal STRING via the shared
    // `money_str` helper — the single python money→wire formatter (scalar op
    // returns, workflows, and event-sourced payloads use it too), which pins
    // the FIXED NUMERIC(19,4) wire scale (RS-12).  A bare Decimal would
    // JSON-encode as a number and diverge both the payload and the OpenAPI
    // type; a plain `str(...)` would leak a derived money's own scale
    // (`money("0.00")` → `"0.00"`).
    const wire = numericEncode(PY_NUMERIC, "money", "dto-map", expr);
    return optional ? `(None if ${expr} is None else ${wire})` : wire;
  }
  if (t.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, t.name);
    if (!vo) return expr;
    const fields = vo.fields
      .map((vf) => `"${vf.name}": ${wireValue(`${expr}.${N.prop(vf.name)}`, vf.type, ctx, false)}`)
      .join(", ");
    const obj = `{${fields}}`;
    return optional ? `(None if ${expr} is None else ${obj})` : obj;
  }
  if (t.kind === "array") {
    const inner = wireValue("__e", t.element, ctx, false);
    const comp = inner === "__e" ? `list(${expr})` : `[${inner} for __e in ${expr}]`;
    return optional ? `(None if ${expr} is None else ${comp})` : comp;
  }
  if (t.kind === "entity") {
    // A DERIVED entity-typed member (`derived byPriceDesc: LineItem[]`) holds
    // domain instances exactly like a containment, so each crosses the wire
    // through the part's own projection — inlined, because this renderer also
    // serves the query-projection routes where the repository's `_wire_<part>`
    // helper is not in scope.  Returning the instance handed a dataclass to the
    // response model, which 500'd on its Decimal price (wave C3 D1).
    const part = ctx.aggregates.flatMap((a) => a.parts).find((p) => p.name === t.name);
    if (!part) return expr;
    const obj = `{${wireProjection(part, expr, ctx).join(", ")}}`;
    return optional ? `(None if ${expr} is None else ${obj})` : obj;
  }
  if (t.kind === "genericInstance" && t.ctor === "provenanced") {
    // (M-T6.12) Fold the domain's split pair into the one wire carrier.  `expr`
    // is the VALUE attribute (`root.total`); its lineage sibling is the
    // co-located `<field>_provenance` attribute the model declared.
    const lineageAttr = `${expr}${PY_PROV_SUFFIX}`;
    const members = provenancedEntries(
      wireValue(expr, t.arg, ctx, optional),
      `(${lineageAttr}.to_wire() if ${lineageAttr} is not None else None)`,
    )
      .map(([k, v]) => `"${k}": ${v}`)
      .join(", ");
    return `{${members}}`;
  }
  if (optional && t.kind === "primitive") {
    return expr;
  }
  return expr;
}

function wireProjection(
  ent: EnrichedAggregateIR | EnrichedEntityPartIR,
  varExpr: string,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const fields = responseWireFor(ctx.payloads, ent);
  const pairs: string[] = [];
  for (const wf of fields) {
    if (wf.source === "id") {
      pairs.push(`"id": ${varExpr}.id`);
      continue;
    }
    if (wf.source === "containment") {
      const partName =
        wf.type.kind === "array" && wf.type.element.kind === "entity"
          ? wf.type.element.name
          : wf.type.kind === "entity"
            ? wf.type.name
            : "";
      if (!partName) continue;
      const helper = `self._wire_${N.stem(partName)}`;
      const access = `${varExpr}.${N.prop(wf.name)}`;
      pairs.push(
        wf.type.kind === "array"
          ? `"${wf.name}": [${helper}(__e) for __e in ${access}]`
          : `"${wf.name}": (None if ${access} is None else ${helper}(${access}))`,
      );
      continue;
    }
    pairs.push(
      `"${wf.name}": ${wireValue(`${varExpr}.${N.prop(wf.name)}`, wf.type, ctx, wf.optional)}`,
    );
  }
  return pairs;
}

export function toWireMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  // (M-T6.12) No trailing `<field>_provenance` pair any more: the lineage rides
  // inside the provenanced field's own value as the `Provenanced<T>` carrier,
  // folded by `wireValue`'s carrier branch.
  return lines(
    `    def to_wire(self, root: ${aggRef(agg)}) -> dict[str, object]:`,
    "        return {",
    wireProjection(agg, "root", ctx).map((p) => `            ${p},`),
    "        }",
  );
}

/** The read-masked wire fields of an aggregate (`field: T mask unless <expr>`,
 *  authorization.md §5) — the API-read wire fields whose `maskUnless` predicate
 *  is set: each masked field, plus every `derived` the visibility taint
 *  (`src/ir/enrich/mask-taint.ts`) marks as computed from one.  Empty when the
 *  aggregate declares no field mask. */
export function maskedWireFields(
  agg: EnrichedAggregateIR,
  payloads: readonly PayloadIR[],
): WireField[] {
  return responseWireFor(payloads, agg).filter((wf) => wf.maskUnless !== undefined);
}

/** True iff `agg` carries a `mask unless` member on its read wire — on the root
 *  or on a contained part — the gate for emitting `to_wire_masked` and routing
 *  responses through it. */
export function aggHasFieldMask(agg: EnrichedAggregateIR): boolean {
  return carriesFieldMask(agg);
}

/** `to_wire_masked(root)` — the response serializer for an aggregate with
 *  `mask unless` fields.  Projects the full wire dict via `to_wire`, then
 *  REDACTS each masked field to `None` unless the ambient principal satisfies
 *  the field's predicate (an unauthenticated `current_user() is None` always
 *  redacts — fail-closed).  Internal (non-response) `to_wire` uses stay
 *  unmasked; only response boundaries route through this.  Emitted only when
 *  `aggHasFieldMask(agg)` — a mask-free aggregate stays byte-identical. */
export function toWireMaskedMethod(
  agg: EnrichedAggregateIR,
  payloads: readonly PayloadIR[],
): string {
  const plan = responseMaskPlan(payloads, agg, agg.parts);
  const body: (string | null)[] = [
    `    def to_wire_masked(self, root: ${aggRef(agg)}) -> dict[str, object]:`,
    `        d = self.to_wire(root)`,
    `        _mask_user = ${R.current_user}()`,
  ];
  if (plan) body.push(...redactWire(plan, "d", "        ", { n: 0 }));
  body.push(`        return d`);
  return lines(...body);
}

/** The statements nulling every masked member `plan` names on the wire dict
 *  `target`, descending into each contained part.  `to_wire` builds fresh
 *  dicts, so the redaction mutates them in place; the nested values are typed
 *  `object`, so each step narrows with `isinstance` (which also skips an unset
 *  single containment). */
function redactWire(
  plan: WireMaskPlan,
  target: string,
  indent: string,
  counter: { n: number },
): string[] {
  const out: string[] = [];
  for (const f of plan.fields) {
    // `maskUnless` is a `current_user`-only predicate; render it against the
    // narrowed `_mask_user` local (the `current-user` ref arm rewrites through
    // `currentUserExpr`).  Guard the null caller before evaluating (fail-closed).
    const pred = renderPyExpr(f.pred, { thisName: "self", currentUserExpr: "_mask_user" });
    out.push(`${indent}if not (_mask_user is not None and (${pred})):`);
    // The WIRE key, not the snake_cased Python attribute name: `to_wire`
    // writes `"<wf.name>"` verbatim (only the attribute ACCESS is snaked), so
    // `d[snake(name)]` would add a second key for a camelCase field and leave
    // the real one at its full value.
    out.push(`${indent}    ${target}[${JSON.stringify(f.name)}] = None`);
  }
  for (const c of plan.nested) {
    const v = `_m${counter.n++}`;
    out.push(`${indent}${v} = ${target}[${JSON.stringify(c.name)}]`);
    if (c.collection) {
      const e = `${v}_e`;
      out.push(
        `${indent}if isinstance(${v}, list):`,
        `${indent}    for ${e} in ${v}:`,
        `${indent}        if isinstance(${e}, dict):`,
        ...redactWire(c.plan, e, `${indent}            `, counter),
      );
    } else {
      out.push(
        `${indent}if isinstance(${v}, dict):`,
        ...redactWire(c.plan, v, `${indent}    `, counter),
      );
    }
  }
  return out;
}

export function partWireMethod(
  p: EnrichedEntityPartIR,
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string {
  return lines(
    `    def _wire_${N.stem(p.name)}(self, e: ${partRef(agg, p.name)}) -> dict[str, object]:`,
    "        return {",
    wireProjection(p, "e", ctx).map((pair) => `            ${pair},`),
    "        }",
  );
}
