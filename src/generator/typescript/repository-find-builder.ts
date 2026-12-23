// Repository find builder — read-side methods (findById / findManyByIds /
// findQueryMethod / runMethod) plus their structural helpers (TPH-aware
// table/kind scoping, containment bulk-loads, where-clause assembly).
//
// Cleanly separated from save: per the dependency audit, the hydrate
// family is only ever called from find paths, and projectXxx is only ever
// called from save paths.  This file owns the find half; the two leaves it
// builds on live alongside it:
//
//   - repository-find-hydrate.ts   — row → domain `_rehydrate(...)`
//   - repository-find-predicate.ts — `where` → Drizzle + capability filters
//
// Those leaves' externally-consumed symbols are re-exported below so this
// module stays the single import surface the sibling repository builders
// already reference.

import { hasIgnoring } from "../../ir/plan/row-scope.js";
import { codePointSortFields } from "../../ir/plan/sort-order.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  BoundedContextIR,
  ContainmentIR,
  CriterionIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EntityPartIR,
  FindIR,
  RetrievalIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, findUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { defaultSortOrder, sortableFields } from "../../ir/util/sortable-fields.js";
import { valueCollectionsFor } from "../../ir/util/value-collections.js";
import { FIND_ABSENT_DETAIL } from "../../ir/util/wire-policy.js";
import { indent, lines } from "../../util/code-builder.js";
import { plural } from "../../util/naming.js";
import { refuseOutOfVocabulary } from "../_expr/target.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { findParamBindings, pagedEnvelopeLiteral, pagedLocalNames } from "./paged-locals.js";
import { associationMapLines, associationsOf } from "./repository-associations-builder.js";
import {
  hydrateEntityExpr,
  hydrateRootExpr,
  hydrateRootForFindAllExpr,
  partValueCollectionMap,
  valueCollectionElementExpr,
} from "./repository-find-hydrate.js";
import {
  combinePredicate,
  contextFilterPredicate,
  criterionFnName,
  drizzleClientSortColumns,
  drizzleClientSortTieBreak,
  drizzleKindPredicate,
  drizzleOrderBy,
  drizzleOrderTerms,
  type FilterBypass,
  lowerToDrizzle,
  reifiableCriterion,
  renderCriterionArg,
  repoTableName,
} from "./repository-find-predicate.js";
import { T, TT } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** The capability-filter predicate to AND into one read.  When the read
 *  carries an `ignoring` clause (`bypassAll` / `bypassCaps`), recompute the
 *  conjunction with the named capability origins dropped — otherwise reuse the
 *  repo-wide `filterPred` the caller already lowered.  The dropped predicate's
 *  Drizzle ops are a subset of the always-collected superset, so a throwaway
 *  ops set is fine here (the import narrower keys off the emitted body).
 *
 *  Exported because the EMBEDDED repository builder needs the identical rule:
 *  it computes one repo-wide `filterPred` and used to hand that to every find,
 *  so `find … ignoring softDeletable` on a `shape: embedded` aggregate kept
 *  the bypassed conjunct in its `where` (M-T6.51, the relational-column twin
 *  of the document defect). */
export function readFilterPred(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  filterPred: string | null,
  bypass: FilterBypass | undefined,
): string | null {
  if (!hasIgnoring(bypass)) return filterPred;
  return contextFilterPredicate(agg, ctx, bypass);
}

// Re-export the leaf modules' externally-consumed surface so the sibling
// repository builders (and the queryable-subset-parity test) keep importing
// from "./repository-find-builder.js" unchanged.
export { hydrateConcreteFromSharedRow, hydrateRootExpr } from "./repository-find-hydrate.js";
export {
  contextFilterPredicate,
  lowerToDrizzle,
  // The table a repository reads `agg` from.  Defined beside the predicate
  // lowerer (which derives it itself) and re-exported here so the sibling
  // builders keep importing it from this module.
  repoTableName,
} from "./repository-find-predicate.js";

// ---------------------------------------------------------------------------
// Reified criteria (Hono).  A `retrieval`/`find` whose `where` is exactly a
// named criterion consumes a module-level predicate function — the functional
// analog of .NET's `Criterion<T>`.  Provenance is `criterionRef` (set by
// lowering); the function body is the criterion's own predicate lowered to
// Drizzle.  Behaviour-identical to the inline form (so conformance parity
// holds) — composition is just function calls.
// ---------------------------------------------------------------------------

// criterionFnName / reifiableCriterion / renderCriterionArg moved to
// repository-find-predicate.ts (the lower layer — the capability-filter
// predicate builder reifies through them too); re-exported here so the
// existing import sites (repository-builder.ts) keep working.
export { criterionFnName, reifiableCriterion, renderCriterionArg };

/** `const <name>Criterion = (params) => <drizzle predicate>;` — the criterion's
 *  own body (its parameters in scope), lowered against the candidate table.
 *
 *  The fn is module-level, so a `currentUser.<field>` reference (a tenancy
 *  criterion used by a find/retrieval) has no `currentUser` in scope — binding
 *  it to the bare name emits an unbound reference that fails `tsc`. Resolve it
 *  through the ambient `requireCurrentUser()` accessor instead — the same one
 *  the capability-`filter` query-face uses — so the backend has one principal
 *  source and the fn compiles (the Drizzle analogue of the .NET reified spec
 *  reading `RequestContext.Current!.CurrentUser!`). */
