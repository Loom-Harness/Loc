import { rowVersionGuarded } from "../../ir/enrich/version-check.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedEntityPartIR,
  FieldIR,
  RepositoryIR,
} from "../../ir/types/loom-ir.js";
import { aggHasAuditedTarget } from "../../ir/util/audit-capability.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import { lines } from "../../util/code-builder.js";
import { snake } from "../../util/naming.js";
import { ROW_VERSION_COLUMN } from "../../util/row-version.js";
import { PY_IMPORTS } from "../_imports/python.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { renderPyHistoryRepoMethod } from "./emit/audit-history.js";
import { writeScopePredicate } from "./find-predicate.js";
import { pyGuardedSaveTail } from "./guarded-save-py.js";
import { instanceVar } from "./instance-names.js";
import { isValueCollectionField, rowClassName } from "./py-columns.js";
import { PY, pyIdType } from "./py-symbols.js";
import { pyRefAdmissionHelper, pyRefAdmissionLines } from "./ref-admission.js";
import {
  aggHasReadRestrictions,
  aggRef,
  aggregateRetrievals,
  allFindIgnoring,
  byIdReadLine,
  declaredAllFilterPredicate,
  deleteGuard,
  emittableFinds,
  guardedWrites,
  guardMethods,
  hydrateField,
  partWireMethod,
  persistField,
  R,
  recordAuditMethod,
  relationalFindMethod,
  runMethod,
  schemaRow,
  toWireMaskedMethod,
  toWireMethod,
  whereClause,
  writeGuardMethod,
} from "./repository-builder.js";
import { entityFromDoc, entityToDoc } from "./repository-document-builder.js";
import { takesExpectedVersion } from "./save-precondition.js";
import { pyConflictRaise, pyNotFoundRaise } from "./wire-policy-py.js";

const N = DOMAIN_NAMES.python;

// ---------------------------------------------------------------------------
// Embedded-children (`shape: embedded`) repository for the Python backend.
//
// The root stays a normal queryable row — `id` plus its scalar / `X id`
// columns, exactly like the relational root, so finds run as real SQL
// (`relationalFindMethod`, hydrate reuses `hydrateField` / `persistField`).
// But each containment folds into a single jsonb column and reference
// collections fold into a jsonb id-array column — (de)serialised through
// the same `_<part>_to_doc` / `_<part>_from_doc` helpers the document
// repository uses.  No part tables, no join tables.
//
// `to_wire` is reused unchanged.
// ---------------------------------------------------------------------------

