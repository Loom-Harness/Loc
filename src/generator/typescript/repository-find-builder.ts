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

import { claimsReadRows } from "../../ir/plan/delivery.js";
import { queryMethodName } from "../../ir/plan/query-method.js";
import { hasIgnoring } from "../../ir/plan/row-scope.js";
import { codePointSortFields } from "../../ir/plan/sort-order.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  BoundedContextIR,
  CriterionIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  FindIR,
  RetrievalIR,
} from "../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, findUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { defaultSortOrder, sortableFields } from "../../ir/util/sortable-fields.js";
import { type ValueCollectionIR, valueCollectionsFor } from "../../ir/util/value-collections.js";
import { targetTypeName } from "../../ir/util/view-names.js";
import { FIND_ABSENT_DETAIL } from "../../ir/util/wire-policy.js";
import { indent, lines } from "../../util/code-builder.js";
import { refuseOutOfVocabulary } from "../_expr/target.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { DOMAIN_NAMES, tsTableConst } from "../_symbols/plan.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { storedRowType } from "./marked-rows.js";
import {
  CONN,
  inWork,
  OWN_CALLER,
  OWN_MAY_WRITE,
  onWork,
  openAside,
  WORK_USER,
} from "./open-repository.js";
import { findParamBindings, pagedEnvelopeLiteral, pagedLocalNames } from "./paged-locals.js";
import { drizzlePartRows, type PartPlace, placesBelow, rowOwner } from "./part-rows.js";
import { associationMapLines, associationsOf } from "./repository-associations-builder.js";
import {
  hydrateEntityExpr,
  hydrateRootForFindAllExpr,
  loadedRootLines,
  partValueCollectionMap,
  storedLocal,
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
import { DB, T, TT } from "./ts-symbols.js";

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
  return contextFilterPredicate(agg, ctx, bypass, OWN_CALLER);
}

// Re-export the leaf modules' externally-consumed surface so the sibling
// repository builders (and the queryable-subset-parity test) keep importing
// from "./repository-find-builder.js" unchanged.
export {
  hydrateConcreteFromSharedRow,
  hydrateRootExpr,
  loadedRootLines,
} from "./repository-find-hydrate.js";
export {
  contextFilterPredicate,
  lowerToDrizzle,
  // The table a repository reads `agg` from.  Defined beside the predicate
  // lowerer (which derives it itself) and re-exported here so the sibling
  // builders keep importing it from this module.
  repoTableName,
} from "./repository-find-predicate.js";

import {
  KEPT_BELOW,
  keepsRowsBelow,
  keptBelowLine,
  listRowsName,
  partRowsName,
  ROWS_BELOW_TYPE,
} from "./child-rows.js";
import { domainClassType, renderModuleType } from "./render-module-expr.js";
import { drizzleRootColumns } from "./stored-row.js";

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
 *  The fn is module-level, so a body that reads the user, itself or through the read
 *  scope of an `exists`, takes the caller as a last parameter. */
export function renderCriterionFn(
  c: CriterionIR,
  tableName: string,
  ctx: EnrichedBoundedContextIR,
): string {
  const { expr, asksCaller } = criterionPredicate(c, tableName, ctx);
  const params = [
    ...c.params.map((p) => `${N.binding(p.name)}: ${renderModuleType(p.type)}`),
    ...(asksCaller ? [`__caller: Parameters<typeof ${T.userOf}>[0]`] : []),
  ].join(", ");
  return `const ${criterionFnName(c.name)} = (${params}) => ${expr};`;
}

function criterionPredicate(
  c: CriterionIR,
  tableName: string,
  ctx: EnrichedBoundedContextIR,
): { expr: string; asksCaller: boolean } {
  const user = `${T.userOf}(__caller)`;
  const { expr } =
    lowerToDrizzle(c.body, tableName, ctx, { principalAccessor: user, scopeUser: user }) ??
    refuseOutOfVocabulary("drizzle-predicate", `body of criterion '${c.name}'`);
  return { expr, asksCaller: expr.includes(user) };
}

