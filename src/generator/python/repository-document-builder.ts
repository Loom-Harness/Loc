import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import { hasIgnoring } from "../../ir/plan/row-scope.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  ContainmentIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedEntityPartIR,
  FindIR,
  RepositoryIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import {
  exprUsesCurrentUser,
  findUsesCurrentUser,
  PLAIN_FIND_FLAGS,
} from "../../ir/types/loom-ir.js";
import { aggHasAuditedTarget } from "../../ir/util/audit-capability.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { eventsCarryRowTenant } from "../../ir/util/tenant-stance.js";
import { aggregateIsVersioned } from "../../ir/util/versioned-capability.js";
import { lines } from "../../util/code-builder.js";
import { snake } from "../../util/naming.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../../util/row-version.js";
import { PY_IMPORTS } from "../_imports/python.js";
import { numericEncode } from "../_numeric/target.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { renderPyHistoryRepoMethod } from "./emit/audit-history.js";
import { PY_CALENDAR_DATE } from "./emit/calendar-date.js";
import {
  aggUsesPrincipalContextFilter,
  documentCapabilityBody,
  lowerToSqlAlchemy,
} from "./find-predicate.js";
import { pyGuardedSaveTail } from "./guarded-save-py.js";
import { instanceVar, localNamed } from "./instance-names.js";
import { PY_NUMERIC, pyDocumentDecimalDecode } from "./numeric-codec.js";
import { rowClassName } from "./py-columns.js";
import { PY, pyIdType, pyVoOrEnum } from "./py-symbols.js";
import { renderPyExpr, renderPyType } from "./render-expr.js";
import {
  type AggregateReadShape,
  aggRef,
  aggregateRetrievals,
  allFindOf,
  emittableFinds,
  findExecutedLine,
  PY_PAGED_FIND_PARAMS,
  partRef,
  partWireMethod,
  pyInMemoryPagedFind,
  pyInMemoryRunMethod,
  queryProjectionViews,
  R,
  recordAuditMethod,
  schemaRow,
  toWireMaskedMethod,
  toWireMethod,
  writeGuardInApp,
} from "./repository-builder.js";
import { pyConflictRaise, pyNotFoundRaise } from "./wire-policy-py.js";

const N = DOMAIN_NAMES.python;

// ---------------------------------------------------------------------------
// Document-shaped (`shape: document`) repository for the Python backend —
// the SQLAlchemy/asyncpg counterpart of the Hono document emit.
//
// A document aggregate persists as ONE jsonb column (`(id, data,
// version)`) instead of the normalised table-per-entity tree.  The repo
// serialises the aggregate's public getters into a plain dict
// (`_<entity>_to_doc`) and rebuilds it through the same `_rehydrate(...)`
// factory the normalised hydrate uses (`_<entity>_from_doc`).  Contained
// parts nest; references ride as id strings; finds evaluate in-memory
// over the rehydrated documents.
//
// `to_wire` is reused unchanged — it reads the domain instance's getters,
// not the DB row, so the wire contract is identical to the normalised
// path (and to the other backends).
// ---------------------------------------------------------------------------