export function renderCriterionFn(
  c: CriterionIR,
  tableName: string,
  ctx: EnrichedBoundedContextIR,
): string {
  const lowered =
    lowerToDrizzle(
      c.body,
      tableName,
      ctx,
      exprUsesCurrentUser(c.body) ? { principalAccessor: "requireCurrentUser()" } : undefined,
    ) ?? refuseOutOfVocabulary("drizzle-predicate", `body of criterion '${c.name}'`);
  const params = c.params.map((p) => `${N.binding(p.name)}: ${tsTypeForReturn(p.type)}`).join(", ");
  return `const ${criterionFnName(c.name)} = (${params}) => ${lowered.expr};`;
}

/** A `kind` discriminator predicate scoping a query to this concrete's rows in
 *  the shared TPH table, or null when `agg` is not a TPH concrete.
 *
 *  Exported because the WRITE paths need the same predicate: a concrete's
 *  `delete` and `save` are handed raw ids (the polymorphic reader launders a
 *  base id into every concrete's branded id by design), so without it
 *  `carRepo.delete(truckId)` deletes the truck and `carRepo.save(x)` on a
 *  truck's id takes the UPDATE branch and rewrites that row's `kind`. */
export function kindPredicate(agg: EnrichedAggregateIR, ctx: BoundedContextIR): string | null {
  return drizzleKindPredicate(agg, ctx);
}

/** Combine an id/param filter with the optional `kind` predicate. */
export function withKind(filter: string, kindPred: string | null): string {
  return kindPred ? `and(${filter}, ${kindPred})` : filter;
}

/** `agg`'s `contains` children paired with their resolved entity part,
 *  dropping any containment whose part can't be found (defensive — the
 *  IR guarantees they exist).  Both array-returning read paths derive
 *  this set identically before bulk-loading. */
function eagerContainsOf(agg: EnrichedAggregateIR): { c: ContainmentIR; part: EntityPartIR }[] {
  return agg.contains
    .map((c) => ({ c, part: agg.parts.find((p) => p.name === c.partName) }))
    .filter((x): x is { c: ContainmentIR; part: EntityPartIR } => !!x.part);
}

/** Bulk-load every containment (collection + singular) into a per-parent
 *  `Map` keyed off the already-loaded `rootIds`, emitted at 4-space
 *  indent against `this.db`.  Shared verbatim by the two array-returning
 *  read paths (`findManyByIds` and the array-returning `find`); a
 *  collection accumulates into a `T[]` list, a singular is first-row-wins
 *  into a single `T`. */
function bulkLoadContainmentLines(
  eagerContains: { c: ContainmentIR; part: EntityPartIR }[],
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  ids = "rootIds",
): string[] {
  return eagerContains.flatMap(({ c, part }) => {
    const childTable = N.stem(plural(part.name));
    const head = `    const ${c.name}Rows = await this.db.select().from(schema.${childTable}).where(inArray(schema.${childTable}.parentId, ${ids}));`;
    // Load this part's OWN nested containments first (keyed by its row ids) so
    // the hydrate below can reference their `<name>ByParent` maps.  Empty for a
    // leaf part → byte-identical single-level output.
    const nested = nestedContainLoads(part, `${c.name}Rows`, "this.db", "    ", agg, ctx);
    if (c.collection) {
      return [
        head,
        ...nested,
        `    const ${c.name}ByParent = new Map<string, ${part.name}[]>();`,
        `    for (const r of ${c.name}Rows) {`,
        `      const list = ${c.name}ByParent.get(r.parentId) ?? [];`,
        `      list.push(${hydrateEntityExpr(part, "r", agg, ctx)});`,
        `      ${c.name}ByParent.set(r.parentId, list);`,
        `    }`,
      ];
    }
    // Singular containment: at most one row per parent (DB doesn't
    // enforce that, but the aggregate boundary does).  First-row-wins
    // on duplicates.
    return [
      head,
      ...nested,
      `    const ${c.name}ByParent = new Map<string, ${part.name}>();`,
      `    for (const r of ${c.name}Rows) {`,
      `      if (${c.name}ByParent.has(r.parentId)) continue;`,
      `      ${c.name}ByParent.set(r.parentId, ${hydrateEntityExpr(part, "r", agg, ctx)});`,
      `    }`,
    ];
  });
}

/** Load what a part's hydrate references, emitted BEFORE it: the part's own
 *  value-object collections (per-part-row maps), then — recursively — its
 *  nested containments into per-direct-parent `<name>ByParent` maps (keyed by
 *  the child row's id).  `rowsVar` is the part's already-loaded rows local;
 *  `dbExpr` the db handle (`tx` for findById, `this.db` for the array paths).
 *  Empty for a leaf part with no value-object collection. */