/** The call of `c`'s predicate function from a method of the repository. */
function criterionCall(
  c: CriterionIR,
  args: readonly ExprIR[],
  tableName: string,
  ctx: EnrichedBoundedContextIR,
): string {
  const own = criterionPredicate(c, tableName, ctx).asksCaller ? [OWN_CALLER] : [];
  return `${criterionFnName(c.name)}(${[...args.map(renderCriterionArg), ...own].join(", ")})`;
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

/** The query for the rows of a place.  A part list is read ordered by `id`: ids are
 *  UUIDv7 and one process makes them in increasing order, also within a millisecond, so
 *  that is the order the parts were made in.  A single part has no order. */
function partRowsQuery(
  place: PartPlace,
  from: RowSource,
  owner: { id: string } | { ids: string },
): string {
  if (typeof from === "object") return `${from.kept}.${partRowsName(place)}`;
  const table = `${T.schema}.${tsTableConst(place.part.name)}`;
  const rows = `await ${from}.select().from(${table}).where(${drizzlePartRows(place, table, owner)})`;
  if (place.containment.collection) return `${rows}.orderBy(${table}.id)`;
  return "id" in owner ? `${rows}.limit(1)` : rows;
}

/** Where a load takes the rows below a root from: the handle it queries, or the local that
 *  holds what `rowsBelow` listed. */
type RowSource = string | { readonly kept: string };

/** The rows of one value-object list whose owners `where` names, in order. */
function listRowsQuery(
  vc: ValueCollectionIR,
  from: RowSource,
  where: string,
  place?: PartPlace,
): string {
  if (typeof from === "object") return `${from.kept}.${listRowsName(vc, place)}`;
  const table = `${T.schema}.${vc.tableConst}`;
  return `await ${from}.select().from(${table}).where(${where}).orderBy(${table}.ordinal)`;
}

/** Bulk-load every containment (collection + singular) into a per-parent
 *  `Map` keyed off the already-loaded `rootIds`, emitted at 4-space
 *  indent against its `conn`.  Shared verbatim by the two array-returning
 *  read paths (`findManyByIds` and the array-returning `find`); a
 *  collection accumulates into a `T[]` list, a singular is first-row-wins
 *  into a single `T`. */
function bulkLoadContainmentLines(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  ids = "rootIds",
): string[] {
  return placesBelow(agg, ctx).flatMap((place) =>
    partMapLoad(place, ids, CONN, "    ", agg, ctx, domainClassType(agg, place.part)),
  );
}

/** Load the rows of one place whose owner is one of `ids`, then what they hold, then
 *  group them by owner into `<local>ByParent`. */
function partMapLoad(
  place: PartPlace,
  ids: string,
  from: RowSource,
  indent: string,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  type: string,
): string[] {
  const { part, containment, local } = place;
  const owner = rowOwner(place, "r");
  const value = hydrateEntityExpr(part, "r", agg, ctx, place);
  return [
    `${indent}const ${local}Rows = ${partRowsQuery(place, from, { ids })};`,
    // What this part holds comes first, keyed by its row ids: the hydrate below reads
    // those maps.  A leaf part has none.
    ...nestedContainLoads(place, `${local}Rows`, from, indent, agg, ctx),
    ...(containment.collection
      ? [
          `${indent}const ${local}ByParent = new Map<string, ${type}[]>();`,
          `${indent}for (const r of ${local}Rows) {`,
          `${indent}  const list = ${local}ByParent.get(${owner}) ?? [];`,
          `${indent}  list.push(${value});`,
          `${indent}  ${local}ByParent.set(${owner}, list);`,
          `${indent}}`,
        ]
      : [
          // At most one row per owner; the first wins.
          `${indent}const ${local}ByParent = new Map<string, ${type}>();`,
          `${indent}for (const r of ${local}Rows) {`,
          `${indent}  if (${local}ByParent.has(${owner})) continue;`,
          `${indent}  ${local}ByParent.set(${owner}, ${value});`,
          `${indent}}`,
        ]),
  ];
}

/** Load what a part's hydrate references, emitted BEFORE it: the part's own
 *  value-object collections (per-part-row maps), then — recursively — its
 *  nested containments into per-direct-parent `<name>ByParent` maps (keyed by
 *  the child row's id).  `rowsVar` is the part's already-loaded rows local;
 *  `from` the db handle (`tx` for findById, `conn` for the array paths) or the kept rows.
 *  Empty for a leaf part with no value-object collection. */
function nestedContainLoads(
  place: PartPlace,
  rowsVar: string,
  from: RowSource,
  indent: string,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
): string[] {
  return [
    ...partValueCollectionLoads(place, rowsVar, from, indent, ctx),
    ...placesBelow(agg, ctx, place).flatMap((below) =>
      partMapLoad(below, `${rowsVar}.map((r) => r.id)`, from, indent, agg, ctx, below.part.name),
    ),
  ];
}

/** Load a part's OWN value-object collections from their id-less child tables
 *  into per-part-row maps (`partValueCollectionMap`), ordered, keyed by the
 *  part rows in `rowsVar` — emitted before the part hydrate that reads them. */
function partValueCollectionLoads(
  place: PartPlace,
  rowsVar: string,
  from: RowSource,
  indent: string,
  ctx: BoundedContextIR,
): string[] {
  const { part, suffix } = place;
  return valueCollectionsFor(part).flatMap((vc) => {
    const field = part.fields.find((f) => f.name === vc.fieldName);
    if (!field) return [];
    const map = partValueCollectionMap(place, field);
    const rows = `${vc.tableConst}Rows${suffix}`;
    return [
      `${indent}const ${rows} = ${listRowsQuery(vc, from, `${T.inArray}(${T.schema}.${vc.tableConst}.parentId, ${rowsVar}.map((r) => r.id))`, place)};`,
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
function valueCollectionLoadLinesById(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  from: RowSource,
  indent: string,
): string[] {
  return valueCollectionsFor(agg).flatMap((vc) => [
    `${indent}const ${storedLocal(vc.fieldName)}Rows = ${listRowsQuery(vc, from, `${T.eq}(${T.schema}.${vc.tableConst}.parentId, id)`)};`,
    `${indent}const ${storedLocal(vc.fieldName)} = ${storedLocal(vc.fieldName)}Rows.map((r) => ${valueCollectionElementExpr(vc, "r", ctx)});`,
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
    `    const ${storedLocal(vc.fieldName)}Rows = await ${CONN}.select().from(${T.schema}.${vc.tableConst}).where(${T.inArray}(${T.schema}.${vc.tableConst}.parentId, ${ids})).orderBy(${T.schema}.${vc.tableConst}.ordinal);`,
    `    const ${storedLocal(vc.fieldName)}ByParent = new Map<string, ${vc.voName}[]>();`,
    `    for (const r of ${storedLocal(vc.fieldName)}Rows) {`,
    `      const list = ${storedLocal(vc.fieldName)}ByParent.get(r.parentId) ?? [];`,
    `      list.push(${valueCollectionElementExpr(vc, "r", ctx)});`,
    `      ${storedLocal(vc.fieldName)}ByParent.set(r.parentId, list);`,
    `    }`,
  ]);
}

/** The root rows a read selects, awaited.  With `actorTenant` (the audit store's,
 *  `src/ir/plan/audit-entry-actors.ts`) each row's actor is what the row's
 *  tenant may see, so no read of the repository holds the stored copy. */
function rootRowsOf(select: string, db: string, actorTenant: string | undefined): string {
  return actorTenant === undefined
    ? `await ${select}`
    : `await ${T.resolveRowActors}(${db}, await ${select}, (r) => r.${actorTenant}, ${OWN_CALLER})`;
}

export function findManyByIdsMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  filterPred: string | null = null,
  actorTenant?: string,
): string {
  const tableName = repoTableName(agg, ctx);
  // Compose the capability filter onto the TPH-aware id/kind base.
  const rootWhere = combinePredicate(`${T.inArray}(${T.schema}.${tableName}.id, ids)`, filterPred);
  // Bulk-load every containment (collections + singulars) into per-
  // parent maps; mirrors the array-return path of findQueryMethod.
  const needsIdsLocal =
    agg.contains.length > 0 ||
    associationsOf(agg).length > 0 ||
    valueCollectionsFor(agg).length > 0;
  return onWork(
    lines(
      `  async findManyByIds(ids: ${TT.Ids}.${agg.name}Id[]): Promise<${storedRowType(agg, ctx)}[]> {`,
      `    if (ids.length === 0) return [];`,
      `    const rootRows = ${rootRowsOf(`${CONN}.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName}).where(${rootWhere}).orderBy(${drizzleOrderBy(tableName)})`, CONN, actorTenant)};`,
      `    if (rootRows.length === 0) return [];`,
      needsIdsLocal && `    const rootIds = rootRows.map((r) => r.id);`,
      ...bulkLoadContainmentLines(agg, ctx),
      associationMapLines(agg, CONN, "    "),
      ...bulkLoadValueCollectionLines(agg, ctx),
      `    return rootRows.map((root) => ${hydrateRootForFindAllExpr(agg, "root", ctx)});`,
      `  }`,
    ),
    DB,
  );
}

export function findByIdMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  emitTrace = false,
  filterPred: string | null = null,
  actorTenant?: string,
  name = "findById",
): string {
  // Inner body of the `db.transaction(async (tx) => { … })` callback.
  // Built at 6-space indent so we can wrap it differently for --trace
  // (which needs an outer try/catch + tx_begin/commit/rollback logs)
  // without duplicating the body across both variants.
  const body = txCallbackBody(agg, ctx, filterPred, actorTenant);
  return lines(
    `  async ${name}(id: ${TT.Ids}.${agg.name}Id): Promise<${storedRowType(agg, ctx)} | null> {`,
    emitTrace
      ? [
          // Trace-on: wrap the existing call in try/catch + the three
          // tx_* logs.  Body re-indented +2 so it sits inside the new
          // wrapper.
          `    ${renderHonoStoreLogCall("txBegin", `aggregate: "${agg.name}", id: id as string`)}`,
          `    try {`,
          ...inWork(DB, "      ", "const result = ", indent(4, body)),
          `      ${renderHonoStoreLogCall("txCommit", `aggregate: "${agg.name}", id: id as string`)}`,
          `      return result;`,
          `    } catch (txErr) {`,
          `      ${renderHonoStoreLogCall("txRollback", `aggregate: "${agg.name}", id: id as string, error: txErr instanceof Error ? txErr.message : String(txErr)`)}`,
          `      throw txErr;`,
          `    }`,
        ]
      : inWork(DB, "    ", "return ", indent(2, body)),
    `  }`,
  );
}

/** The read of the row an observer sees as it was before a write: a copy apart from the
 *  one the body has changed, by its id alone, as the write itself finds it.  The scope of the write's caller can hide it
 *  (loaded with `ignoring`, or written as another principal), and it is stored
 *  all the same. */
export const storedRowRead = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string =>
  `${openAside(`${agg.name}Repository`, "this.#work")}.${storedRowMethodName(agg, ctx)}`;

const storedRowMethodName = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string =>
  readIsScoped(agg, ctx) ? "#stored" : "findById";

/** The method `storedRowRead` calls, where the ordinary read is narrowed. */
export const storedRowMethod = (
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  emitTrace: boolean,
): string | null =>
  readIsScoped(agg, ctx)
    ? findByIdMethod(agg, ctx, emitTrace, kindPredicate(agg, ctx) ?? null, undefined, "#stored")
    : null;

const readIsScoped = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): boolean =>
  (contextFilterPredicate(agg, ctx, undefined, OWN_CALLER) ?? null) !==
  (kindPredicate(agg, ctx) ?? null);

