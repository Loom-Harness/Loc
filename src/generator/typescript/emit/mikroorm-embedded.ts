// -------------------------------------------------------------------------
// Embedded-shape (`shape: embedded`, a single jsonb column) repository.
// Split out of mikroorm.ts by packet 2.6 (wave-2) — mechanical move, no
// logic change.
// -------------------------------------------------------------------------

import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import { hasSavePreconditions } from "../../../ir/plan/index.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import { codePointSortFields } from "../../../ir/plan/sort-order.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  RepositoryIR,
} from "../../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import { directParentName } from "../../../ir/util/containment-parent.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import { sortableFields } from "../../../ir/util/sortable-fields.js";
import { isValueCollectionType } from "../../../ir/util/value-collections.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { FIND_ABSENT_DETAIL } from "../../../util/repository-contract.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { tsImportSlot } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { aggregateModule, authModule, barrel, NODE_MODULES, obsModule } from "../layout.js";
import { ownHandle } from "../own-handle.js";
import { findParamBindings, pagedEnvelopeLiteral, pagedLocalNames } from "../paged-locals.js";
import { synthProjectionFinds } from "../projection-finds.js";
import { renderTsType } from "../render-expr.js";
import {
  aggregateRetrievals,
  deserializeField,
  docType,
  docTypeAlias,
  entityFromDocFn,
  entityToDocFn,
  serializeField,
} from "../repository-document-builder.js";
import { hydrateRootExpr } from "../repository-find-builder.js";
import { deletesByRowVersion } from "../repository-guarded-write.js";
import { repoPortImportSlot, repoPortRef } from "../repository-port-builder.js";
import { projectFieldEntries } from "../repository-save-builder.js";
import { toWireMaskedMethod, toWireMethod } from "../repository-wire-builder.js";
import { inRowTenant } from "../row-tenant.js";
import { expectedParam } from "../save-precondition-repo.js";
import {
  applySavedVersion,
  rowGone,
  rowSaved,
  savedVersionDecl,
  savedVersionOnInsert,
  savedVersionOnUpdate,
} from "../saved-version.js";
import { refsTsSymbol, T, TT } from "../ts-symbols.js";
import {
  aggregateIsAudited,
  hasUpdateOnlyStamps,
  stampImportLine,
  stampInsertCall,
  stampUpdateCall,
  stampUpsertCall,
} from "./audit-stamp.js";
import { mikroSaveTxLines } from "./mikroorm-config.js";
import { rowClassOf } from "./mikroorm-entities.js";
import { AMBIENT_PRINCIPAL, mikroFilterOrRefuse, mikroGetByIdLines } from "./mikroorm-filter.js";
import {
  mikroPreconditionDeleteMethod,
  mikroPreconditionGuardedWrite,
  mikroRowVersionDeleteMethod,
} from "./mikroorm-guarded-write.js";
import { mikroRetrievalMethod, valueCollFieldsOf } from "./mikroorm-relational.js";
import { mikroFilterOption } from "./mikroorm-schema-filters.js";
import {
  maskUserImport,
  mikroClientSortEntry,
  mikroClientSortTieBreak,
  mikroFindOneOptions,
  rowRef,
  usesRawFragment,
} from "./mikroorm-shared.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// Embedded-shape (`shape: embedded`) MikroORM repository.  The queryable
// middle of the saving-shape spectrum: the aggregate ROOT stays real columns
// (hydrated/saved like the relational path), while each CONTAINMENT folds into
// one jsonb column — (de)serialised through the shared `<part>ToDoc` /
// `<part>FromDoc` helpers the document repository uses.  No child tables.
// ---------------------------------------------------------------------------

/** Per-containment local-const decls that materialise the jsonb columns into
 *  part instances, named `<c.name>` so `hydrateRootExpr`'s bare-name refs
 *  resolve.  Also materialises each `Id[]` reference collection from its folded
 *  jsonb id-string array (re-branded to the target id), the embedded analogue of
 *  the relational pivot-table load and the mirror of the drizzle embedded
 *  `hydrateLocals` ref-collection branch. */