function nestedContainLoads(
  part: EntityPartIR,
  rowsVar: string,
  dbExpr: string,
  indent: string,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
): string[] {
  const ownValues = partValueCollectionLoads(part, rowsVar, dbExpr, indent, ctx);
  return [
    ...ownValues,
    ...part.contains.flatMap((nc) => {
      const ncPart = agg.parts.find((p) => p.name === nc.partName);
      if (!ncPart) return [];
      const ncTable = N.stem(plural(ncPart.name));
      const rowsLocal = `${nc.name}Rows`;
      const out = [
        `${indent}const ${rowsLocal} = await ${dbExpr}.select().from(schema.${ncTable}).where(inArray(schema.${ncTable}.parentId, ${rowsVar}.map((r) => r.id)));`,
        // Recurse deeper before grouping THIS level.
        ...nestedContainLoads(ncPart, rowsLocal, dbExpr, indent, agg, ctx),
      ];
      if (nc.collection) {
        out.push(
          `${indent}const ${nc.name}ByParent = new Map<string, ${ncPart.name}[]>();`,
          `${indent}for (const r of ${rowsLocal}) {`,
          `${indent}  const list = ${nc.name}ByParent.get(r.parentId) ?? [];`,
          `${indent}  list.push(${hydrateEntityExpr(ncPart, "r", agg, ctx)});`,
          `${indent}  ${nc.name}ByParent.set(r.parentId, list);`,
          `${indent}}`,
        );
      } else {
        out.push(
          `${indent}const ${nc.name}ByParent = new Map<string, ${ncPart.name}>();`,
          `${indent}for (const r of ${rowsLocal}) {`,
          `${indent}  if (${nc.name}ByParent.has(r.parentId)) continue;`,
          `${indent}  ${nc.name}ByParent.set(r.parentId, ${hydrateEntityExpr(ncPart, "r", agg, ctx)});`,
          `${indent}}`,
        );
      }
      return out;
    }),
  ];
}

/** Load a part's OWN value-object collections from their id-less child tables
 *  into per-part-row maps (`partValueCollectionMap`), ordered, keyed by the
 *  part rows in `rowsVar` — emitted before the part hydrate that reads them. */
function partValueCollectionLoads(
  part: EntityPartIR,
  rowsVar: string,
  dbExpr: string,
  indent: string,
  ctx: BoundedContextIR,
): string[] {
  return valueCollectionsFor(part).flatMap((vc) => {
    const field = part.fields.find((f) => f.name === vc.fieldName);
    if (!field) return [];
    const map = partValueCollectionMap(part, field);
    const rows = `${vc.tableConst}Rows`;
    return [
      `${indent}const ${rows} = await ${dbExpr}.select().from(schema.${vc.tableConst}).where(inArray(schema.${vc.tableConst}.parentId, ${rowsVar}.map((r) => r.id))).orderBy(schema.${vc.tableConst}.ordinal);`,
      `${indent}const ${map} = new Map<string, ${vc.voName}[]>();`,
      `${indent}for (const r of ${rows}) {`,
      `${indent}  const list = ${map}.get(r.parentId) ?? [];`,
      `${indent}  list.push(${valueCollectionElementExpr(vc, "r", ctx)});`,
      `${indent}  ${map}.set(r.parentId, list);`,
      `${indent}}`,
    ];
  });
}

/** Single-row read path (findById, inside the `tx` callback): load each
 *  value-object collection by the owner id, ordered, into a `const
 *  <field>` the root `_create` references by shorthand. */
function valueCollectionLoadLinesById(agg: EnrichedAggregateIR, ctx: BoundedContextIR): string[] {
  return valueCollectionsFor(agg).flatMap((vc) => [
    `      const ${vc.fieldName}Rows = await tx.select().from(schema.${vc.tableConst}).where(eq(schema.${vc.tableConst}.parentId, id)).orderBy(schema.${vc.tableConst}.ordinal);`,
    `      const ${vc.fieldName} = ${vc.fieldName}Rows.map((r) => ${valueCollectionElementExpr(vc, "r", ctx)});`,
  ]);
}

/** Array read path (findManyByIds / find*): bulk-load each value-object
 *  collection across `rootIds` into a per-parent `Map`, ordered. */
function bulkLoadValueCollectionLines(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  ids = "rootIds",
): string[] {
  return valueCollectionsFor(agg).flatMap((vc) => [
    `    const ${vc.fieldName}Rows = await this.db.select().from(schema.${vc.tableConst}).where(inArray(schema.${vc.tableConst}.parentId, ${ids})).orderBy(schema.${vc.tableConst}.ordinal);`,
    `    const ${vc.fieldName}ByParent = new Map<string, ${vc.voName}[]>();`,
    `    for (const r of ${vc.fieldName}Rows) {`,
    `      const list = ${vc.fieldName}ByParent.get(r.parentId) ?? [];`,
    `      list.push(${valueCollectionElementExpr(vc, "r", ctx)});`,
    `      ${vc.fieldName}ByParent.set(r.parentId, list);`,
    `    }`,
  ]);
}

/** The root rows a read selects, awaited.  With `actorTenant` (the audit store's,
 *  `src/ir/plan/audit-entry-actors.ts`) each row's actor is what the row's
 *  tenant may see, so no read of the repository holds the stored copy. */
function rootRowsOf(select: string, db: string, actorTenant: string | undefined): string {
  return actorTenant === undefined
    ? `await ${select}`
    : `await ${T.resolveRowActors}(${db}, await ${select}, (r) => r.${actorTenant})`;
}