/** Bind each `contains` clause of the root (collection or singular) from the rows `from`
 *  answers for the owner `id`. */
function partLoads(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  from: RowSource,
  indent: string,
): string[] {
  return placesBelow(agg, ctx).flatMap((place): string[] => {
    const { part, containment, local } = place;
    const rows = `${local}Rows`;
    const one = `${rows}.length > 0 ? ${hydrateEntityExpr(part, `${rows}[0]!`, agg, ctx, place)} : null`;
    return [
      `${indent}const ${rows} = ${partRowsQuery(place, from, { id: "id" })};`,
      // What the part holds, loaded (keyed by its row ids) before the hydrate that reads it.
      ...nestedContainLoads(place, rows, from, indent, agg, ctx),
      `${indent}const ${local} = ${containment.collection ? `${rows}.map((r) => ${hydrateEntityExpr(part, "r", agg, ctx, place)})` : one};`,
    ];
  });
}

/** The locals a by-id load binds from the rows below the root.  `lists` leaves out the root's
 *  value-object lists, which MikroORM reads with the root. */
const localsBelow = (agg: EnrichedAggregateIR, ctx: BoundedContextIR, lists: boolean): string[] => [
  ...placesBelow(agg, ctx).map((place) => place.local),
  ...(lists ? valueCollectionsFor(agg).map((vc) => storedLocal(vc.fieldName)) : []),
];