export function buildPyEmbeddedRepositoryFile(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
): string {
  const row = schemaRow(rowClassName(agg.name));
  const parts: EnrichedEntityPartIR[] = agg.parts;
  // `delete(id)` under the reachable-`destroy` gate (the destroy route calls
  // `repo.delete(id)`).  One row — containments / ref-collections fold into the
  // row's jsonb.  (The embedded `save` is already versioned.)
  const emitsDelete = !!canonicalDestroy(agg);
  // An embedded aggregate's root scalars are real columns, so its read
  // restrictions ride the read-scope hook exactly like the relational path's.
  const allPred = declaredAllFilterPredicate(agg, repo, ctx);
  const deleteGuardFor = guardedWrites(agg, ctx).delete ? deleteGuard(agg) : null;

  const body = lines(
    // The refusal a reference-admission probe miss raises (ref-admission.ts).
    pyRefAdmissionHelper(agg, ctx),
    `class ${agg.name}Repository:`,
    `    def __init__(self, session: ${R.AsyncSession}, events: ${R.DomainEventDispatcher}) -> None:`,
    "        self._session = session",
    "        self._events = events",
    "",
    `    async def find_by_id(self, id: ${pyIdType(agg.name)}) -> ${aggRef(agg)} | None:`,
    byIdReadLine(row, aggHasReadRestrictions(agg, ctx)),
    "        if row is None:",
    "            return None",
    "        return await self._hydrate(row)",
    "",
    `    async def get_by_id(self, id: ${pyIdType(agg.name)}) -> ${aggRef(agg)}:`,
    `        ${instanceVar(agg)} = await self.find_by_id(id)`,
    `        ${PY.log}("debug", "aggregate_loaded", aggregate=${JSON.stringify(agg.name)}, id=str(id), found=${instanceVar(agg)} is not None)`,
    `        if ${instanceVar(agg)} is None:`,
    `            ${pyNotFoundRaise(R.AggregateNotFoundError, agg.name, "id")}`,
    `        return ${instanceVar(agg)}`,
    // Command load (authorization): an embedded root is a normal
    // queryable row, so the write-scope pre-guard pushes into the same SQL
    // `where` the relational shape uses (and falls back to an in-app check on a
    // predicate SQLAlchemy cannot express).
    ...writeGuardMethod(agg, row, writeScopePredicate(agg, ctx)),
    "",
    `    async def all(self) -> list[${aggRef(agg)}]:`,
    // A DECLARED `find all(): X[] where <pred>` keeps its predicate (B-A1 —
    // the embedded half of eval item 2): the root scalars are real columns, so
    // it AND-s into the SQL `where` exactly as the relational `all()` does,
    // and its `ignoring` stance drops the restrictions it names the same way.
    `        rows = (await self._session.execute(${R.select}(${row})${whereClause(allPred)}${allFindIgnoring(repo)})).scalars().all()`,
    "        return [await self._hydrate(row) for row in rows]",
    // `false`: the embedded repo loads the whole aggregate from one jsonb column
    // (no per-row child SELECT), so it emits no `_hydrate_many` — find methods
    // must stay on the per-row `_hydrate` comprehension.
    ...emittableFinds(repo).flatMap((f) => ["", relationalFindMethod(agg, f, ctx, false)]),
    "",
    `    async def find_many_by_ids(self, ids: list[${pyIdType(agg.name)}]) -> list[${aggRef(agg)}]:`,
    `        rows = (await self._session.execute(${R.select}(${row}).where(${row}.id.in_(list(ids))))).scalars().all()`,
    "        return [await self._hydrate(row) for row in rows]",
    // Criterion reads call `run_<retrieval>` whatever the saving shape.  The
    // root's scalars are real columns, so the relational runner pushes the
    // criterion into SQL; only the hydrate is per row.
    ...aggregateRetrievals(agg, ctx).flatMap((r) => ["", runMethod(agg, r, ctx, false)]),
    "",
    saveMethod(agg, ctx),
    "",
    ...(emitsDelete
      ? [
          `    async def delete(self, id: ${pyIdType(agg.name)}${deleteGuardFor?.params ?? ""}) -> None:`,
          ...(deleteGuardFor?.call ?? []),
          `        await self._session.execute(${R.delete}(${row}).where(${row}.id == id))`,
          "        await self._session.flush()",
          "",
        ]
      : []),
    ...guardMethods(agg, ctx).flatMap((m) => [m, ""]),
    hydrateMethod(agg, ctx),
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
    ...parts.flatMap((p) => ["", partWireMethod(p, agg, ctx)]),
  );

  const serializers = lines(
    ...parts.flatMap((p) => [entityToDoc(p, agg, ctx), "", ""]),
    ...parts.flatMap((p) => [entityFromDoc(p, false, agg, ctx), "", ""]),
  );

  return lines(
    `"""${agg.name} embedded repository (shape: embedded).  Auto-generated."""`,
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

function hydrateMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  const row = schemaRow(rowClassName(agg.name));
  const kwargs: string[] = [`id=${pyIdType(agg.name)}(row.id)`];
  for (const f of agg.fields) {
    if (isValueCollectionField(f)) continue;
    if (isRefCollectionType(f.type)) {
      const target = refTarget(f);
      kwargs.push(
        `${N.binding(f.name)}=[${pyIdType(target)}(${PY.cast}(str, __item)) for __item in ${PY.cast}(list[object], row.${N.prop(f.name)})]`,
      );
      continue;
    }
    kwargs.push(`${N.binding(f.name)}=${hydrateField("row", f, ctx)}`);
  }
  for (const c of agg.contains) {
    const fromDoc = `_${N.stem(c.partName)}_from_doc`;
    kwargs.push(
      c.collection
        ? `${N.binding(c.name)}=[${fromDoc}(__item) for __item in ${PY.cast}(list[object], row.${N.prop(c.name)})]`
        : `${N.binding(c.name)}=(None if row.${N.prop(c.name)} is None else ${fromDoc}(row.${N.prop(c.name)}))`,
    );
  }
  return lines(
    `    async def _hydrate(self, row: ${row}) -> ${aggRef(agg)}:`,
    `        return ${aggRef(agg)}._rehydrate(`,
    kwargs.map((k) => `            ${k},`),
    "        )",
  );
}

function saveMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  const row = schemaRow(rowClassName(agg.name));
  const self = instanceVar(agg);
  const pairs: Array<[string, string]> = [["id", `${self}.id`]];
  for (const f of agg.fields) {
    if (isValueCollectionField(f)) continue;
    if (isRefCollectionType(f.type)) {
      pairs.push([snake(f.name), `[str(__item) for __item in ${self}.${N.prop(f.name)}]`]);
      continue;
    }
    pairs.push(...persistField(self, f, ctx));
  }
  for (const c of agg.contains) {
    const toDoc = `_${N.stem(c.partName)}_to_doc`;
    pairs.push([
      snake(c.name),
      c.collection
        ? `[${toDoc}(__item) for __item in ${self}.${N.prop(c.name)}]`
        : `(None if ${self}.${N.prop(c.name)} is None else ${toDoc}(${self}.${N.prop(c.name)}))`,
    ]);
  }
  const versioned = rowVersionGuarded(agg);
  const takesToken = takesExpectedVersion(agg);
  const guarded = guardedWrites(agg, ctx).update;
  const out: string[] = [
    versioned || takesToken
      ? `    async def save(self, ${self}: ${aggRef(agg)}, expected_version: int | None = None) -> None:`
      : `    async def save(self, ${self}: ${aggRef(agg)}) -> None:`,
    // Reference admission runs first (ref-admission.ts).
    ...pyRefAdmissionLines(agg, ctx, self),
    // The save-time precondition guard locks and checks the stored row first.
    ...(guarded
      ? [`        await self._guard_update(${self}${takesToken ? ", expected_version" : ""})`]
      : []),
    "        __values = {",
    ...pairs.map(([k, v]) => `            "${k}": ${v},`),
    "        }",
  ];
  if (versioned) {
    // Guarded upsert (optimistic concurrency, default-on `versioned`): an
    // INSERT-conflict only overwrites when the stored `version` still equals
    // the caller's expected value, bumping it by one; a stale write matches no
    // row, so `RETURNING version` comes back empty → ConcurrencyError → 409.  A fresh
    // INSERT never conflicts, so create/seed writes are unaffected.
    const setEntries = pairs
      .map(([k]) => k)
      .filter((k) => k !== "id" && k !== ROW_VERSION_COLUMN)
      .map((k) => `"${k}": __values[${JSON.stringify(k)}]`);
    setEntries.push(`"${ROW_VERSION_COLUMN}": ${row}.${ROW_VERSION_COLUMN} + 1`);
    out.push(
      `        __expected = ${self}.${ROW_VERSION_COLUMN} if expected_version is None else expected_version`,
      "        __guarded = await self._session.execute(",
      `            ${R.insert}(${row})`,
      "            .values(**__values)",
      "            .on_conflict_do_update(",
      '                index_elements=["id"],',
      `                set_={${setEntries.join(", ")}},`,
      `                where=${row}.${ROW_VERSION_COLUMN} == __expected,`,
      "            )",
      ...pyGuardedSaveTail(row, self, pyConflictRaise(R.ConcurrencyError, agg.name, `${self}.id`)),
    );
  } else {
    out.push(
      "        await self._session.execute(",
      `            ${R.insert}(${row}).values(**__values).on_conflict_do_update(index_elements=["id"], set_=__values)`,
      "        )",
    );
  }
  out.push(
    "        await self._session.flush()",
    `        ${PY.log}("debug", "repository_save", aggregate=${JSON.stringify(agg.name)}, id=str(${self}.id))`,
  );
  if (ctx.events.length > 0) {
    out.push(`        for event in ${self}.pull_events():`);
    out.push("            await self._events.dispatch(event)");
  }
  return out.join("\n");
}

function refTarget(f: FieldIR): string {
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  if (isRefCollectionType(t)) return t.element.targetName;
  return "";
}