export function findManyByIdsMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  filterPred: string | null = null,
  actorTenant?: string,
): string {
  const tableName = repoTableName(agg, ctx);
  // Compose the capability filter onto the TPH-aware id/kind base.
  const rootWhere = combinePredicate(`inArray(schema.${tableName}.id, ids)`, filterPred);
  // Bulk-load every containment (collections + singulars) into per-
  // parent maps; mirrors the array-return path of findQueryMethod.
  const eagerContains = eagerContainsOf(agg);
  const needsIdsLocal =
    eagerContains.length > 0 ||
    associationsOf(agg).length > 0 ||
    valueCollectionsFor(agg).length > 0;
  return lines(
    `  async findManyByIds(ids: ${TT.Ids}.${agg.name}Id[]): Promise<${agg.name}[]> {`,
    `    if (ids.length === 0) return [];`,
    `    const rootRows = ${rootRowsOf(`this.db.select().from(schema.${tableName}).where(${rootWhere}).orderBy(${drizzleOrderBy(tableName)})`, "this.db", actorTenant)};`,
    `    if (rootRows.length === 0) return [];`,
    needsIdsLocal && `    const rootIds = rootRows.map((r) => r.id);`,
    ...bulkLoadContainmentLines(eagerContains, agg, ctx),
    associationMapLines(agg, "this.db", "    "),
    ...bulkLoadValueCollectionLines(agg, ctx),
    `    return rootRows.map((root) => ${hydrateRootForFindAllExpr(agg, "root", ctx)});`,
    `  }`,
  );
}

export function findByIdMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  emitTrace = false,
  filterPred: string | null = null,
  actorTenant?: string,
): string {
  // Inner body of the `db.transaction(async (tx) => { … })` callback.
  // Built at 6-space indent so we can wrap it differently for --trace
  // (which needs an outer try/catch + tx_begin/commit/rollback logs)
  // without duplicating the body across both variants.
  const body = txCallbackBody(agg, ctx, filterPred, actorTenant);
  return lines(
    `  async findById(id: ${TT.Ids}.${agg.name}Id): Promise<${agg.name} | null> {`,
    emitTrace
      ? [
          // Trace-on: wrap the existing call in try/catch + the three
          // tx_* logs.  Body re-indented +2 so it sits inside the new
          // wrapper.
          `    ${renderHonoStoreLogCall("txBegin", `aggregate: "${agg.name}", id: id as string`)}`,
          `    try {`,
          `      const result = await this.db.transaction(async (tx) => {`,
          ...indent(2, body),
          `      });`,
          `      ${renderHonoStoreLogCall("txCommit", `aggregate: "${agg.name}", id: id as string`)}`,
          `      return result;`,
          `    } catch (txErr) {`,
          `      ${renderHonoStoreLogCall("txRollback", `aggregate: "${agg.name}", id: id as string, error: txErr instanceof Error ? txErr.message : String(txErr)`)}`,
          `      throw txErr;`,
          `    }`,
        ]
      : [`    return await this.db.transaction(async (tx) => {`, ...body, `    });`],
    `  }`,
  );
}

/** Inner body of the findById db.transaction callback at 6-space indent.
 *  Extracted so the trace-on variant can re-indent and wrap it with the
 *  outer try/catch + tx_* logs. */
function txCallbackBody(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  filterPred: string | null = null,
  actorTenant?: string,
): string[] {
  const tableName = repoTableName(agg, ctx);
  const rootWhere = combinePredicate(`eq(schema.${tableName}.id, id)`, filterPred);
  // Eager-load each `contains` child (collection or singular).
  const childLoads = agg.contains.flatMap((c): string[] => {
    const part = agg.parts.find((p) => p.name === c.partName);
    if (!part) return [];
    const childTable = N.stem(plural(part.name));
    // Nested containments of this part, loaded (keyed by its row ids) before
    // the hydrate references their `<name>ByParent` maps.  Empty for a leaf
    // part → byte-identical.
    const nested = nestedContainLoads(part, `${c.name}Rows`, "tx", "      ", agg, ctx);
    if (c.collection) {
      return [
        `      const ${c.name}Rows = await tx.select().from(schema.${childTable}).where(eq(schema.${childTable}.parentId, id));`,
        ...nested,
        `      const ${c.name} = ${c.name}Rows.map((r) => ${hydrateEntityExpr(part, "r", agg, ctx)});`,
      ];
    }
    return [
      `      const ${c.name}Rows = await tx.select().from(schema.${childTable}).where(eq(schema.${childTable}.parentId, id)).limit(1);`,
      ...nested,
      `      const ${c.name} = ${c.name}Rows.length > 0 ? ${hydrateEntityExpr(part, `${c.name}Rows[0]!`, agg, ctx)} : null;`,
    ];
  });
  // Load reference collections (`T id[]`) from their join tables.
  const assocLoads = associationsOf(agg).flatMap((assoc) => {
    const joinConst = joinTableConstName(assoc);
    const ownerCol = joinColumnName(assoc.ownerFk);
    const targetCol = joinColumnName(assoc.targetFk);
    return [
      `      const ${assoc.fieldName}Rows = await tx.select({ t: schema.${joinConst}.${targetCol} }).from(schema.${joinConst}).where(eq(schema.${joinConst}.${ownerCol}, id)).orderBy(schema.${joinConst}.${targetCol});`,
      `      const ${assoc.fieldName} = ${assoc.fieldName}Rows.map((r) => ${T.Ids}.${assoc.targetAgg}Id(r.t));`,
    ];
  });
  return [
    `      const rootRows = ${rootRowsOf(`tx.select().from(schema.${tableName}).where(${rootWhere})`, "tx", actorTenant)};`,
    `      if (rootRows.length === 0) {`,
    `        ${renderHonoStoreLogCall("aggregateLoaded", `aggregate: "${agg.name}", id: id as string, found: false`)}`,
    `        return null;`,
    `      }`,
    `      const root = rootRows[0]!;`,
    ...childLoads,
    ...assocLoads,
    ...valueCollectionLoadLinesById(agg, ctx),
    // Hydrate root.  Bind to a local so the load-success log line can
    // fire BEFORE returning — keeping the debug record adjacent to the
    // row read.
    `      const loaded = ${hydrateRootExpr(agg, "root", ctx)};`,
    `      ${renderHonoStoreLogCall("aggregateLoaded", `aggregate: "${agg.name}", id: id as string, found: true`)}`,
    `      return loaded;`,
  ];
}