const KEPT_ROWS = "__below__0";

/** The function of the store module that makes the parts and lists of an aggregate of the rows
 *  `rowsBelow` listed. */
export function partsBelowFunction(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  lists: boolean,
): string[] {
  const locals = localsBelow(agg, ctx, lists);
  if (!keepsRowsBelow(agg) || locals.length === 0) return [];
  const from = { kept: KEPT_ROWS };
  return [
    `/** The parts and lists those rows make. */`,
    `const partsBelow = (${KEPT_ROWS}: ${ROWS_BELOW_TYPE}) => {`,
    ...partLoads(agg, ctx, from, "  "),
    ...(lists ? valueCollectionLoadLinesById(agg, ctx, from, "  ") : []),
    `  return { ${locals.join(", ")} };`,
    `};`,
    "",
  ];
}

/** Binds the parts and lists of a by-id load: of the kept rows, or read by the private method
 *  `partsReadMethod`. */
export function partsBelowLines(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: { indent: string; work: string; xmin: string; db: string; lists: boolean },
): string[] {
  const locals = localsBelow(agg, ctx, at.lists);
  return [
    keptBelowLine(agg, ctx, at),
    ...(locals.length === 0
      ? []
      : [
          `${at.indent}const { ${locals.join(", ")} } = ${KEPT_BELOW}.rows === undefined ? await this.#partsOf(${at.db}, id) : partsBelow(${KEPT_BELOW}.rows);`,
        ]),
  ];
}