function embeddedHydrateLocals(
  agg: EnrichedAggregateIR,
  rowVar: string,
  indent: string,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const out: string[] = [];
  for (const f of agg.fields) {
    if (!isRefCollectionType(f.type)) continue;
    const target = f.type.element.targetName;
    out.push(
      `${indent}const ${f.name} = ((${rowVar}.${f.name} ?? []) as string[]).map((s) => ${T.Ids}.${target}Id(s));`,
    );
  }
  // Value-object collections (`<VO>[]`) fold onto an inline jsonb column, so
  // deserialise each into its `<field>` local (the embedded analogue of the
  // relational `valueCollRowDeclLines`).
  for (const f of valueCollFieldsOf(agg)) {
    out.push(`${indent}const ${f.name} = ${deserializeField(f.type, `${rowVar}.${f.name}`, ctx)};`);
  }
  for (const c of agg.contains) {
    const fromDoc = `${N.stem(c.partName)}FromDoc`;
    if (c.collection)
      out.push(
        `${indent}const ${c.name} = ((${rowVar}.${c.name} ?? []) as ${docType(c.partName)}[]).map((x) => ${fromDoc}(x));`,
      );
    else if (c.optional)
      out.push(
        `${indent}const ${c.name} = ${rowVar}.${c.name} == null ? null : ${fromDoc}(${rowVar}.${c.name} as ${docType(c.partName)});`,
      );
    else
      out.push(
        `${indent}const ${c.name} = ${fromDoc}(${rowVar}.${c.name} as ${docType(c.partName)});`,
      );
  }
  return out;
}