export function findQueryMethod(
  agg: EnrichedAggregateIR,
  find: FindIR,
  ctx: EnrichedBoundedContextIR,
  filterPred: string | null = null,
  actorTenant?: string,
): string {
  const tableName = repoTableName(agg, ctx);
  // When the find's `where` references currentUser, the method gains a
  // trailing `currentUser: User` parameter that the closure-captured
  // Drizzle predicate reads from.  Hono routes / workflow handlers
  // thread the user from `c.get("currentUser")` into the call.
  const usesUser = findUsesCurrentUser(find);
  const baseParams = find.params.map((p) => `${N.binding(p.name)}: ${tsTypeForReturn(p.type)}`);
  const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(", ");
  // An `ignoring <Cap>` / `ignoring *` on this find drops the named
  // capability filters from its `where` conjunction (other finds keep them).
  const readPred = readFilterPred(agg, ctx, filterPred, find);
  const whereClause = buildFindWhereClause(agg, find, tableName, ctx, readPred);

  // Paged return (`find x(): <Agg> paged`, P3b): the method gains trailing
  // `page` / `pageSize` controls, runs a count query + a `limit`/`offset`
  // page query, hydrates the page rows the same way the array branch does,
  // and returns the wrapped `{ items, page, pageSize, total, totalPages }`
  // shape.  1-based page; `items` are domain instances (the route maps them
  // through `toWire`).
  if (pagedReturn(find.returnType)) {
    const eagerContains = eagerContainsOf(agg);
    const needsIdsLocal =
      eagerContains.length > 0 ||
      associationsOf(agg).length > 0 ||
      valueCollectionsFor(agg).length > 0;
    const pagedParams = [
      ...baseParams,
      "page: number",
      "pageSize: number",
      "sort: string",
      "dir: string",
    ];
    const pagedAll = (usesUser ? [...pagedParams, `currentUser: ${TT.User}`] : pagedParams).join(
      ", ",
    );
    const ret = `{ items: ${agg.name}[]; page: number; pageSize: number; total: number; totalPages: number }`;
    // Server-side sort (M-T2.6): a whitelist maps each accepted `sort` key to
    // its root-table column; an unknown key falls back to `id` (the stable
    // default order).  The route's zod enum rejects out-of-whitelist keys at
    // the contract boundary; the `Object.hasOwn` below is the defence for
    // every other caller (and against the prototype chain — see its comment).
    const sortCols = drizzleClientSortColumns(
      tableName,
      sortableFields(agg),
      codePointSortFields(agg.fields),
    );
    const declaredTerms = defaultSortOrder(find.defaultSort);
    const declaredOrder = declaredTerms
      ? drizzleOrderTerms(tableName, declaredTerms, codePointSortFields(agg.fields))
      : undefined;
    // The paged-only locals step aside for a same-named find param.
    const L = pagedLocalNames(
      [
        "offset",
        "sortColumns",
        "sortColumn",
        "orderBy",
        "countRows",
        "total",
        "totalPages",
        "rootRows",
        "rootIds",
        "items",
      ] as const,
      findParamBindings(find.params),
    );
    return lines(
      `  async ${find.name}(${pagedAll}): Promise<${ret}> {`,
      `    const ${L.offset} = (page - 1) * pageSize;`,
      `    const ${L.sortColumns}: ${sortCols.type} = { ${sortCols.entries} };`,
      // `Object.hasOwn`, never a bare index: `sort` is CALLER-supplied, and a
      // plain lookup reaches `Object.prototype` — `?sort=constructor` resolved
      // to a Function (bound as an ORDER BY parameter, silently destroying the
      // ordering) and `?sort=__proto__` threw inside drizzle at query-build
      // time, a 500 from a spec-conformant query string.  `??` does not help:
      // it only guards null/undefined, and an inherited member is neither.
      // The route's zod enum is the outer boundary; this is the one that holds
      // for every OTHER caller of the repository.
      ...(declaredOrder
        ? [
            // An unwhitelisted `sort` (the route's `""` default) takes the
            // read's declared order (`defaultSortOrder`).
            `    const ${L.orderBy} = Object.hasOwn(${L.sortColumns}, sort) ? [dir === "desc" ? desc(${L.sortColumns}[sort]!) : asc(${L.sortColumns}[sort]!), ${drizzleClientSortTieBreak(tableName)}] : [${declaredOrder}];`,
          ]
        : [
            `    const ${L.sortColumn} = Object.hasOwn(${L.sortColumns}, sort) ? ${L.sortColumns}[sort]! : schema.${tableName}.id;`,
            `    const ${L.orderBy} = dir === "desc" ? desc(${L.sortColumn}) : asc(${L.sortColumn});`,
          ]),
      `    const ${L.countRows} = await this.db.select({ value: count() }).from(schema.${tableName})${whereClause};`,
      `    const ${L.total} = Number(${L.countRows}[0]?.value ?? 0);`,
      `    const ${L.totalPages} = pageSize > 0 ? Math.ceil(${L.total} / pageSize) : 0;`,
      `    const ${L.rootRows} = ${rootRowsOf(`this.db.select().from(schema.${tableName})${whereClause}.orderBy(${declaredOrder ? `...${L.orderBy}` : `${L.orderBy}, ${drizzleClientSortTieBreak(tableName)}`}).limit(pageSize).offset(${L.offset})`, "this.db", actorTenant)};`,
      `    if (${L.rootRows}.length === 0) {`,
      `      ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: 0`)}`,
      `      return ${pagedEnvelopeLiteral({ ...L, items: "[]" })};`,
      `    }`,
      needsIdsLocal && `    const ${L.rootIds} = ${L.rootRows}.map((r) => r.id);`,
      ...bulkLoadContainmentLines(eagerContains, agg, ctx, L.rootIds),
      associationMapLines(agg, "this.db", "    ", L.rootIds),
      ...bulkLoadValueCollectionLines(agg, ctx, L.rootIds),
      `    const ${L.items} = ${L.rootRows}.map((root) => ${hydrateRootForFindAllExpr(agg, "root", ctx)});`,
      `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${L.items}.length`)}`,
      `    return ${pagedEnvelopeLiteral(L)};`,
      `  }`,
    );
  }

  if (find.returnType.kind === "array") {
    // Bulk-load every containment (collections + singulars).  Earlier
    // versions of this code only handled a SINGLE collection
    // containment per find — anything else was silently dropped, so a
    // `find ...(): Order[]` against an aggregate with `contains
    // shipping: Address` (singular) emitted code referencing an
    // undefined `shipping` variable.  Now we load each containment
    // into a per-parent Map and use a hydrate helper that reads from
    // those maps.
    const eagerContains = eagerContainsOf(agg);
    const needsIdsLocal =
      eagerContains.length > 0 ||
      associationsOf(agg).length > 0 ||
      valueCollectionsFor(agg).length > 0;
    const L = pagedLocalNames(
      ["rootRows", "rootIds", "result"] as const,
      findParamBindings(find.params),
    );
    return lines(
      `  async ${find.name}(${params}): Promise<${agg.name}[]> {`,
      `    const ${L.rootRows} = ${rootRowsOf(`this.db.select().from(schema.${tableName})${whereClause}.orderBy(${drizzleOrderBy(tableName, find.defaultSort, undefined, agg)})`, "this.db", actorTenant)};`,
      `    if (${L.rootRows}.length === 0) {`,
      `      ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: 0`)}`,
      `      return [];`,
      `    }`,
      needsIdsLocal && `    const ${L.rootIds} = ${L.rootRows}.map((r) => r.id);`,
      ...bulkLoadContainmentLines(eagerContains, agg, ctx, L.rootIds),
      associationMapLines(agg, "this.db", "    ", L.rootIds),
      ...bulkLoadValueCollectionLines(agg, ctx, L.rootIds),
      `    const ${L.result} = ${L.rootRows}.map((root) => ${hydrateRootForFindAllExpr(agg, "root", ctx)});`,
      `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${L.result}.length`)}`,
      `    return ${L.result};`,
      `  }`,
    );
  }

  // Optional / single result variants.  A union find (`Agg or NotFound` /
  // `Agg option`, validator-pinned to the absence shape) is the optional
  // single-row select — the route maps `null` to the absent variant
  // (ProblemDetails / 404) and tags the found row on the wire.
  // Single-row hydrate from the row we already selected — mirrors the array /
  // paged branches (bulk-load children off `rootRows`, then
  // `hydrateRootForFindAllExpr`).  Earlier this re-fetched the SAME root via
  // `findById(rootRows[0].id)`, a redundant round-trip on every find-by-field
  // call; hydrating the row in hand drops that query (and closes the tiny race
  // window where the row could vanish between the two selects).
  const optional = find.returnType.kind === "optional" || find.returnType.kind === "union";
  const eagerContains = eagerContainsOf(agg);
  const needsIdsLocal =
    eagerContains.length > 0 ||
    associationsOf(agg).length > 0 ||
    valueCollectionsFor(agg).length > 0;
  const L = pagedLocalNames(
    ["rootRows", "rootIds", "result"] as const,
    findParamBindings(find.params),
  );
  return lines(
    optional
      ? `  async ${find.name}(${params}): Promise<${agg.name} | null> {`
      : `  async ${find.name}(${params}): Promise<${agg.name}> {`,
    `    const ${L.rootRows} = ${rootRowsOf(`this.db.select().from(schema.${tableName})${whereClause}.orderBy(${drizzleOrderBy(tableName, find.defaultSort, undefined, agg)}).limit(1)`, "this.db", actorTenant)};`,
    optional
      ? [
          `    if (${L.rootRows}.length === 0) {`,
          `      ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: 0`)}`,
          `      return null;`,
          `    }`,
        ]
      : // Throws → no `find_executed` log on this branch.  The thrown
        // AggregateNotFoundError is logged at the route's onError seam
        // (`not_found` warn) so we don't double-log the same fact.
        //
        // The `detail` is the canonical `"not_found"` TOKEN — the spelling
        // RS-27 scopes a DECLARED-FIND miss to (as against the by-id
        // sentence `"<Agg> <id> not found"`, which this arm is not).  It
        // used to read `"not found"` with a SPACE, which was wrong twice
        // over: dotnet/python/java/elixir all answer the token on this arm,
        // and node itself already answered the token on its OWN sibling
        // arms — a `T?` / `T option` find misses in the ROUTE
        // (`routes-builder.ts`, `AggregateNotFoundError("not_found")`),
        // leaving one service spelling one 404 class two ways depending on
        // which carrier the `find` was declared with.  That intra-backend
        // split is the exact defect shape `not-found-by-id-detail-parity`
        // and `absent-read-envelope-parity` exist to catch; the sibling
        // gate for THIS class is `find-miss-detail-parity.test.ts`.
        `    if (${L.rootRows}.length === 0) throw new ${T.AggregateNotFoundError}(${JSON.stringify(FIND_ABSENT_DETAIL)});`,
    needsIdsLocal && `    const ${L.rootIds} = ${L.rootRows}.map((r) => r.id);`,
    ...bulkLoadContainmentLines(eagerContains, agg, ctx, L.rootIds),
    associationMapLines(agg, "this.db", "    ", L.rootIds),
    ...bulkLoadValueCollectionLines(agg, ctx, L.rootIds),
    `    const ${L.result} = ${hydrateRootForFindAllExpr(agg, `${L.rootRows}[0]!`, ctx)};`,
    `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: 1`)}`,
    `    return ${L.result};`,
    `  }`,
  );
}