/** The private method that reads the parts and lists of one row.  `body` binds them over the
 *  handle `db` and the `id`. */
export function partsReadMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: { db: string; type: string; lists: boolean; body: readonly string[] },
): string[] {
  const locals = localsBelow(agg, ctx, at.lists);
  if (!keepsRowsBelow(agg) || locals.length === 0) return [];
  return [
    `  /** Reads the parts and lists of one row. */`,
    `  async #partsOf(${at.db}: ${at.type}, id: ${TT.Ids}.${agg.name}Id): Promise<ReturnType<typeof partsBelow>> {`,
    ...at.body,
    `    return { ${locals.join(", ")} };`,
    `  }`,
    "",
  ];
}

export const drizzlePartsReadMethod = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): string[] =>
  partsReadMethod(agg, ctx, {
    db: "tx",
    type: DB,
    lists: true,
    body: [
      ...partLoads(agg, ctx, "tx", "    "),
      ...valueCollectionLoadLinesById(agg, ctx, "tx", "    "),
    ],
  });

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
  const rootWhere = combinePredicate(`${T.eq}(${T.schema}.${tableName}.id, id)`, filterPred);
  // Load reference collections (`T id[]`) from their join tables.
  const assocLoads = associationsOf(agg).flatMap((assoc) => {
    const joinConst = joinTableConstName(assoc);
    const ownerCol = joinColumnName(assoc.ownerFk);
    const targetCol = joinColumnName(assoc.targetFk);
    return [
      `      const ${storedLocal(assoc.fieldName)}Rows = await tx.select({ id: ${T.schema}.${joinConst}.${targetCol} }).from(${T.schema}.${joinConst}).where(${T.eq}(${T.schema}.${joinConst}.${ownerCol}, id)).orderBy(${T.schema}.${joinConst}.${targetCol});`,
      `      const ${storedLocal(assoc.fieldName)} = ${storedLocal(assoc.fieldName)}Rows.map((r) => ${T.Ids}.${targetTypeName(assoc)}Id(r.id));`,
    ];
  });
  const table = `${T.schema}.${tableName}`;
  return [
    `      const rootRows = ${rootRowsOf(`tx.select(${drizzleRootColumns(agg, table)}).from(${T.schema}.${tableName}).where(${rootWhere})`, "tx", actorTenant)};`,
    `      if (rootRows.length === 0) {`,
    `        ${renderHonoStoreLogCall("aggregateLoaded", `aggregate: "${agg.name}", id: id as string, found: false`)}`,
    `        return null;`,
    `      }`,
    `      const root = rootRows[0]!;`,
    ...(keepsRowsBelow(agg)
      ? partsBelowLines(agg, ctx, {
          indent: "      ",
          work: "work",
          xmin: "root.xmin",
          db: "tx",
          lists: true,
        })
      : []),
    ...assocLoads,
    // Hydrate root.  Bind to a local so the load-success log line can
    // fire BEFORE returning — keeping the debug record adjacent to the
    // row read.
    ...loadedRootLines(agg, ctx, { indent: "      ", row: "root", work: "work" }),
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
  const baseParams = find.params.map((p) => `${N.binding(p.name)}: ${renderModuleType(p.type)}`);
  const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(", ");
  // An `ignoring <Cap>` / `ignoring *` on this find drops the named
  // capability filters from its `where` conjunction (other finds keep them).
  const readPred = readFilterPred(agg, ctx, filterPred, find);
  const whereClause = buildFindWhereClause(agg, find, tableName, ctx, readPred);

  // Paged return (`find x(): <Agg> paged`, P3b): the method gains trailing
  // `page` / `pageSize` controls, runs a count query + a `limit`/`offset`
  // page query, hydrates the page rows the same way the array branch does,
  // and returns the wrapped `{ items, page, pageSize, total, totalPages }`
  // shape.  1-based page; `items` are domain instances, which the route
  // serializes.
  if (pagedReturn(find.returnType)) {
    const needsIdsLocal =
      agg.contains.length > 0 ||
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
    const ret = `{ items: ${storedRowType(agg, ctx)}[]; page: number; pageSize: number; total: number; totalPages: number }`;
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
    return onWork(
      lines(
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
              `    const ${L.orderBy} = Object.hasOwn(${L.sortColumns}, sort) ? [dir === "desc" ? ${T.desc}(${L.sortColumns}[sort]!) : ${T.asc}(${L.sortColumns}[sort]!), ${drizzleClientSortTieBreak(tableName)}] : [${declaredOrder}];`,
            ]
          : [
              `    const ${L.sortColumn} = Object.hasOwn(${L.sortColumns}, sort) ? ${L.sortColumns}[sort]! : ${T.schema}.${tableName}.id;`,
              `    const ${L.orderBy} = dir === "desc" ? ${T.desc}(${L.sortColumn}) : ${T.asc}(${L.sortColumn});`,
            ]),
        `    const ${L.countRows} = await ${CONN}.select({ value: ${T.count}() }).from(${T.schema}.${tableName})${whereClause};`,
        `    const ${L.total} = Number(${L.countRows}[0]?.value ?? 0);`,
        `    const ${L.totalPages} = pageSize > 0 ? Math.ceil(${L.total} / pageSize) : 0;`,
        `    const ${L.rootRows} = ${rootRowsOf(`${CONN}.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${whereClause}.orderBy(${declaredOrder ? `...${L.orderBy}` : `${L.orderBy}, ${drizzleClientSortTieBreak(tableName)}`}).limit(pageSize).offset(${L.offset})`, CONN, actorTenant)};`,
        `    if (${L.rootRows}.length === 0) {`,
        `      ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: 0`)}`,
        `      return ${pagedEnvelopeLiteral({ ...L, items: "[]" })};`,
        `    }`,
        needsIdsLocal && `    const ${L.rootIds} = ${L.rootRows}.map((r) => r.id);`,
        ...bulkLoadContainmentLines(agg, ctx, L.rootIds),
        associationMapLines(agg, CONN, "    ", L.rootIds),
        ...bulkLoadValueCollectionLines(agg, ctx, L.rootIds),
        `    const ${L.items} = ${L.rootRows}.map((root) => ${hydrateRootForFindAllExpr(agg, "root", ctx)});`,
        `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${L.items}.length`)}`,
        `    return ${pagedEnvelopeLiteral(L)};`,
        `  }`,
      ),
      DB,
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
    const needsIdsLocal =
      agg.contains.length > 0 ||
      associationsOf(agg).length > 0 ||
      valueCollectionsFor(agg).length > 0;
    const L = pagedLocalNames(
      ["rootRows", "rootIds", "result"] as const,
      findParamBindings(find.params),
    );
    return onWork(
      lines(
        `  async ${find.name}(${params}): Promise<${storedRowType(agg, ctx)}[]> {`,
        `    const ${L.rootRows} = ${rootRowsOf(`${CONN}.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${whereClause}.orderBy(${drizzleOrderBy(tableName, find.defaultSort, undefined, agg)})`, CONN, actorTenant)};`,
        `    if (${L.rootRows}.length === 0) {`,
        `      ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: 0`)}`,
        `      return [];`,
        `    }`,
        needsIdsLocal && `    const ${L.rootIds} = ${L.rootRows}.map((r) => r.id);`,
        ...bulkLoadContainmentLines(agg, ctx, L.rootIds),
        associationMapLines(agg, CONN, "    ", L.rootIds),
        ...bulkLoadValueCollectionLines(agg, ctx, L.rootIds),
        `    const ${L.result} = ${L.rootRows}.map((root) => ${hydrateRootForFindAllExpr(agg, "root", ctx)});`,
        `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${L.result}.length`)}`,
        `    return ${L.result};`,
        `  }`,
      ),
      DB,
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
  const needsIdsLocal =
    agg.contains.length > 0 ||
    associationsOf(agg).length > 0 ||
    valueCollectionsFor(agg).length > 0;
  const L = pagedLocalNames(
    ["rootRows", "rootIds", "result"] as const,
    findParamBindings(find.params),
  );
  return onWork(
    lines(
      optional
        ? `  async ${find.name}(${params}): Promise<${storedRowType(agg, ctx)} | null> {`
        : `  async ${find.name}(${params}): Promise<${storedRowType(agg, ctx)}> {`,
      `    const ${L.rootRows} = ${rootRowsOf(`${CONN}.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${whereClause}.orderBy(${drizzleOrderBy(tableName, find.defaultSort, undefined, agg)}).limit(1)`, CONN, actorTenant)};`,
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
      ...bulkLoadContainmentLines(agg, ctx, L.rootIds),
      associationMapLines(agg, CONN, "    ", L.rootIds),
      ...bulkLoadValueCollectionLines(agg, ctx, L.rootIds),
      `    const ${L.result} = ${hydrateRootForFindAllExpr(agg, `${L.rootRows}[0]!`, ctx)};`,
      `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: 1`)}`,
      `    return ${L.result};`,
      `  }`,
    ),
    DB,
  );
}

/** Emit the repository method (`queryMethodName`) of a `RetrievalIR` — the
 *  named query bundle (retrieval.md).  Mirrors the array-returning
 *  `findQueryMethod` path (same bulk-load + hydrate), adding the
 *  retrieval's `sort` (→ `.orderBy(asc/desc(col))`) and a call-site
 *  `page` (→ `.limit().offset()`).  The `where` predicate lowers through
 *  the same `lowerToDrizzle` oracle a find filter does; the IR validator
 *  (`validateRetrievals`) guarantees it lowers cleanly.
 *
 *  The retrieval's `loadPlan` is a deliberate no-op here, like on EF
 *  Core.  `bulkLoadContainmentLines` loads *every* owned containment and the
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
  const methodName = queryMethodName(ctx, retrieval.name);
  // Retrieval params + an optional call-site page argument.  `page` is
  // never part of the declaration (retrieval.md) — it rides here.
  const baseParams = retrieval.params.map(
    (p) => `${N.binding(p.name)}: ${renderModuleType(p.type)}`,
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
    lowerToDrizzle(retrieval.where, tableName, ctx, { scopeUser: WORK_USER }) ??
    refuseOutOfVocabulary(
      "drizzle-predicate",
      `where-clause for retrieval '${retrieval.name}' on '${agg.name}'`,
    );
  // When the `where` is exactly a named criterion, call its reified predicate
  // function instead of inlining (behaviour-identical; the function is emitted
  // module-level by repository-builder).
  const reified = reifiableCriterion(retrieval.criterionRef, ctx, tableName);
  const whereInner = reified
    ? criterionCall(reified, retrieval.criterionRef?.args ?? [], tableName, ctx)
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

  const needsIdsLocal =
    agg.contains.length > 0 ||
    associationsOf(agg).length > 0 ||
    valueCollectionsFor(agg).length > 0;
  // A `where` that names `currentUser` (`this.technicianUserId == currentUser.id`)
  // renders it bare.  A find takes the user as a trailing parameter; a retrieval's own
  // trailing `page?` is optional, so it binds the user of the repository's caller.
  const bindsPrincipal = exprUsesCurrentUser(retrieval.where);
  return onWork(
    lines(
      `  async ${methodName}(${params}): Promise<${storedRowType(agg, ctx)}[]> {`,
      bindsPrincipal && `    const ${L.currentUser} = ${T.userOf}(${OWN_CALLER});`,
      // `page` is optional — apply limit / offset only when supplied.
      `    let ${L.query} = ${CONN}.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${whereClause}${orderByClause}.$dynamic();`,
      claimsReadRows(agg) &&
        `    if (${OWN_MAY_WRITE}) ${L.query} = ${L.query}.for("update", { skipLocked: true });`,
      `    if (${L.page}?.limit !== undefined) ${L.query} = ${L.query}.limit(${L.page}.limit);`,
      `    if (${L.page}?.offset !== undefined) ${L.query} = ${L.query}.offset(${L.page}.offset);`,
      `    const ${L.rootRows} = ${rootRowsOf(L.query, CONN, actorTenant)};`,
      `    if (${L.rootRows}.length === 0) {`,
      `      ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${methodName}", rows: 0`)}`,
      `      return [];`,
      `    }`,
      ...(mapRow
        ? [`    const ${L.result} = ${L.rootRows}.map(${mapRow});`]
        : [
            needsIdsLocal && `    const ${L.rootIds} = ${L.rootRows}.map((r) => r.id);`,
            ...bulkLoadContainmentLines(agg, ctx, L.rootIds),
            associationMapLines(agg, CONN, "    ", L.rootIds),
            ...bulkLoadValueCollectionLines(agg, ctx, L.rootIds),
            `    const ${L.result} = ${L.rootRows}.map((root) => ${hydrateRootForFindAllExpr(agg, "root", ctx)});`,
          ]),
      `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${methodName}", rows: ${L.result}.length`)}`,
      `    return ${L.result};`,
      `  }`,
    ),
    DB,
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
      lowerToDrizzle(find.filter, tableName, ctx, { scopeUser: WORK_USER }) ??
      refuseOutOfVocabulary(
        "drizzle-predicate",
        `where-clause for find '${find.name}' on '${agg.name}'`,
      );
    // When the `where` is exactly a named criterion, call its reified predicate
    // function (emitted module-level by repository-builder) instead of inlining
    // — behaviour-identical, matching the retrieval path.
    const reified = reifiableCriterion(find.criterionRef, ctx, tableName);
    const whereInner = reified
      ? criterionCall(reified, find.criterionRef?.args ?? [], tableName, ctx)
      : lowered.expr;
    return `.where(${combinePredicate(whereInner, filterPred)})`;
  }
  // No find-level predicate — but the read scope still applies to every root
  // read, so emit it alone when present.
  return filterPred ? `.where(${filterPred})` : "";
}