export function renderMikroEmbeddedRepository(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  /** What the save checks before anything else (`attachCheckLines`). */
  attach: readonly string[] = [],
): string {
  const row = rowRef(rowClassOf(agg.name));
  const idVar = `${TT.Ids}.${agg.name}Id`;
  const pool = ctx.aggregates;
  /** `<where>[, <options>]` — the call tail of a read. */
  const readArgs = (where: string, options: string | null): string =>
    options ? `${where}, ${options}` : where;
  const scalarFields = agg.fields.filter(
    (f) => !isRefCollectionType(f.type) && !isValueCollectionType(f.type),
  );

  // Root save row: id + scalar column projection + one jsonb id-string array
  // per `Id[]` reference collection (folded onto the root, no pivot table) +
  // one jsonb array per value-object collection (serialised through the shared
  // `serializeField`) + one jsonb entry per containment (via `<part>ToDoc`).
  const rootEntries: string[] = ["id: aggregate.id as string"];
  for (const f of scalarFields)
    for (const e of projectFieldEntries(f, "aggregate", ctx))
      rootEntries.push(`${e.fieldName}: ${e.expr}`);
  for (const f of agg.fields)
    if (isRefCollectionType(f.type))
      rootEntries.push(`${f.name}: aggregate.${N.prop(f.name)}.map((x) => x as string)`);
  for (const f of valueCollFieldsOf(agg))
    rootEntries.push(`${f.name}: ${serializeField(f.type, `aggregate.${N.prop(f.name)}`, ctx)}`);
  for (const c of agg.contains) {
    const toDoc = `${N.stem(c.partName)}ToDoc`;
    if (c.collection)
      rootEntries.push(`${c.name}: aggregate.${N.prop(c.name)}.map((e) => ${toDoc}(e))`);
    else if (c.optional)
      rootEntries.push(
        `${c.name}: aggregate.${N.prop(c.name)} == null ? null : ${toDoc}(aggregate.${N.prop(c.name)})`,
      );
    else rootEntries.push(`${c.name}: ${toDoc}(aggregate.${N.prop(c.name)}!)`);
  }
  const rootRow = `{ ${rootEntries.join(", ")} }`;

  const audited = aggregateIsAudited(agg);
  const upsertCall = audited
    ? [
        ...(hasUpdateOnlyStamps(agg)
          ? [
              `    const existed = (await em.count(${row}, { id: aggregate.id as string }, { filters: false })) > 0;`,
            ]
          : []),
        `    await em.upsert(${row}, ${stampUpsertCall(agg, "rootRow", "existed")});`,
      ].join("\n")
    : `    await em.upsert(${row}, rootRow);`;

  // Versioned optimistic-concurrency save (M-T3.4, default-on via `crud`) —
  // the embedded analogue of the relational `versionedSaveLines` and the drizzle
  // embedded builder's guarded write.  `rootEntries` already carries `version:
  // aggregate.version` (a projected field); the guarded path drops it and stamps
  // the CAS value itself (1 on insert, expected + 1 on the update).  A
  // non-versioned embedded aggregate keeps the byte-identical bare upsert.
  const versioned = rowVersionGuarded(agg);
  const rootEntriesNoVersion = rootEntries.filter((e) => !e.startsWith(`${ROW_VERSION_FIELD}:`));
  const rootRowInsert = `{ ${rootEntriesNoVersion.join(", ")}, ${ROW_VERSION_FIELD}: 1 }`;
  const rootRowUpdate = `{ ${rootEntriesNoVersion.join(", ")}, ${ROW_VERSION_FIELD}: expected + 1 }`;
  const insertValues = audited ? stampInsertCall(agg, rootRowInsert) : rootRowInsert;
  const updateSet = audited ? stampUpdateCall(agg, rootRowUpdate) : rootRowUpdate;
  const versionedSaveLines = [
    `    const expected = expectedVersion ?? aggregate.${ROW_VERSION_FIELD};`,
    // The save's statements are scoped by id (and version) alone: they bypass
    // the read scope, so a loaded-`ignoring` aggregate stays savable and a
    // soft-deleted row is still found as existing.
    `    const existing = await em.findOne(${row}, { id: aggregate.id as string }, { filters: false });`,
    `    if (existing === null && !${T.isStored}(aggregate)) {`,
    `      await em.insert(${row}, ${insertValues});`,
    savedVersionOnInsert("      "),
    `    } else {`,
    `      const affected = await em.nativeUpdate(${row}, { id: aggregate.id as string, ${ROW_VERSION_FIELD}: expected }, ${updateSet}, { filters: false });`,
    `      if (affected === 0) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
    savedVersionOnUpdate("      "),
    `    }`,
  ];

  // Save-time preconditions own the write of an aggregate that declares any
  // (the plan fact, `ir/plan/save-preconditions.ts`); the name-gated `versioned`
  // guard above steps aside on it.
  const guarded = hasSavePreconditions(agg);
  const guardedSaveLines = guarded
    ? [
        `    const rootRow = ${rootRow};`,
        ...mikroPreconditionGuardedWrite(agg, {
          row,
          tableRow: row,
          insertValues: audited ? stampInsertCall(agg, "rootRow") : "rootRow",
          updateSet: audited ? stampUpdateCall(agg, "rootRow") : "rootRow",
        }),
      ]
    : [];

  const dbg = (find: string, rowsExpr: string) =>
    `    requestLog().debug({ event: "find_executed", aggregate: "${agg.name}", find: "${find}", rows: ${rowsExpr} });`;

  const findMethods = [...(repo?.finds ?? []), ...synthProjectionFinds(agg.name, ctx)].map((f) => {
    const name = lowerFirst(f.name);
    const paged = pagedReturn(f.returnType);
    const isList = f.returnType.kind === "array";
    // A find whose own `where` names `currentUser` gains a trailing
    // `currentUser: User` parameter — the same contract the drizzle repository
    // has, and the one every call site already assumes: the Hono route emits
    // `repo.<find>(…, currentUser)` whenever `findUsesCurrentUser` is true, so a
    // method that omitted the parameter was called with one argument too many
    // (TS2554 in the GENERATED project, which this toolchain's own `tsc` cannot
    // see).  That mismatch — not any missing accessor — is what
    // `MIKROORM_SUBSET` was really describing when it refused the shape.
    const usesUser = findUsesCurrentUser(f);
    const baseParams = f.params.map((p) => `${N.binding(p.name)}: ${renderTsType(p.type)}`);
    const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(", ");
    // The aggregate's scope applies by itself (schema filters); this read's
    // `ignoring` clause switches off the named ones.
    const ignoring = mikroFilterOption(agg, pool, {
      bypassAll: f.bypassAll,
      bypassCaps: f.bypassCaps,
    });
    // The find's OWN predicate reads the declared `currentUser` parameter; the
    // schema filters keep the ambient accessor, because they ride reads that
    // have no such parameter.  A clause-less find still filters — by its
    // implicit key match.
    const own = f.filter;
    const filter = own
      ? mikroFilterOrRefuse(
          own,
          usesUser ? "currentUser" : AMBIENT_PRINCIPAL,
          agg.associations,
          pool,
        )
      : "{}";
    if (paged) {
      const pagedParams = [
        ...baseParams,
        "page: number",
        "pageSize: number",
        "sort: string",
        "dir: string",
        ...(usesUser ? [`currentUser: ${TT.User}`] : []),
      ].join(", ");
      const sortable = sortableFields(agg)
        .map((s) => JSON.stringify(s))
        .join(", ");
      // The paged-only locals step aside for a same-named find param.
      const L = pagedLocalNames(
        ["sortable", "sortField", "orderBy", "total", "totalPages", "items"] as const,
        findParamBindings(f.params),
      );
      return lines(
        `  async ${name}(${pagedParams}): Promise<{ items: ${agg.name}[]; page: number; pageSize: number; total: number; totalPages: number }> {`,
        `    const em = this.em.fork({ keepTransactionContext: true });`,
        // `globalThis.Set`: a model type named `Set` is imported into this module.
        `    const ${L.sortable} = new globalThis.Set<string>([${sortable}]);`,
        `    const ${L.sortField} = ${L.sortable}.has(sort) ? sort : "id";`,
        `    const ${L.orderBy}: Record<string, "asc" | "desc">[] = [${mikroClientSortEntry(L.sortField, sortableFields(agg), codePointSortFields(agg.fields))}, ${mikroClientSortTieBreak()}];`,
        `    const ${L.total} = await em.count(${row}, ${readArgs(filter, ignoring ? `{ ${ignoring} }` : null)});`,
        `    const ${L.totalPages} = pageSize > 0 ? Math.ceil(${L.total} / pageSize) : 0;`,
        `    const rows = await em.find(${row}, ${filter}, { limit: pageSize, offset: (page - 1) * pageSize, ${L.orderBy === "orderBy" ? "orderBy" : `orderBy: ${L.orderBy}`}${ignoring ? `, ${ignoring}` : ""} });`,
        dbg(f.name, "rows.length"),
        `    const ${L.items} = rows.map((row) => {`,
        ...embeddedHydrateLocals(agg, "row", "      ", ctx),
        `      return ${hydrateRootExpr(agg, "row", ctx)};`,
        `    });`,
        `    return ${pagedEnvelopeLiteral(L)};`,
        `  }`,
      );
    }
    if (isList) {
      return lines(
        `  async ${name}(${params}): Promise<${agg.name}[]> {`,
        `    const em = this.em.fork({ keepTransactionContext: true });`,
        `    const rows = await em.find(${row}, ${readArgs(filter, ignoring ? `{ ${ignoring} }` : null)});`,
        dbg(f.name, "rows.length"),
        `    return rows.map((row) => {`,
        ...embeddedHydrateLocals(agg, "row", "      ", ctx),
        `      return ${hydrateRootExpr(agg, "row", ctx)};`,
        `    });`,
        `  }`,
      );
    }
    // A must-exist read (`T`) answers the find-absence 404 on a miss, as the
    // drizzle path does; only a `T?` read answers null.
    const optional = f.returnType.kind === "optional" || f.returnType.kind === "union";
    return lines(
      `  async ${name}(${params}): Promise<${optional ? `${agg.name} | null` : agg.name}> {`,
      `    const em = this.em.fork({ keepTransactionContext: true });`,
      `    const row = await em.findOne(${row}, ${readArgs(filter, mikroFindOneOptions(f, ignoring))});`,
      optional
        ? `    if (row === null) return null;`
        : `    if (row === null) throw new ${T.AggregateNotFoundError}(${JSON.stringify(FIND_ABSENT_DETAIL)});`,
      ...embeddedHydrateLocals(agg, "row", "    ", ctx),
      `    return ${hydrateRootExpr(agg, "row", ctx)};`,
      `  }`,
    );
  });

  // Criterion reads (`Repo.all(C(…))` / `Repo.find(C(…))`) call
  // `run<Retrieval>` whatever the saving shape.  The root scalars are real
  // columns, so the relational query applies; only the hydrate is per row.
  const runMethods = aggregateRetrievals(agg, ctx).map((r) =>
    mikroRetrievalMethod(
      agg,
      ctx,
      r,
      row,
      ({ rows }) => [
        `    return ${rows}.map((row) => {`,
        ...embeddedHydrateLocals(agg, "row", "      ", ctx),
        `      return ${hydrateRootExpr(agg, "row", ctx)};`,
        `    });`,
      ],
      mikroFilterOption(agg, pool, { bypassAll: r.bypassAll, bypassCaps: r.bypassCaps }),
      pool,
    ),
  );

  const deleteMethod = canonicalDestroy(agg)
    ? guarded
      ? lines(...mikroPreconditionDeleteMethod(agg, { idType: idVar, row, cleanup: [] }))
      : deletesByRowVersion(agg)
        ? lines(...mikroRowVersionDeleteMethod(agg, { idType: idVar, row, cleanup: [] }))
        : lines(
            `  async delete(id: ${idVar}): Promise<void> {`,
            `    await this.em.fork({ keepTransactionContext: true }).nativeDelete(${row}, { id: id as string }, { filters: false });`,
            `  }`,
          )
    : "";

  const body = lines(
    `export class ${agg.name}Repository implements ${repoPortRef(agg.name)} {`,
    `  private readonly em: ${TT.EntityManager};`,
    `  private readonly events: ${TT.DomainEventDispatcher};`,
    `  constructor(`,
    `    em: ${TT.EntityManager},`,
    `    events: ${TT.DomainEventDispatcher},`,
    `  ) {`,
    `    this.em = ${ownHandle(database, "em")};`,
    `    this.events = events;`,
    `  }`,
    "",
    `  async findById(id: ${idVar}): Promise<${agg.name} | null> {`,
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const row = await em.findOne(${row}, { id: id as string });`,
    `    if (row === null) {`,
    `      requestLog().debug({ event: "aggregate_loaded", aggregate: "${agg.name}", id: id as string, found: false });`,
    `      return null;`,
    `    }`,
    ...embeddedHydrateLocals(agg, "row", "    ", ctx),
    `    const loaded = ${hydrateRootExpr(agg, "row", ctx)};`,
    `    requestLog().debug({ event: "aggregate_loaded", aggregate: "${agg.name}", id: id as string, found: true });`,
    `    return loaded;`,
    `  }`,
    "",
    ...mikroGetByIdLines(agg, idVar, row, ctx.aggregates),
    "",
    `  async findManyByIds(ids: ${idVar}[]): Promise<${agg.name}[]> {`,
    `    if (ids.length === 0) return [];`,
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const rows = await em.find(${row}, { id: { $in: ids as string[] } });`,
    `    return rows.map((row) => {`,
    ...embeddedHydrateLocals(agg, "row", "      ", ctx),
    `      return ${hydrateRootExpr(agg, "row", ctx)};`,
    `    });`,
    `  }`,
    "",
    // The unbounded list read an explicit list handler calls: every row, under
    // the entity's read filters.
    `  async findAll(): Promise<${agg.name}[]> {`,
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const rows = await em.find(${row}, {}, { orderBy: { id: "ASC" } });`,
    `    return rows.map((row) => {`,
    ...embeddedHydrateLocals(agg, "row", "      ", ctx),
    `      return ${hydrateRootExpr(agg, "row", ctx)};`,
    `    });`,
    `  }`,
    "",
    guarded
      ? `  async save(aggregate: ${agg.name}${expectedParam(agg)}): Promise<void> {`
      : versioned
        ? `  async save(aggregate: ${agg.name}, expectedVersion?: number): Promise<void> {`
        : `  async save(aggregate: ${agg.name}): Promise<void> {`,
    ...attach,
    versioned && savedVersionDecl("    "),
    ...mikroSaveTxLines(
      guarded
        ? guardedSaveLines
        : versioned
          ? versionedSaveLines
          : [
              `    const rootRow = ${rootRow};`,
              `    if (${T.isStored}(aggregate)) {`,
              `      const affected = await em.nativeUpdate(${row}, { id: aggregate.id as string }, ${audited ? stampUpdateCall(agg, "rootRow") : "rootRow"}, { filters: false });`,
              rowGone("      ", "affected === 0", agg.name),
              `    } else {`,
              ...upsertCall.split("\n").map((l) => `  ${l}`),
              `    }`,
            ],
    ),
    versioned && applySavedVersion("    "),
    rowSaved("    "),
    `    requestLog().debug({ event: "repository_save", aggregate: "${agg.name}", id: aggregate.id as string });`,
    "",
    `    for (const event of aggregate.pullEvents()) {`,
    `      requestLog().info({ event: "event_dispatched", event_type: (event as { type: string }).type, aggregate: "${agg.name}", id: aggregate.id as string });`,
    `      await ${inRowTenant(agg, "this.events.dispatch(event)")};`,
    `    }`,
    `  }`,
    deleteMethod ? "" : null,
    deleteMethod || null,
    ...findMethods.flatMap((m) => ["", m]),
    ...runMethods.flatMap((m) => ["", m]),
    "",
    toWireMethod(agg, ctx),
    // Response-boundary read masking (`mask unless`) — the SAME sibling
    // serializer the drizzle repository emits (`repository-builder.ts`).  The
    // route handlers call `repo.toWireMasked(row, currentUser)` unconditionally
    // for a masked aggregate, on BOTH persistence adapters, so a mikroorm
    // repository that emitted only `toWire` shipped a call to a method that did
    // not exist: TypeError → 500 on every read of a masked aggregate, which is
    // the crash-shaped failure of the one feature whose quiet failure is a leak.
    // Invisible until `field-mask` got its first runtime caller (#2468).
    // Mask-free aggregates emit nothing here and stay byte-identical.
    ...(aggregateWireMasked(agg) ? ["", toWireMaskedMethod(agg, ctx.payloads)] : []),
    `}`,
    "",
    // Containment (de)serialisers — parts only; the root uses columns.
    ...agg.parts.flatMap((p) => [docTypeAlias(p, false, agg.name, ctx), ""]),
    ...agg.parts.flatMap((p) => [entityToDocFn(p, ctx), ""]),
    ...agg.parts.flatMap((p) => [
      entityFromDocFn(p, false, directParentName(agg, p.name, agg.name), ctx),
      "",
    ]),
  );

  const bodyScan = blankTsLiterals(body);
  const candidates = [
    ...valueObjectPool(ctx).map((v) => v.name),
    ...enumPool(ctx).map((e) => e.name),
  ];
  const referenced = candidates.filter((n) => new RegExp(`\\b${n}\\b`).test(bodyScan));
  const isValueUsed = (n: string): boolean =>
    new RegExp(`new\\s+${n}\\(|\\b${n}\\.\\w`).test(bodyScan);
  let voImportLine: string | false = false;
  if (referenced.length > 0) {
    const anyValue = referenced.some(isValueUsed);
    voImportLine = anyValue
      ? `import { ${referenced.map((n) => (isValueUsed(n) ? n : `type ${n}`)).join(", ")} } from "${barrel("value-objects")}";`
      : `import type { ${referenced.join(", ")} } from "${barrel("value-objects")}";`;
  }
  const usesDecimal = refsTsSymbol(bodyScan, "Decimal");
  const usesPrincipal = /\brequireCurrentUser\(/.test(bodyScan);
  const usesRaw = usesRawFragment(bodyScan);

  return (
    lines(
      "// Auto-generated.  Do not edit by hand.",
      usesDecimal && `import Decimal from "decimal.js";`,
      repoPortImportSlot(),
      usesPrincipal && `import { requireCurrentUser } from "${authModule("middleware")}";`,
      usesRaw && `import { raw } from "@mikro-orm/core";`,
      tsImportSlot(barrel("entities")),
      maskUserImport(agg, repo),
      audited && stampImportLine(agg, { update: true }),
      `import { ${[agg.name, ...agg.parts.map((p) => p.name)].join(", ")} } from "${aggregateModule(agg.name)}";`,
      voImportLine,
      `import * as Ids from "${barrel("ids")}";`,
      tsImportSlot(NODE_MODULES.errors, { order: ["AggregateNotFoundError", "ConcurrencyError"] }),
      `import type { DomainEventDispatcher } from "${barrel("events")}";`,
      `import { requestLog } from "${obsModule("als")}";`,
      "",
      body,
      "",
    ) + "\n"
  );
}