/** Emit a `run<Name>(...)` repository method from a `RetrievalIR` — the
 *  named query bundle (retrieval.md).  Mirrors the array-returning
 *  `findQueryMethod` path (same bulk-load + hydrate), adding the
 *  retrieval's `sort` (→ `.orderBy(asc/desc(col))`) and a call-site
 *  `page` (→ `.limit().offset()`).  The `where` predicate lowers through
 *  the same `lowerToDrizzle` oracle a find filter does; the IR validator
 *  (`validateRetrievals`) guarantees it lowers cleanly.
 *
 *  The retrieval's `loadPlan` is a deliberate no-op here, like on EF
 *  Core.  `eagerContainsOf` bulk-loads *every* owned containment and the
 *  hydrate folds them all into the returned aggregate — so `whole(T)` is
 *  satisfied, and an explicit `loads:` can't narrow them out: owned
 *  containments are part of the aggregate's `wireShape`, and the
 *  cross-backend parity invariant requires the same wire shape from every
 *  backend, so dropping a part here would diverge Hono from .NET/Phoenix.
 *  (Phoenix differs only because its relational containments are separate
 *  `has_many`s outside the Jason wire shape, so its `load:` affects
 *  in-process access, not the payload.)  Cross-aggregate eager-fetch
 *  (`self.lines[].product`) is the separate v2 hydration concern.  The
 *  regression guard in retrieval-emit.test.ts pins that whole and an
 *  explicit-`loads` retrieval emit the identical body.
 *
 *  `mapRow` replaces the relational bulk-load + hydrate with a per-row
 *  `(row) => …` mapper: the `shape: embedded` root keeps real columns (so the
 *  query is this one) but folds its containments into the row's jsonb. */