export function buildPyDocumentRepositoryFile(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
): string {
  const row = schemaRow(rowClassName(agg.name));
  const parts: EnrichedEntityPartIR[] = agg.parts;
  const versioned = aggregateIsVersioned(agg);
  const self = instanceVar(agg);
  // `delete(id)` is emitted under the same reachable-`destroy` gate the
  // relational builder + routes-builder use — the destroy route calls
  // `repo.delete(id)` regardless of saving shape.  No cascade rows: contained
  // parts / references live inside the jsonb document, so one row is deleted.
  const emitsDelete = !!canonicalDestroy(agg);
  // Capability `filter` on a document aggregate (DEBT-02 tail): the jsonb blob
  // isn't per-field queryable, so the predicate is evaluated IN-APP over the
  // rehydrated instance, mirroring node's `documentCapabilityBody` `.filter`.
  // Null when the
  // aggregate has no capability filter — every read stays byte-identical to the
  // pre-DEBT-02 document repository.  A principal-referencing predicate renders
  // `current_user.<claim>`, with `current_user = require_current_user()` bound
  // once before the read (the ambient accessor — no read-method parameter).
  const cap = documentCapabilityBody(agg, self);
  const usesPrincipal = aggUsesPrincipalContextFilter(agg);
  const principalBind = usesPrincipal ? [`        current_user = ${R.require_current_user}()`] : [];
  // A DECLARED `find all(): X[] where <pred>` (and/or its `ignoring` stance)
  // shapes the dedicated `all()` read — excluded from `emittableFinds`, so its
  // `where` is AND-ed in here, in-app over the rehydrated instance, as node's
  // document `all()` does (B-A1, the document half of eval item 2).  The
  // declared finds then read a RAW load (the capability-scoped `findMethod`
  // path) rather than layering on the now-narrowed `all()`.
  const allFind = allFindOf(repo);
  const allBypass = hasIgnoring(allFind);
  const allCap = allBypass
    ? documentCapabilityBody(agg, self, {
        bypassAll: allFind?.bypassAll,
        bypassCaps: allFind?.bypassCaps,
      })
    : cap;
  const allCond = allFind?.filter ? renderPyExpr(allFind.filter, { thisName: self }) : null;
  const allShaped = allBypass || allCond != null;
  const allUsesPrincipal =
    (allShaped ? !!allCap?.usesPrincipal : usesPrincipal) || exprUsesCurrentUser(allFind?.filter);
  const allConds = [allCap?.expr, allCond].filter((c): c is string => c != null);
  const fromDoc = `_${N.stem(agg.name)}_from_doc`;
  // A versioned root rehydrates its `version` from the authoritative column, so
  // every root load threads `<row>.version` alongside the jsonb blob.
  const fromDocCall = (rowVar: string): string =>
    versioned
      ? `${fromDoc}(${rowVar}.data, ${rowVar}.${ROW_VERSION_COLUMN})`
      : `${fromDoc}(${rowVar}.data)`;

  const body = lines(
    `class ${agg.name}Repository:`,
    `    def __init__(self, session: ${R.AsyncSession}, events: ${R.DomainEventDispatcher}) -> None:`,
    "        self._session = session",
    "        self._events = events",
    "",
    `    async def find_by_id(self, id: ${pyIdType(agg.name)}) -> ${aggRef(agg)} | None:`,
    `        row = await self._session.get(${row}, id)`,
    "        if row is None:",
    "            return None",
    ...(cap
      ? [
          ...principalBind,
          `        ${self} = ${fromDocCall("row")}`,
          `        if not (${cap.expr}):`,
          "            return None",
          `        return ${self}`,
        ]
      : [`        return ${fromDocCall("row")}`]),
    "",
    `    async def get_by_id(self, id: ${pyIdType(agg.name)}) -> ${aggRef(agg)}:`,
    `        ${instanceVar(agg)} = await self.find_by_id(id)`,
    `        ${PY.log}("debug", "aggregate_loaded", aggregate=${JSON.stringify(agg.name)}, id=str(id), found=${instanceVar(agg)} is not None)`,
    `        if ${instanceVar(agg)} is None:`,
    `            ${pyNotFoundRaise(R.AggregateNotFoundError, agg.name, "id")}`,
    `        return ${instanceVar(agg)}`,
    // Command load (authorization): the whole aggregate lives in
    // one jsonb blob, so the write-scope guard is checked IN-APP over the loaded
    // instance — the same place this shape already evaluates its capability
    // READ filters.
    ...writeGuardInApp(agg),
    "",
    `    async def all(self) -> list[${aggRef(agg)}]:`,
    `        rows = (await self._session.execute(${R.select}(${row}).order_by(${row}.id))).scalars().all()`,
    ...(!allShaped
      ? cap
        ? [
            ...principalBind,
            `        return [${self} for ${self} in (${fromDocCall("__row")} for __row in rows) if (${cap.expr})]`,
          ]
        : [`        return [${fromDocCall("__row")} for __row in rows]`]
      : allConds.length > 0
        ? [
            ...(allUsesPrincipal ? [`        current_user = ${R.require_current_user}()`] : []),
            `        return [${self} for ${self} in (${fromDocCall("__row")} for __row in rows) if ${allConds.map((c) => `(${c})`).join(" and ")}]`,
          ]
        : [`        return [${fromDocCall("__row")} for __row in rows]`]),
    "",
    `    async def find_many_by_ids(self, ids: list[${pyIdType(agg.name)}]) -> list[${aggRef(agg)}]:`,
    `        rows = (await self._session.execute(${R.select}(${row}).where(${row}.id.in_(list(ids))))).scalars().all()`,
    ...(cap
      ? [
          ...principalBind,
          `        return [${self} for ${self} in (${fromDocCall("__row")} for __row in rows) if (${cap.expr})]`,
        ]
      : [`        return [${fromDocCall("__row")} for __row in rows]`]),
    ...emittableFinds(repo).flatMap((f) => ["", findMethod(agg, f, ctx, cap != null || allShaped)]),
    // Query-time projections sourced from this aggregate synthesise the same
    // parameterless `repo.<snake(projName)>()` read the RELATIONAL builder emits
    // (`queryProjectionViews` → `viewFindMethod`).  The projection route calls it
    // by name whatever the saving shape, so a document-shaped source without
    // these emitted `app/host/query_projection_routes.py` against a repository
    // method that does not exist — an AttributeError on the first request, with
    // nothing said at generate time.  Rendered through the document `findMethod`
    // so the read stays hydrate-then-filter-in-app, with the projection's own
    // `where` as the find filter and its `ignoring` clause as the bypass.
    ...queryProjectionViews(agg, ctx).flatMap((v) => [
      "",
      findMethod(agg, projectionViewFind(agg, v), ctx, cap != null || allShaped),
    ]),
    // Criterion reads (`Repo.all(C(…))` / `Repo.find(C(…))`) call
    // `run_<retrieval>` whatever the saving shape.  The blob is not queryable
    // per field, so the runner filters in-app over a RAW load (not the
    // capability-narrowed `all()`), re-applying the capability conjunct minus
    // what a widened read's own retrieval (`… ignoring …`) drops.
    ...aggregateRetrievals(agg, ctx).flatMap((r) => [
      "",
      pyInMemoryRunMethod(agg, r, ctx, {
        loadLines: [
          `        __rows = (await self._session.execute(${R.select}(${row}).order_by(${row}.id))).scalars().all()`,
          `        __items = [${fromDocCall("__row")} for __row in __rows]`,
        ],
        capability: documentCapabilityBody(agg, self, {
          bypassAll: r.bypassAll,
          bypassCaps: r.bypassCaps,
        }),
      }),
    ]),
    "",
    versioned
      ? `    async def save(self, ${self}: ${aggRef(agg)}, expected_version: int | None = None) -> None:`
      : `    async def save(self, ${self}: ${aggRef(agg)}) -> None:`,
    `        data = _${N.stem(agg.name)}_to_doc(${self})`,
    // Optimistic-concurrency guard (default-on `versioned`), byte-for-byte the
    // relational/embedded guarded upsert over the `(id, data, version)` row: a
    // fresh INSERT seeds the row at the aggregate's own version (the shared 0
    // create-default), and an INSERT-conflict only overwrites when the stored
    // `version` still equals the caller's expected value, bumping it by one.  A
    // stale write matches no row, so `RETURNING version` is empty → ConcurrencyError.
    // The `version` COLUMN is authoritative (the blob copy lags a write and is
    // ignored on load — see `entityFromDoc`), so the loaded aggregate's version
    // is the write-time expectation when no `If-Match` was sent.
    ...(versioned
      ? [
          `        __expected = ${self}.${ROW_VERSION_COLUMN} if expected_version is None else expected_version`,
          "        __guarded = await self._session.execute(",
          `            ${R.insert}(${row})`,
          `            .values(id=${self}.id, data=data, ${ROW_VERSION_COLUMN}=${self}.${ROW_VERSION_COLUMN})`,
          "            .on_conflict_do_update(",
          '                index_elements=["id"],',
          `                set_={"data": data, "${ROW_VERSION_COLUMN}": ${row}.${ROW_VERSION_COLUMN} + 1},`,
          `                where=${row}.${ROW_VERSION_COLUMN} == __expected,`,
          "            )",
          ...pyGuardedSaveTail(
            row,
            self,
            pyConflictRaise(R.ConcurrencyError, agg.name, `${self}.id`),
          ),
        ]
      : [
          `        existing = await self._session.get(${row}, ${self}.id)`,
          "        if existing is None:",
          `            self._session.add(${row}(id=${self}.id, data=data, ${ROW_VERSION_COLUMN}=1))`,
          "        else:",
          "            existing.data = data",
          `            existing.${ROW_VERSION_COLUMN} += 1`,
        ]),
    "        await self._session.flush()",
    `        ${PY.log}("debug", "repository_save", aggregate=${JSON.stringify(agg.name)}, id=str(${self}.id))`,
    ...(ctx.events.length > 0
      ? [
          `        for event in ${self}.pull_events():`,
          ...(eventsCarryRowTenant(agg)
            ? [
                `            with ${PY.row_tenant_frame}(${self}.tenant_id):`,
                "                await self._events.dispatch(event)",
              ]
            : ["            await self._events.dispatch(event)"]),
        ]
      : []),
    ...(emitsDelete
      ? [
          "",
          `    async def delete(self, id: ${pyIdType(agg.name)}) -> None:`,
          `        await self._session.execute(${R.delete}(${row}).where(${row}.id == id))`,
          "        await self._session.flush()",
        ]
      : []),
    "",
    toWireMethod(agg, ctx),
    // `mask unless` response redaction (pairwise F6 — the python half of F2).
    // The routes call `repo.to_wire_masked(x)` for EVERY masked aggregate
    // regardless of SAVING SHAPE (`wireResp`, routes-builder.ts), but only the
    // relational builder emitted the method, so a masked document/embedded/
    // event-sourced aggregate failed mypy with `has no attribute`.  Masking is a
    // WIRE-PROJECTION concern, independent of how the row is stored: the shared
    // `toWireMaskedMethod` projects through `to_wire`, which this builder
    // already emits, so nothing shape-specific is needed.
    //
    // #2528 fixed exactly this on the TypeScript builders and stopped there —
    // which is why the register recorded F2 as closed while python still had it.
    ...(aggregateWireMasked(agg) ? [toWireMaskedMethod(agg, ctx.payloads)] : []),
    ...parts.flatMap((p) => ["", partWireMethod(p, agg, ctx)]),
    // Audit trail (pairwise F7).  The routes call `repo.record_audit(...)` from
    // the create / update / destroy paths and `repo.history(...)` from the
    // history route whenever the aggregate is `audited` — with NO check on
    // saving shape (`createAuditCall` / the destroy + history routes,
    // routes-builder.ts) — but only the relational builder emitted either, so a
    // document/embedded audited aggregate failed mypy `attr-defined`.
    //
    // Both are shape-INDEPENDENT: `record_audit` inserts an `AuditRecordRow`,
    // and `history` reads back over `audit_records`.  Neither touches how the
    // aggregate itself is stored, so both are the relational emitters reused
    // verbatim rather than re-implemented per shape.
    ...(aggHasAuditedTarget(agg) ? ["", recordAuditMethod()] : []),
    ...(repo?.historyFind ? ["", renderPyHistoryRepoMethod(agg)] : []),
  );

  const serializers = lines(
    ...[agg, ...parts].flatMap((e) => [entityToDoc(e, agg, ctx), "", ""]),
    ...[agg, ...parts].flatMap((e) => [entityFromDoc(e, e === agg, agg, ctx), "", ""]),
  );

  return lines(
    `"""${agg.name} document repository (shape: document).  Auto-generated."""`,
    "",
    PY_IMPORTS,
    "",
    "",
    body,
    "",
    "",
    serializers,
  );
}

/** The synthesised query-time-projection read as a `FindIR`, so the document
 *  `findMethod` below renders it exactly like a declared filtered find.  Keeps
 *  the projection's PascalCase name (`snake`d at the method head, matching the
 *  relational `viewFindMethod`) and carries its `where` + `ignoring` clause. */
function projectionViewFind(agg: EnrichedAggregateIR, view: AggregateReadShape): FindIR {
  return {
    ...PLAIN_FIND_FLAGS,
    name: view.name,
    // The projection's own parameters — its inlined `where` names them.
    params: view.params ?? [],
    returnType: {
      kind: "array",
      element: { kind: "entity", name: agg.name, declKind: "aggregate" },
    },
    ...(view.filter ? { filter: view.filter } : {}),
    ...(view.bypassAll ? { bypassAll: true } : {}),
    ...(view.bypassCaps ? { bypassCaps: view.bypassCaps } : {}),
  };
}

function findMethod(
  agg: EnrichedAggregateIR,
  find: FindIR,
  _ctx: EnrichedBoundedContextIR,
  aggHasCapFilter: boolean,
): string {
  // Document finds evaluate in-memory over the rehydrated aggregates —
  // the JSONB blob isn't queryable per-field the way a relational table
  // is.  `where` predicates re-render against a domain instance,
  // reusing the SQLAlchemy lowering's structural walk only for shape.
  void lowerToSqlAlchemy;
  const self = instanceVar(agg);
  const params = find.params.map((p) => `${N.binding(p.name)}: ${renderPyType(p.type)}`);
  const usesUser = findUsesCurrentUser(find);
  if (usesUser) params.push(`current_user: ${R.User}`);
  const sig = ["self", ...params].join(", ");
  const pred = find.filter ? renderPyExpr(find.filter, { thisName: self }) : undefined;
  const isList = find.returnType.kind === "array";
  const isOptional = find.returnType.kind === "optional";
  const isPaged = !!pagedReturn(find.returnType);
  const ret = isList ? `list[${aggRef(agg)}]` : isOptional ? `${aggRef(agg)} | None` : aggRef(agg);
  // `find … paged` over a document carrier — the four wire controls join the
  // signature and the body pages in memory (`pyInMemoryPagedFind`, F2-CB-C1).
  const pagedSig = ["self", ...params, ...PY_PAGED_FIND_PARAMS].join(", ");

  // When the aggregate carries a capability `filter` (DEBT-02 tail), a find
  // must apply the capability predicate too — but it reads a RAW load (not the
  // already-filtered `all()`) so an `ignoring` clause on the find can drop the
  // named capability conjunct.  Both the (bypass-adjusted) capability predicate
  // and the find's own `where` are AND-ed inline.  Without a capability
  // filter the find stays byte-identical: it reuses `self.all()` and the
  // inline predicate.
  let out: string[];
  if (aggHasCapFilter) {
    const cap = documentCapabilityBody(agg, self, {
      bypassAll: find.bypassAll,
      bypassCaps: find.bypassCaps,
    });
    // Bind the ambient principal only when this find's surviving capability
    // predicate references it AND the find doesn't already take `current_user`
    // as a `where` param (mirrors node's `&& !usesUser`).
    const bindPrincipal = cap?.usesPrincipal && !usesUser;
    const findCond = find.filter ? renderPyExpr(find.filter, { thisName: self }) : undefined;
    const conds = [cap?.expr, findCond].filter((c): c is string => c != null).map((c) => `(${c})`);
    const filtered =
      conds.length > 0 ? `[${self} for ${self} in __items if ${conds.join(" and ")}]` : "__items";
    const loadLines = [
      // ORDER BY id — see the node/java note: an unordered select over the
      // document table answers in Postgres heap order, which moves a row when
      // `update` rewrites its tuple.  `id` is the primary key.
      `        __rows = (await self._session.execute(${R.select}(${schemaRow(rowClassName(agg.name))}).order_by(${schemaRow(rowClassName(agg.name))}.id))).scalars().all()`,
      ...(bindPrincipal ? [`        current_user = ${R.require_current_user}()`] : []),
      aggregateIsVersioned(agg)
        ? `        __items = [_${N.stem(agg.name)}_from_doc(__row.data, __row.${ROW_VERSION_COLUMN}) for __row in __rows]`
        : `        __items = [_${N.stem(agg.name)}_from_doc(__row.data) for __row in __rows]`,
    ];
    if (isPaged) {
      return pyInMemoryPagedFind(agg, find, { sig: pagedSig, loadLines, filteredExpr: filtered });
    }
    out = [`    async def ${N.op(find.name)}(${sig}) -> ${ret}:`, ...loadLines];
    if (isList) {
      out.push(`        __result = ${filtered}`);
      out.push(findExecutedLine(agg, find.name, "len(__result)"));
      out.push("        return __result");
    } else {
      out.push(`        __matches = ${filtered}`);
      out.push(findExecutedLine(agg, find.name, "len(__matches)"));
      out.push(
        isOptional
          ? "        return __matches[0] if __matches else None"
          : "        return __matches[0]",
      );
    }
    return out.join("\n");
  }

  const filtered = pred ? `[${self} for ${self} in __items if ${pred}]` : "__items";
  if (isPaged) {
    return pyInMemoryPagedFind(agg, find, {
      sig: pagedSig,
      loadLines: ["        __items = await self.all()"],
      filteredExpr: filtered,
    });
  }
  out = [
    `    async def ${N.op(find.name)}(${sig}) -> ${ret}:`,
    "        __items = await self.all()",
  ];
  if (isList) {
    out.push(`        __result = ${filtered}`);
    out.push(findExecutedLine(agg, find.name, "len(__result)"));
    out.push("        return __result");
  } else {
    out.push(`        __matches = ${filtered}`);
    out.push(findExecutedLine(agg, find.name, "len(__matches)"));
    out.push(
      isOptional
        ? "        return __matches[0] if __matches else None"
        : "        return __matches[0]",
    );
  }
  return out.join("\n");
}