export function runMethod(
  agg: EnrichedAggregateIR,
  retrieval: RetrievalIR,
  ctx: EnrichedBoundedContextIR,
  filterPred: string | null = null,
  mapRow?: string,
  actorTenant?: string,
): string {
  const tableName = repoTableName(agg, ctx);
  const methodName = `run${N.type(retrieval.name)}`;
  // Retrieval params + an optional call-site page argument.  `page` is
  // never part of the declaration (retrieval.md) — it rides here.
  const baseParams = retrieval.params.map(
    (p) => `${N.binding(p.name)}: ${tsTypeForReturn(p.type)}`,
  );
  // The method's own names — its call-site `page` and every local the body
  // declares — step aside for a same-named retrieval param.
  const L = pagedLocalNames(
    ["page", "query", "rootRows", "rootIds", "result", "currentUser"] as const,
    findParamBindings(retrieval.params),
  );
  const params = [...baseParams, `${L.page}?: { offset?: number; limit?: number }`].join(", ");

  // `where` → Drizzle predicate, AND-ed with the aggregate's read scope (the
  // TPH `kind` scope and every filter).
  const lowered =
    lowerToDrizzle(retrieval.where, tableName, ctx) ??
    refuseOutOfVocabulary(
      "drizzle-predicate",
      `where-clause for retrieval '${retrieval.name}' on '${agg.name}'`,
    );
  // When the `where` is exactly a named criterion, call its reified predicate
  // function instead of inlining (behaviour-identical; the function is emitted
  // module-level by repository-builder).
  const reified = reifiableCriterion(retrieval.criterionRef, ctx, tableName);
  const whereInner = reified
    ? `${criterionFnName(reified.name)}(${(retrieval.criterionRef?.args ?? [])
        .map(renderCriterionArg)
        .join(", ")})`
    : lowered.expr;
  // A capability `filter` is always-on for every root read — including
  // criterion retrievals.  AND it into the retrieval's own `where` exactly as
  // the find path does (buildFindWhereClause).  Omitting it leaked
  // soft-deleted / other-tenant rows through `run<Name>` (silent gap).  A
  // widened read's own retrieval (`… ignoring …`) drops the restrictions its
  // stance names; the shared retrieval carries no stance.
  const readPred = readFilterPred(agg, ctx, filterPred, retrieval);
  const whereClause = `.where(${combinePredicate(whereInner, readPred)})`;

  // `sort` → `.orderBy(asc(col), desc(col), …, asc(id))`: the declared terms
  // with the `id` tie-break, or `id` alone (the read-scope order).  Only the
  // first path segment is used in v1 (a direct column); nested / collection
  // sort paths are a v2 concern, already gated by validateRetrievals.
  const orderByClause = `.orderBy(${drizzleOrderBy(tableName, retrieval.sort, codePointSortFields(agg.fields), agg)})`;

  const eagerContains = eagerContainsOf(agg);
  const needsIdsLocal =
    eagerContains.length > 0 ||
    associationsOf(agg).length > 0 ||
    valueCollectionsFor(agg).length > 0;
  // An AUTHOR-WRITTEN `currentUser` predicate in the retrieval's own `where`
  // (`where: this.technicianUserId == currentUser.id`) renders a bare
  // `currentUser` into the Drizzle expression — but `run<Name>` is a plain
  // method with no principal in scope, so the emitted project failed `tsc`
  // with `TS2304: Cannot find name 'currentUser'`.  The FIND path threads a
  // trailing `currentUser: User` parameter (`findUsesCurrentUser` above); the
  // retrieval path cannot, because its own trailing `page?` is optional and
  // TypeScript forbids a required parameter after an optional one.  So it
  // binds the AMBIENT accessor instead, exactly as the criterion and
  // document read paths already do (`repository-document-builder.ts`, and the
  // `principalAccessor: "requireCurrentUser()"` criterion arm above).  The
  // import rides the body scan in `repository-builder.ts`, which greps the
  // emitted text for `requireCurrentUser(`.
  //
  // The DERIVED tenancy filter reaches this method through `filterPred` and
  // was already correct — which is why the gap stayed invisible: an aggregate
  // carrying a tenancy capability got the accessor bound for the derived half
  // and the author's half rode along.  This fixture deliberately declares no
  // tenancy capability, so nothing masks it.
  const bindsPrincipal = exprUsesCurrentUser(retrieval.where);
  return lines(
    `  async ${methodName}(${params}): Promise<${agg.name}[]> {`,
    bindsPrincipal && `    const ${L.currentUser} = requireCurrentUser();`,
    // `page` is optional — apply limit / offset only when supplied.
    `    let ${L.query} = this.db.select().from(schema.${tableName})${whereClause}${orderByClause}.$dynamic();`,
    `    if (${L.page}?.limit !== undefined) ${L.query} = ${L.query}.limit(${L.page}.limit);`,
    `    if (${L.page}?.offset !== undefined) ${L.query} = ${L.query}.offset(${L.page}.offset);`,
    `    const ${L.rootRows} = ${rootRowsOf(L.query, "this.db", actorTenant)};`,
    `    if (${L.rootRows}.length === 0) {`,
    `      ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${methodName}", rows: 0`)}`,
    `      return [];`,
    `    }`,
    ...(mapRow
      ? [`    const ${L.result} = ${L.rootRows}.map(${mapRow});`]
      : [
          needsIdsLocal && `    const ${L.rootIds} = ${L.rootRows}.map((r) => r.id);`,
          ...bulkLoadContainmentLines(eagerContains, agg, ctx, L.rootIds),
          associationMapLines(agg, "this.db", "    ", L.rootIds),
          ...bulkLoadValueCollectionLines(agg, ctx, L.rootIds),
          `    const ${L.result} = ${L.rootRows}.map((root) => ${hydrateRootForFindAllExpr(agg, "root", ctx)});`,
        ]),
    `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${methodName}", rows: ${L.result}.length`)}`,
    `    return ${L.result};`,
    `  }`,
  );
}