// --- (de)serialisers --------------------------------------------------------

function containsType(c: ContainmentIR): boolean {
  return c.collection;
}

export function entityToDoc(
  entity: EnrichedAggregateIR | EnrichedEntityPartIR,
  root: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string {
  const isRoot = entity === root;
  const self = instanceVar(entity);
  const entries: string[] = [`"id": str(${self}.id)`];
  if (!isRoot) entries.push(`"parent_id": str(${self}.parent_id)`);
  for (const f of entity.fields) {
    entries.push(`"${snake(f.name)}": ${serialize(f.type, `${self}.${N.prop(f.name)}`, ctx)}`);
  }
  for (const c of entity.contains) {
    const part = localNamed(N.stem(c.partName));
    const toDoc = `_${N.stem(c.partName)}_to_doc`;
    const acc = `${self}.${N.prop(c.name)}`;
    entries.push(
      containsType(c)
        ? `"${snake(c.name)}": [${toDoc}(${part}) for ${part} in ${acc}]`
        : c.optional
          ? `"${snake(c.name)}": (None if ${acc} is None else ${toDoc}(${acc}))`
          : `"${snake(c.name)}": ${toDoc}(${acc})`,
    );
  }
  return lines(
    `def _${N.stem(entity.name)}_to_doc(${self}: ${partRef(root, entity.name)}) -> dict[str, object]:`,
    `    return {${entries.join(", ")}}`,
  );
}

export function entityFromDoc(
  entity: EnrichedAggregateIR | EnrichedEntityPartIR,
  isRoot: boolean,
  root: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string {
  // Default-on versioning: the `version` token is server-owned and lives in the
  // authoritative `version` COLUMN, not the jsonb blob (the blob's copy lags a
  // write, since the guarded upsert bumps the column but re-stores the loaded
  // aggregate's data).  Rehydrate it from the column — threaded in as a `version`
  // parameter — so a loaded aggregate's `version` always reflects the stored row
  // (the same single-source-of-truth the relational path gets for free from its
  // column read).  Parts carry no version.
  const rootVersioned = isRoot && aggregateIsVersioned(entity as EnrichedAggregateIR);
  const entries: string[] = [`id=${pyIdType(entity.name)}(${PY.cast}(str, doc["id"]))`];
  if (!isRoot) entries.push(`parent_id=${pyIdType(root.name)}(${PY.cast}(str, doc["parent_id"]))`);
  for (const f of entity.fields) {
    if (rootVersioned && f.name === ROW_VERSION_FIELD) {
      entries.push(`${ROW_VERSION_COLUMN}=${ROW_VERSION_COLUMN}`);
      continue;
    }
    entries.push(`${N.binding(f.name)}=${deserialize(f.type, `doc["${snake(f.name)}"]`, ctx)}`);
  }
  for (const c of entity.contains) {
    const fromDoc = `_${N.stem(c.partName)}_from_doc`;
    const acc = `doc["${snake(c.name)}"]`;
    entries.push(
      containsType(c)
        ? `${N.binding(c.name)}=[${fromDoc}(__item) for __item in ${PY.cast}(list[object], ${acc})]`
        : c.optional
          ? `${N.binding(c.name)}=(None if ${acc} is None else ${fromDoc}(${acc}))`
          : `${N.binding(c.name)}=${fromDoc}(${acc})`,
    );
  }
  // The JSONB column types as `object`; cast each access to the doc dict.
  return lines(
    rootVersioned
      ? `def _${N.stem(entity.name)}_from_doc(raw: object, ${ROW_VERSION_COLUMN}: int) -> ${partRef(root, entity.name)}:`
      : `def _${N.stem(entity.name)}_from_doc(raw: object) -> ${partRef(root, entity.name)}:`,
    `    doc = ${PY.cast}(dict[str, object], raw)`,
    `    return ${partRef(root, entity.name)}._rehydrate(${entries.join(", ")})`,
  );
}

function serialize(t: TypeIR, acc: string, ctx: EnrichedBoundedContextIR): string {
  if (t.kind === "optional") {
    return `(None if ${acc} is None else ${serialize(t.inner, acc, ctx)})`;
  }
  if (t.kind === "primitive") {
    if (t.name === "money") return `str(${acc})`;
    if (t.name === "datetime" || t.name === "date") return `${acc}.isoformat()`;
    return acc;
  }
  if (t.kind === "id") return `str(${acc})`;
  if (t.kind === "enum") return `${acc}.value`;
  if (t.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, t.name);
    if (!vo) return acc;
    const fields = vo.fields
      .map((vf) => `"${snake(vf.name)}": ${serialize(vf.type, `${acc}.${N.prop(vf.name)}`, ctx)}`)
      .join(", ");
    return `{${fields}}`;
  }
  if (t.kind === "array") {
    if (t.element.kind === "id") return `[str(__item) for __item in ${acc}]`;
    return `[${serialize(t.element, "__item", ctx)} for __item in ${acc}]`;
  }
  return acc;
}

function deserialize(t: TypeIR, acc: string, ctx: EnrichedBoundedContextIR): string {
  if (t.kind === "optional") {
    return `(None if ${acc} is None else ${deserialize(t.inner, acc, ctx)})`;
  }
  if (t.kind === "primitive") {
    if (t.name === "money") return numericEncode(PY_NUMERIC, "money", "repo-read", acc);
    if (t.name === "datetime") return `${PY.datetime}.fromisoformat(${PY.cast}(str, ${acc}))`;
    if (t.name === "date") return `${PY_CALENDAR_DATE}.fromisoformat(${PY.cast}(str, ${acc}))`;
    if (t.name === "decimal") return pyDocumentDecimalDecode(acc);
    return `${PY.cast}(${primitivePy(t.name)}, ${acc})`;
  }
  if (t.kind === "id") return `${pyIdType(t.targetName)}(${PY.cast}(str, ${acc}))`;
  if (t.kind === "enum") return `${pyVoOrEnum(t.name)}(${PY.cast}(str, ${acc}))`;
  if (t.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, t.name);
    if (!vo) return acc;
    const m = `${PY.cast}(dict[str, object], ${acc})`;
    const args = vo.fields
      .map((vf) => deserialize(vf.type, `${m}["${snake(vf.name)}"]`, ctx))
      .join(", ");
    return `${pyVoOrEnum(vo.name)}(${args})`;
  }
  if (t.kind === "array") {
    const list = `${PY.cast}(list[object], ${acc})`;
    if (t.element.kind === "id")
      return `[${pyIdType(t.element.targetName)}(${PY.cast}(str, __item)) for __item in ${list}]`;
    return `[${deserialize(t.element, "__item", ctx)} for __item in ${list}]`;
  }
  return acc;
}

function primitivePy(name: string): string {
  switch (name) {
    case "int":
    case "long":
      return "int";
    case "bool":
      return "bool";
    case "decimal":
      return "float";
    default:
      return "str";
  }
}