export function buildFindWhereClause(
  agg: EnrichedAggregateIR,
  find: FindIR,
  tableName: string,
  ctx: EnrichedBoundedContextIR,
  filterPred: string | null = null,
): string {
  // Every read of the aggregate is scoped by its generated scope helper — under
  // TPH that includes the `kind` rows of the shared table — carried by `filterPred`.
  if (find.filter) {
    // The IR validator (Layer ②) rejects any `where` clause that can't
    // lower to Drizzle's queryable subset, so by the time we get here
    // lowering always succeeds.  See validateLoomModel +
    // firstNonQueryableNode in src/ir/validate/validate.ts.
    const lowered =
      lowerToDrizzle(find.filter, tableName, ctx) ??
      refuseOutOfVocabulary(
        "drizzle-predicate",
        `where-clause for find '${find.name}' on '${agg.name}'`,
      );
    // When the `where` is exactly a named criterion, call its reified predicate
    // function (emitted module-level by repository-builder) instead of inlining
    // — behaviour-identical, matching the retrieval path.
    const reified = reifiableCriterion(find.criterionRef, ctx, tableName);
    const whereInner = reified
      ? `${criterionFnName(reified.name)}(${(find.criterionRef?.args ?? [])
          .map(renderCriterionArg)
          .join(", ")})`
      : lowered.expr;
    return `.where(${combinePredicate(whereInner, filterPred)})`;
  }
  // No find-level predicate — but the read scope still applies to every root
  // read, so emit it alone when present.
  return filterPred ? `.where(${filterPred})` : "";
}

function tsTypeForReturn(t: TypeIR): string {
  if (t.kind === "id") return `${TT.Ids}.${t.targetName}Id`;
  if (t.kind === "primitive") {
    switch (t.name) {
      case "int":
      case "long":
      case "decimal":
        return "number";
      case "money":
        return TT.Decimal;
      case "string":
      case "guid":
      case "date":
        return "string";
      case "bool":
        return "boolean";
      case "datetime":
        return "Date";
    }
  }
  if (t.kind === "enum") return t.name;
  if (t.kind === "array") return `${tsTypeForReturn(t.element)}[]`;
  if (t.kind === "optional") return `${tsTypeForReturn(t.inner)} | null`;
  return "unknown";
}
