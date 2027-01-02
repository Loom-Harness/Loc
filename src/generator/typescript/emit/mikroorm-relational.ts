// -------------------------------------------------------------------------
// Relational-shape repository — the default persistence shape: join-table
// association load/save, value-collection rows, entity-part / nested-
// containment hydration + cascade delete, and the TPC/TPH inheritance base
// readers (inheritance storage only applies to the relational shape).
// Split out of mikroorm.ts by packet 2.6 (wave-2) — mechanical move, no
// logic change.
// -------------------------------------------------------------------------

import { readOrderFor } from "../../../ir/enrich/read-scope.js";
import { savesByVersion } from "../../../ir/enrich/version-check.js";
import { claimsReadRows } from "../../../ir/plan/delivery.js";
import { hasSavePreconditions } from "../../../ir/plan/index.js";
import type { MembershipRolePlan } from "../../../ir/plan/membership-role.js";
import { queryMethodName } from "../../../ir/plan/query-method.js";
import { codePointSortFields } from "../../../ir/plan/sort-order.js";
import { rowTenantField } from "../../../ir/plan/tenant-tables.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  ContainmentIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EntityPartIR,
  FieldIR,
  RepositoryIR,
  RetrievalIR,
} from "../../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import { discriminatorValue, tableOwnerName } from "../../../ir/util/inheritance.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import { defaultSortOrder, sortableFields } from "../../../ir/util/sortable-fields.js";
import { isValueCollectionType } from "../../../ir/util/value-collections.js";
import { targetTypeName } from "../../../ir/util/view-names.js";
import {
  builtinDescriptor,
  runtimeTableStore,
  servedPerContext,
} from "../../../util/builtin-aggregates.js";
import { lines } from "../../../util/code-builder.js";
import { FIND_ABSENT_DETAIL } from "../../../util/repository-contract.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { RUNTIME_ROW_TENANT } from "../../../util/tenant-names.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import {
  type ChildTable,
  type ChildTableWrites,
  childTableWrites,
  keepsRowsBelow,
  loadedVersion,
  rootUpdateLine,
  rowsBelowFunction,
} from "../child-rows.js";
import { joinColumnName } from "../emit.js";
import { mikroInviteGuardLines } from "../invite-guard.js";
import { insertAllMember, removeMethod, saveOpening, storedRowType } from "../marked-rows.js";
import { OWN_MAY_WRITE } from "../open-repository.js";
import { findParamBindings, pagedEnvelopeLiteral, pagedLocalNames } from "../paged-locals.js";
import {
  mikroPartEntries,
  mikroPartRows,
  type PartPlace,
  partKeyEntries,
  placesBelow,
  rowOwner,
} from "../part-rows.js";
import { synthProjectionFinds } from "../projection-finds.js";
import {
  type ForeignProbe,
  mikroRefAdmissionLines,
  refAdmissionHelper,
  refPortLines,
} from "../ref-admission.js";
import { domainClassType, renderModuleType } from "../render-module-expr.js";
import {
  partsBelowFunction,
  partsBelowLines,
  partsReadMethod,
} from "../repository-find-builder.js";
import { storedLocal } from "../repository-find-hydrate.js";
import { deletesByRowVersion } from "../repository-guarded-write.js";
import { repositoryHeader } from "../repository-header.js";
import { implementedPorts } from "../repository-port-builder.js";
import {
  projectFieldEntries,
  projectionObject,
  provColumnEntries,
  withoutCounted,
} from "../repository-save-builder.js";
import {
  calledFunctions,
  type FromRow,
  fromRow,
  loadedRootLines,
  toRow,
  toRowFunction,
} from "../row-functions.js";
import { childTenantProjection, mikroChildTenant } from "../row-tenant.js";
import {
  applySavedVersion,
  clientVersionParam,
  STORED_AT,
  savedVersionDecl,
  savedVersionOnInsert,
  savedVersionOnUpdate,
} from "../saved-version.js";
import {
  mikroDeleteLines,
  mikroRootUpdate,
  mikroStoredRow,
  rowLost,
  tenantOfDelete,
} from "../stored-row.js";
import { T, TT } from "../ts-symbols.js";
import { tsNotFoundThrow } from "../wire-policy-ts.js";
import { aggregateIsAudited, stampInsertCall, stampUpdateCall } from "./audit-stamp.js";
import {
  heldRowClassOf,
  joinRowClassOf,
  partRowClassOf,
  rowClassOf,
  valueCollectionRowClassOf,
} from "./mikroorm-entities.js";
import { mikroFilterOrRefuse, mikroGetByIdLines } from "./mikroorm-filter.js";
import {
  mikroPreconditionDeleteMethod,
  mikroPreconditionGuardedWrite,
  mikroRowVersionDeleteMethod,
} from "./mikroorm-guarded-write.js";
import { mikroRows } from "./mikroorm-rows.js";
import { mikroFilterOption } from "./mikroorm-schema-filters.js";
import {
  mikroClientSortEntry,
  mikroClientSortTieBreak,
  mikroFindOneOptions,
  mikroOrderBy,
  mikroOrderTerms,
  rowRef,
} from "./mikroorm-shared.js";
import {
  deleteLines,
  mikroWorkMembers,
  pendingEventsLine,
  queryLines,
  saveTransactionLines,
  WORK_USER,
  workStamp,
} from "./mikroorm-work.js";
import { camelizeSnake } from "./schema.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// `Id[]` reference-collection associations (many-to-many pivot tables).  The
// domain aggregate carries the collection as a bare `<field>`, which each read
// loads from the pivot table and hands to `…FromRow`; the save writes the pairs that differ
// (`child-rows.ts`).  The aggregate delete also clears the owner's pivot rows.
// ---------------------------------------------------------------------------

/** Bulk-load lines: each association → a `<field>ByOwner` map keyed by owner
 *  id, read from the pivot table for the owner ids in scope (`ids`). */

function assocMapLoadLines(
  agg: EnrichedAggregateIR,
  emVar: string,
  indent: string,
  ids = "rootIds",
): string[] {
  return (agg.associations ?? []).flatMap((a) => {
    const jc = rowRef(joinRowClassOf(a));
    const oc = joinColumnName(a.ownerFk);
    const tc = joinColumnName(a.targetFk);
    const rows = `${storedLocal(a.fieldName)}JoinRows`;
    const map = `${storedLocal(a.fieldName)}ByOwner`;
    return [
      `${indent}const ${rows} = ${ids}.length === 0 ? [] : await ${emVar}.find(${jc}, { ${oc}: { $in: ${ids} } }, { orderBy: { ${oc}: "asc", ${tc}: "asc" } });`,
      `${indent}const ${map} = new Map<string, ${TT.Ids}.${targetTypeName(a)}Id[]>();`,
      `${indent}for (const jr of ${rows}) {`,
      `${indent}  const list = ${map}.get(jr.${oc}) ?? [];`,
      `${indent}  list.push(${T.Ids}.${targetTypeName(a)}Id(jr.${tc}));`,
      `${indent}  ${map}.set(jr.${oc}, list);`,
      `${indent}}`,
    ];
  });
}

/** Inline single-owner association loads (findById) — `const <field> = (await
 *  em.find(pivot, { owner: id })).map(jr => Id(jr.target));`. */

function assocInlineLoadLines(
  agg: EnrichedAggregateIR,
  emVar: string,
  ownerIdExpr: string,
  indent: string,
): string[] {
  return (agg.associations ?? []).map((a) => {
    const jc = rowRef(joinRowClassOf(a));
    const oc = joinColumnName(a.ownerFk);
    const tc = joinColumnName(a.targetFk);
    return `${indent}const ${storedLocal(a.fieldName)} = (await ${emVar}.find(${jc}, { ${oc}: ${ownerIdExpr} }, { orderBy: { ${tc}: "asc" } })).map((jr) => ${T.Ids}.${targetTypeName(a)}Id(jr.${tc}));`;
  });
}

/** The value-object collection fields of an aggregate (`<VO>[]` root fields) —
 *  each stored INLINE as one jsonb column on the owner row. */

export function valueCollFieldsOf(agg: EnrichedAggregateIR): FieldIR[] {
  return agg.fields.filter((f) => isValueCollectionType(f.type));
}

/** The statements that turn the loaded root rows into instances, answered or bound to
 *  `targetVar`: what is loaded beside them comes first, in maps by owner. */
function assocHydrateBind(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  emVar: string,
  targetVar: string,
  keyword: "const" | "return",
  indent: string,
  /** The loaded root rows local and the owner-ids local this declares —
   *  renamed by a read whose params take the plain names. */
  names: { rows: string; rootIds: string } = { rows: "rows", rootIds: "rootIds" },
): string[] {
  const { rows, rootIds } = names;
  const instance = mikroFromRow(agg, ctx).root("row", "maps");
  const head = keyword === "return" ? "return" : `const ${targetVar} =`;
  const loadsBeside = (agg.associations ?? []).length > 0 || (agg.contains ?? []).length > 0;
  return [
    ...(loadsBeside
      ? [
          `${indent}const ${rootIds} = ${rows}.map((r) => r.id);`,
          ...assocMapLoadLines(agg, emVar, indent, rootIds),
          ...containMapLoadLines(agg, ctx, emVar, indent, rootIds),
        ]
      : []),
    `${indent}${head} ${rows}.map((row) => ${instance});`,
  ];
}

// ---------------------------------------------------------------------------
// Contained entity parts (`contains <name>: <Part>[]` / singular).  Relational
// shape: each part is a parent-scoped `<Part>Row` child table.  Mirrors the
// `Id[]` association machinery — bulk-load into a `<name>ByParent` map on the
// array reads, inline-load on findById, diff-sync on save.  `…FromRow`
// of the root is handed each containment, and these helpers load it.  NESTED parts (part-in-part) recurse
// (deepest-first loads / tree-position-stamped saves / cascade deletes), and a
// COLLECTION field on a part folds into one jsonb column — so the full
// containment tree round-trips (validator only gates event-sourced /
// aggregate-inheritance participants, which have no relational child-table home).
// ---------------------------------------------------------------------------

/** The entity part a containment names (undefined if malformed — validator-
 *  gated, so callers no-op). */

function _partForContainment(agg: EnrichedAggregateIR, c: ContainmentIR): EntityPartIR | undefined {
  return (agg.parts ?? []).find((p) => p.name === c.partName);
}

/** A part's row entity. */
const partRow = (part: string): string => rowRef(partRowClassOf(part));

/** How the module turns its rows into instances. */
const mikroFromRow = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): FromRow =>
  fromRow(agg, ctx, mikroRows(agg, ctx));

/** The same of the rows kept for a save, where a part's lists are rows of their own. */
const fromKeptRows = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): FromRow =>
  fromRow(agg, ctx, { ...mikroRows(agg, ctx), beside: undefined });

/** Save projection for a child part row — `{ id, <keys>, <fields> }`, reusing the
 *  shared field projector so the columns match the Row entity.  `keys` ties the row to
 *  its owner (`partKeyEntries`).  A COLLECTION field folds into one jsonb column,
 *  serialised through the shared `serializeField` (the MikroORM json column stores the
 *  plain value directly — VOs flattened to plain objects, ids/money to strings). */

function partProjection(
  agg: EnrichedAggregateIR,
  part: EntityPartIR,
  varExpr: string,
  ctx: EnrichedBoundedContextIR,
  keys: readonly { fieldName: string; expr: string }[],
): string {
  return projectionObject(varExpr, [
    { fieldName: "id", expr: `${varExpr}.id as string` },
    ...childTenantProjection(agg),
    ...keys,
    ...part.fields.flatMap((f) =>
      isValueCollectionType(f.type) ? [] : projectFieldEntries(f, varExpr, ctx, true),
    ),
  ]);
}

/** Recursively bulk-load a part's OWN nested containments (part-in-part) into
 *  per-direct-parent `<name>ByParent` maps keyed by the child row's id, emitted
 *  BEFORE the call that hands them in.  `rowsVar` is the parent
 *  level's already-loaded rows array local.  Deepest-first: each level loads its
 *  rows (`parentId $in <parent ids>`), recurses to build grandchild maps, then
 *  groups its own rows (whose hydrate now finds the grandchild maps in scope).
 *  Empty for a leaf part, so single-level output is byte-identical.  The
 *  MikroORM analogue of the drizzle `nestedContainLoads`. */

function nestedContainMikroLoads(
  place: PartPlace,
  rowsVar: string,
  emVar: string,
  indent: string,
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string[] {
  return placesBelow(agg, ctx, place).flatMap((below) => {
    const { part, containment, local } = below;
    const owner = rowOwner(below, "r");
    const value = mikroFromRow(agg, ctx).part(below, "r");
    const rows = `${local}Rows`;
    const map = `${local}ByParent`;
    const held = mikroPartRows(below, `{ $in: ${rowsVar}.map((r) => r.id) }`);
    const out = [
      `${indent}const ${rows} = ${rowsVar}.length === 0 ? [] : await ${emVar}.find(${partRow(part.name)}, ${held}, { orderBy: { ${below.key.key.prop}: "asc", id: "asc" } });`,
      ...nestedContainMikroLoads(below, rows, emVar, indent, agg, ctx),
    ];
    if (containment.collection) {
      out.push(
        `${indent}const ${map} = new Map<string, ${part.name}[]>();`,
        `${indent}for (const r of ${rows}) {`,
        `${indent}  const list = ${map}.get(${owner}) ?? [];`,
        `${indent}  list.push(${value});`,
        `${indent}  ${map}.set(${owner}, list);`,
        `${indent}}`,
      );
    } else {
      out.push(
        `${indent}const ${map} = new Map<string, ${part.name}>();`,
        `${indent}for (const r of ${rows}) {`,
        `${indent}  if (${map}.has(${owner})) continue;`,
        `${indent}  ${map}.set(${owner}, ${value});`,
        `${indent}}`,
      );
    }
    return out;
  });
}

/** Inline single-owner containment loads (findById / single find) — each
 *  containment bound to a `<name>` local from its child table. */

function containInlineLoadLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  emVar: string,
  ownerIdExpr: string,
  indent: string,
): string[] {
  return placesBelow(agg, ctx).flatMap((place) => {
    const { part, containment: c, local } = place;
    const prow = partRow(part.name);
    // A part with its OWN nested containments must materialise its child rows
    // into a local so `nestedContainMikroLoads` can build the `<nc>ByParent`
    // maps the hydrate references; a leaf part keeps the byte-identical inline
    // form.
    const hasNested = part.contains.length > 0;
    if (c.collection) {
      if (!hasNested)
        return [
          `${indent}const ${local} = ${mikroFromRow(agg, ctx).parts(place, `(await ${emVar}.find(${prow}, ${mikroPartRows(place, ownerIdExpr)}, { orderBy: { id: "asc" } }))`)};`,
        ];
      const rows = `${local}Rows`;
      return [
        `${indent}const ${rows} = await ${emVar}.find(${prow}, ${mikroPartRows(place, ownerIdExpr)}, { orderBy: { id: "asc" } });`,
        ...nestedContainMikroLoads(place, rows, emVar, indent, agg, ctx),
        `${indent}const ${local} = ${mikroFromRow(agg, ctx).parts(place, rows)};`,
      ];
    }
    if (!hasNested)
      return [
        `${indent}const ${local}Row = await ${emVar}.findOne(${prow}, ${mikroPartRows(place, ownerIdExpr)});`,
        `${indent}const ${local} = ${local}Row === null ? null : ${mikroFromRow(agg, ctx).part(place, `${local}Row`)};`,
      ];
    const rows = `${local}Rows`;
    return [
      `${indent}const ${rows} = await ${emVar}.find(${prow}, ${mikroPartRows(place, ownerIdExpr)}, { orderBy: { id: "asc" } });`,
      ...nestedContainMikroLoads(place, rows, emVar, indent, agg, ctx),
      `${indent}const ${local} = ${rows}.length === 0 ? null : ${mikroFromRow(agg, ctx).part(place, `${rows}[0]!`)};`,
    ];
  });
}

/** Bulk-load every containment into a `<name>ByParent` map keyed by owner id
 *  (the array-read analogue of `assocMapLoadLines`). */

function containMapLoadLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  emVar: string,
  indent: string,
  ids = "rootIds",
): string[] {
  return placesBelow(agg, ctx).flatMap((place) => {
    const { part, containment: c, local } = place;
    const prow = partRow(part.name);
    const rows = `${local}Rows`;
    const map = `${local}ByParent`;
    const elemT = c.collection ? `${domainClassType(agg, part)}[]` : domainClassType(agg, part);
    // Load this containment's rows, then (for a part with its OWN nested
    // containments) recursively build the child `<nc>ByParent` maps BEFORE the
    // grouping hydrate references them.  Empty for a leaf part → byte-identical
    // single-level output.
    const rowsDecl = `${indent}const ${rows} = ${ids}.length === 0 ? [] : await ${emVar}.find(${prow}, ${mikroPartRows(place, `{ $in: ${ids} }`)}, { orderBy: { ${place.key.key.prop}: "asc", id: "asc" } });`;
    const nested = nestedContainMikroLoads(place, rows, emVar, indent, agg, ctx);
    const mapDecl = `${indent}const ${map} = new Map<string, ${elemT}>();`;
    if (c.collection) {
      return [
        rowsDecl,
        ...nested,
        mapDecl,
        `${indent}for (const r of ${rows}) {`,
        `${indent}  const list = ${map}.get(${rowOwner(place, "r")}) ?? [];`,
        `${indent}  list.push(${mikroFromRow(agg, ctx).part(place, "r")});`,
        `${indent}  ${map}.set(${rowOwner(place, "r")}, list);`,
        `${indent}}`,
      ];
    }
    return [
      rowsDecl,
      ...nested,
      mapDecl,
      `${indent}for (const r of ${rows}) ${map}.set(${rowOwner(place, "r")}, ${mikroFromRow(agg, ctx).part(place, "r")});`,
    ];
  });
}

/** The statements of the tables below the root on MikroORM (`child-rows.ts`). */
function mikroChildWrites(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): ChildTableWrites {
  const rowOf = (table: ChildTable): string =>
    table.kind === "part"
      ? partRow(table.place.part.name)
      : rowRef(
          table.kind === "values"
            ? valueCollectionRowClassOf(table.list)
            : joinRowClassOf(table.assoc),
        );
  const heldBy = (table: ChildTable, owner: string): string =>
    table.kind === "part"
      ? mikroPartEntries(table.place, owner)
      : `${table.kind === "refs" ? joinColumnName(table.assoc.ownerFk) : "parentId"}: ${owner}`;
  return {
    partRow: (place, varExpr, ownerId) =>
      partProjection(agg, place.part, varExpr, ctx, partKeyEntries(agg, place, varExpr, ownerId)),
    stored: (table, owners) => {
      const owner = owners ? `{ $in: ${owners} }` : "aggregate.id as string";
      const order = table.kind === "values" ? `, { orderBy: { ordinal: "asc" } }` : "";
      return `await em.find(${rowOf(table)}, { ${mikroChildTenant(agg, "save")}${heldBy(table, owner)} }${order})`;
    },
    held: (table, ids) =>
      `await em.count(${rowOf(table)}, { ${mikroChildTenant(agg, "save")}id: { $in: ${ids} } })`,
    remove: (table, ids) => {
      const where =
        table.kind === "refs"
          ? `${heldBy(table, "aggregate.id as string")}, ${table.by}`
          : table.kind === "part"
            ? "id"
            : "parentId";
      return `await em.nativeDelete(${rowOf(table)}, { ${mikroChildTenant(agg, "save")}${where}: { $in: ${ids} } });`;
    },
    write: (table, rows) =>
      // Another request may have added the same reference since.
      table.kind === "refs"
        ? `await em.upsertMany(${rowOf(table)}, ${rows}, { onConflictFields: [${[joinColumnName(table.assoc.ownerFk), table.by].map((c) => JSON.stringify(c)).join(", ")}], onConflictAction: "ignore" });`
        : `await em.${table.kind === "part" ? "upsertMany" : "insertMany"}(${rowOf(table)}, ${rows}${table.kind === "part" && rowTenantField(agg) ? `, { onConflictFields: ["${RUNTIME_ROW_TENANT}", "id"] }` : ""});`,
  };
}

/** Recursive cascade-delete of a subtree of contained child rows.  The
 *  generated EntitySchemas carry no relation, so the repository clears
 *  descendants explicitly, DEEPEST-first.  A leaf part deletes straight by `parentId`; a part with its
 *  own nested containments first loads its row ids, recurses to clear
 *  grandchildren (`parentId $in <ids>`), then deletes its own rows.  For a
 *  single-level aggregate this reduces to the original one-liner per part
 *  (byte-identical).  `parentIdValue` is the `parentId` FilterQuery VALUE (an
 *  `id as string` at the root, a `{ $in: <ids> }` object below). */

function containCascadeDeleteLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  emVar: string,
  parentIdValue: string,
  indent: string,
): string[] {
  // Numbers the id lists of one method for `spellLocals`.
  let lists = 0;
  const cascade = (places: readonly PartPlace[], owner: string): string[] =>
    places.flatMap((place) => {
      const { part } = place;
      const prow = partRow(part.name);
      const held = `{ ${mikroChildTenant(agg, "delete")}${mikroPartEntries(place, owner)} }`;
      const drop = `${indent}await ${emVar}.nativeDelete(${prow}, ${held});`;
      if (part.contains.length === 0) return [drop];
      const idsVar = `__${N.stem(part.name)}Ids__${lists++}`;
      return [
        `${indent}const ${idsVar} = (await ${emVar}.find(${prow}, ${held})).map((r) => r.id);`,
        ...cascade(placesBelow(agg, ctx, place), `{ $in: ${idsVar} }`),
        drop,
      ];
    });
  return cascade(placesBelow(agg, ctx), parentIdValue);
}

// ---------------------------------------------------------------------------
// Per-aggregate repository — a drop-in for the drizzle `<Agg>Repository`.
// ---------------------------------------------------------------------------

/** A `run<Name>(...)` method for a context retrieval over `agg`'s root row
 *  class `row` — the MikroORM analogue of the drizzle `runMethod`.  The
 *  `where` lowers through the same `whereToMikroFilter` oracle a find uses (so
 *  the same subset is supported; an out-of-subset predicate is refused as
 *  `loom.query-emission-invalid`).  `sort` → `em.find` `orderBy`, and a call-site
 *  `page` → `limit`/`offset` (never part of the declaration — mirrors the
 *  drizzle path).  The row class carries the schema filters, so the capability
 *  read scope applies to every run.  `hydrateTail` turns the loaded `rows`
 *  into the returned aggregates: the relational repository's pivot-aware bind,
 *  or the `shape: embedded` per-row jsonb hydrate — both shapes keep their root
 *  scalars as real columns, so the query is the same. */
export function mikroRetrievalMethod(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  r: RetrievalIR,
  row: string,
  hydrateTail: (names: { em: string; rows: string; rootIds: string }) => readonly string[],
  /** The `filters:` option switching off what a widened read's own
   *  retrieval (`… ignoring …`) bypasses; empty for the shared retrieval,
   *  which keeps every schema filter. */
  ignoring: string | null = null,
  /** The context's aggregates — resolves an `exists` quantifier in `r.where`. */
  pool: readonly EnrichedAggregateIR[] = [],
  /** How the root rows are read (`rowReads`). */
  reads: RowReads = rowReads(undefined),
): string {
  const methodName = queryMethodName(ctx, r.name);
  const baseParams = r.params.map((p) => `${N.binding(p.name)}: ${renderModuleType(p.type)}`);
  // The method's own names — its call-site `page` and every local the body
  // declares — step aside for a same-named retrieval param.
  const L = pagedLocalNames(
    ["page", "em", "rows", "rootIds"] as const,
    findParamBindings(r.params),
  );
  const params = [...baseParams, `${L.page}?: { offset?: number; limit?: number }`].join(", ");
  const filter = mikroFilterOrRefuse(r.where, WORK_USER, agg, pool);
  // The declared terms with the `id` tie-break, or `id` alone (`readOrderFor`).
  // Only the first path segment (a direct column) is used in v1 — nested /
  // collection sort paths are gated by validateRetrievals, same as drizzle.
  const orderBy = `, ${mikroOrderBy(agg, readOrderFor(r.sort), codePointSortFields(agg.fields))}`;
  // MikroORM refuses a pessimistic lock outside a transaction, and the database in one
  // that only reads.
  const claim = claimsReadRows(agg)
    ? `, lockMode: ${OWN_MAY_WRITE} ? ${T.MikroLockMode}.PESSIMISTIC_PARTIAL_WRITE : undefined`
    : "";
  return lines(
    `  async ${methodName}(${params}): Promise<${storedRowType(agg, ctx)}[]> {`,
    ...queryLines(
      [
        `    const ${L.rows} = ${reads.many(L.em, `${L.em}.find(${row}, ${filter}, { limit: ${L.page}?.limit, offset: ${L.page}?.offset${orderBy}${claim}${ignoring ? `, ${ignoring}` : ""} })`)};`,
        `    ${T.requestLog}().debug({ event: "find_executed", aggregate: "${agg.name}", find: "${r.name}", rows: ${L.rows}.length });`,
        ...hydrateTail(L),
      ],
      L.em,
    ),
    `  }`,
  );
}

/** A read of an aggregate's root rows, awaited: several, or one or null. */
interface RowReads {
  many(em: string, query: string): string;
  one(em: string, query: string): string;
}

/** With `actorTenant` (the audit store's, `auditEntryActorTenant`) each row's
 *  actor is shown as the tenant that field names may see it. */
function rowReads(actorTenant: string | undefined): RowReads {
  if (actorTenant === undefined)
    return { many: (_em, query) => `await ${query}`, one: (_em, query) => `await ${query}` };
  const resolved = (em: string, rows: string) =>
    `await ${T.resolveRowActors}(${em}, ${rows}, (r) => r.${actorTenant}, this.#work.caller)`;
  return {
    many: (em, query) => resolved(em, `await ${query}`),
    one: (em, query) => `(${resolved(em, `[await ${query}].flatMap((r) => r ?? [])`)})[0] ?? null`,
  };
}

export function renderMikroRepository(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  /** The references into other contexts the save checks. */
  foreign: readonly ForeignProbe[] = [],
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  /** The field naming the tenant whose view decides a row's actor, on the audit
   *  store (`auditEntryActorTenant`). */
  actorTenant?: string,
  /** What the save checks before anything else (`attachCheckLines`). */
  attach: readonly string[] = [],
  /** `agg` is the system's membership table. */
  membership?: MembershipRolePlan,
): string {
  const reads = rowReads(actorTenant);
  // TPH (aggregate-inheritance.md, sharedTable): a concrete subtype is a
  // subclass schema of the base's single-table-inheritance root, so `row` is
  // the concrete's own Row class — the ORM scopes every read, count and native
  // write of it to its `kind` — while `tableRow` is the root the table belongs
  // to.  The read scope (capability filters, tenancy, the TPH subtype guards)
  // is declared once on the schema (mikroorm-schema-filters.ts), so no read
  // below ANDs a predicate or a `kind` by hand; a read states its own `where`
  // and, for `ignoring`, which named filters to switch off.  The discriminator
  // value is only STAMPED on a write, which the ORM does not do for a native
  // insert.
  const pool = ctx.aggregates;
  const kind = discriminatorValue(agg, pool);
  const row = rowRef(heldRowClassOf(agg, ctx));
  const tableRow = servedPerContext(agg) ? row : rowRef(rowClassOf(tableOwnerName(agg, pool)));
  const from = mikroFromRow(agg, ctx);
  /** `<where>[, <options>]` — the call tail of a read. */
  const readArgs = (where: string, options: string | null): string =>
    options ? `${where}, ${options}` : where;
  // `Id[]` reference collections persist in pivot tables, not columns, so they
  // are excluded from the aggregate-row save projection (synced separately).
  // Value-object collections (`<VO>[]`) fold onto one inline jsonb column each,
  // serialised through the shared `serializeField` (VO elements → plain objects,
  // money/id → strings) — the root analogue of the part-collection jsonb column.
  const scalarFields = agg.fields.filter(
    (f) => !isRefCollectionType(f.type) && !isValueCollectionType(f.type),
  );
  const hasContains = (agg.contains ?? []).length > 0;
  // Whether a read loads rows of other tables beside the root's.
  const hasChildren = (agg.associations ?? []).length > 0 || hasContains;
  // What a save writes beside the id, the `kind` and the version it counts: those differ
  // between an INSERT and an UPDATE.
  const columns = withoutCounted(agg, [
    ...scalarFields.flatMap((f) => projectFieldEntries(f, "aggregate", ctx)),
    // Each provenanced field's `<field>_provenance` column reads straight off the domain
    // getter, as in the drizzle root row.
    ...provColumnEntries(agg.fields, "aggregate"),
  ]);
  const columnsFunction = toRowFunction(
    agg,
    `The columns a save of ${agg.name} writes beside its id${savesByVersion(agg) ? " and version" : ""}.`,
    columns,
  );
  /** The row of `instance`: `before` its columns, and its `version` where it has one. */
  const rowOf = (instance: string, before: readonly string[], version?: string): string =>
    `{ ${[
      ...before,
      ...(columns.length > 0 ? [`...${toRow(agg, instance)}`] : []),
      ...(version === undefined ? [] : [`${ROW_VERSION_FIELD}: ${version}`]),
    ].join(", ")} }`;
  const idOf = (instance: string): string => `id: ${instance}.id as string`;
  const inserted = (instance: string, version?: string): string =>
    rowOf(instance, [idOf(instance), ...(kind ? [`kind: ${JSON.stringify(kind)}`] : [])], version);

  const audited = aggregateIsAudited(agg);
  // Versioned optimistic-concurrency save (M-T3.4, default-on) — the MikroORM
  // analogue of the drizzle guarded write (repository-save-builder.ts).  No
  // existing row → `em.insert` seeding `version: 1`.  Existing row → a guarded
  // `em.nativeUpdate` whose WHERE pins `version = expected` and whose SET bumps
  // it; zero affected rows means another request won the race in between →
  // `ConcurrencyError` (mapped to 409 by the shared onError arm).  `expected` is
  // the caller's `expectedVersion` (threaded from the route's `If-Match`) falling
  // back to the just-loaded `aggregate.version`.
  const versioned = savesByVersion(agg);
  const insertProjection = inserted("aggregate", "1");
  // The UPDATE never writes `kind`: the row's discriminator is fixed at insert,
  // and the statement runs through the concrete's Row, which scopes it to that
  // `kind` already.
  const updateData = rowOf("aggregate", [], "expected + 1");
  const insertValues = audited
    ? stampInsertCall(agg, insertProjection, workStamp())
    : insertProjection;
  const updateSet = audited ? stampUpdateCall(agg, updateData, workStamp()) : updateData;
  const versionedRoot = mikroRootUpdate(
    row,
    `${mikroStoredRow(agg, ctx, "aggregate")}, ${ROW_VERSION_FIELD}: expected`,
    updateSet,
  );
  const versionedSaveLines = [
    `    const expected = expectedVersion ?? aggregate.${ROW_VERSION_FIELD};`,
    // The save's statements are scoped by the row's id (and version) alone, so
    // they bypass the read scope: an aggregate the caller loaded `ignoring` a
    // filter must still be savable, and a soft-deleted row must still be found
    // as existing (else the save would INSERT a duplicate key).  The probe asks
    // a primary-key question about the whole table (the root's Row); the
    // UPDATE goes through the concrete's Row, whose discriminator the ORM adds,
    // so a foreign-subtype id matches nothing and raises ConcurrencyError
    // instead of rewriting that row.
    `    if (isNew) {`,
    `      await em.insert(${row}, ${insertValues});`,
    savedVersionOnInsert("      "),
    `    } else {`,
    rootUpdateLine("      ", versionedRoot),
    `      if (${versionedRoot.matchedNone}) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
    savedVersionOnUpdate("      "),
    `    }`,
  ];

  // Save-time preconditions own the write of an aggregate that declares any
  // (the plan fact, `ir/plan/save-preconditions.ts`).
  const guarded = hasSavePreconditions(agg);
  const guardedInsert = inserted("aggregate", versioned ? "1" : undefined);
  const guardedUpdate = versioned
    ? rowOf("aggregate", [], `${STORED_AT} + 1`)
    : toRow(agg, "aggregate");
  const guardedSaveLines = guarded
    ? mikroPreconditionGuardedWrite(agg, ctx, {
        row,
        tableRow,
        insertValues: audited ? stampInsertCall(agg, guardedInsert, workStamp()) : guardedInsert,
        updateSet: audited ? stampUpdateCall(agg, guardedUpdate, workStamp()) : guardedUpdate,
      })
    : [];

  // The id keeps the SET non-empty for an aggregate with no column of its own.
  const unversionedUpdate = rowOf("aggregate", [idOf("aggregate")]);
  const unversionedRoot = mikroRootUpdate(
    row,
    mikroStoredRow(agg, ctx, "aggregate"),
    audited ? stampUpdateCall(agg, unversionedUpdate, workStamp()) : unversionedUpdate,
  );
  const unversionedSaveLines = [
    `    if (isNew) {`,
    `      await em.insert(${row}, ${audited ? stampInsertCall(agg, inserted("aggregate"), workStamp()) : inserted("aggregate")});`,
    `    } else {`,
    rootUpdateLine("      ", unversionedRoot),
    rowLost("      ", unversionedRoot.matchedNone, agg, ctx),
    `    }`,
  ];

  const dbg = (find: string, rowsExpr: string) =>
    `    ${T.requestLog}().debug({ event: "find_executed", aggregate: "${agg.name}", find: "${find}", rows: ${rowsExpr} });`;

  const findMethods = [...(repo?.finds ?? []), ...synthProjectionFinds(agg.name, ctx)].map((f) => {
    const { name } = f;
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
    const baseParams = f.params.map((p) => `${N.binding(p.name)}: ${renderModuleType(p.type)}`);
    const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(", ");
    // The aggregate's scope applies by itself (schema filters); this read's
    // `ignoring` clause switches off the named ones.
    const ignoring = mikroFilterOption(agg, pool, {
      bypassAll: f.bypassAll,
      bypassCaps: f.bypassCaps,
    });
    // The find's OWN predicate reads the declared `currentUser` parameter; the
    // schema filters compare with the caller the manager carries (`managerFor`).  A clause-less find still filters — by its
    // implicit key match.
    const own = f.filter;
    const filter = own
      ? mikroFilterOrRefuse(own, usesUser ? "currentUser" : WORK_USER, agg, pool)
      : "{}";
    // Paged return (`find x(): <Agg> paged`; the auto-`findAll` after M-T2.6):
    // trailing `page`/`pageSize`/`sort`/`dir` controls → a `em.count` +
    // `em.find` with `limit`/`offset`/`orderBy`, wrapped in the paged envelope.
    // Server-side sort is whitelisted to scalar root columns (`sortableFields`);
    // an unknown key falls back to `id` (the stable default order — the route's
    // zod enum already rejects out-of-whitelist keys).  MikroORM aggregates are
    // flat, so no child bulk-load — the page rows hydrate the same way the
    // array branch does.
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
        [
          "em",
          "sortable",
          "sortField",
          "orderBy",
          "total",
          "totalPages",
          "rows",
          "rootIds",
          "items",
        ] as const,
        findParamBindings(f.params),
      );
      // An unwhitelisted `sort` (the route's `""` default) takes the read's
      // declared order (`defaultSortOrder`).
      const codePoint = codePointSortFields(agg.fields);
      const declaredTerms = defaultSortOrder(f.defaultSort);
      const declaredOrder = declaredTerms
        ? mikroOrderTerms(agg, declaredTerms, codePoint)
        : undefined;
      return lines(
        `  async ${name}(${pagedParams}): Promise<{ items: ${storedRowType(agg, ctx)}[]; page: number; pageSize: number; total: number; totalPages: number }> {`,
        ...queryLines(
          [
            // `globalThis.Set`: a model type named `Set` is imported into this module.
            `    const ${L.sortable} = new globalThis.Set<string>([${sortable}]);`,
            `    const ${L.sortField} = ${L.sortable}.has(sort) ? sort : ${declaredOrder ? "null" : '"id"'};`,
            `    const ${L.orderBy}: Record<string, "asc" | "desc">[] = ${declaredOrder ? `${L.sortField} === null ? [${declaredOrder}] : ` : ""}[${mikroClientSortEntry(agg, L.sortField, sortableFields(agg), codePoint)}, ${mikroClientSortTieBreak()}];`,
            `    const ${L.total} = await ${L.em}.count(${row}, ${readArgs(filter, ignoring ? `{ ${ignoring} }` : null)});`,
            `    const ${L.totalPages} = pageSize > 0 ? Math.ceil(${L.total} / pageSize) : 0;`,
            `    const ${L.rows} = ${reads.many(L.em, `${L.em}.find(${row}, ${filter}, { limit: pageSize, offset: (page - 1) * pageSize, ${L.orderBy === "orderBy" ? "orderBy" : `orderBy: ${L.orderBy}`}${ignoring ? `, ${ignoring}` : ""} })`)};`,
            dbg(f.name, `${L.rows}.length`),
            ...assocHydrateBind(agg, ctx, L.em, L.items, "const", "    ", L),
            `    return ${pagedEnvelopeLiteral(L)};`,
          ],
          L.em,
        ),
        `  }`,
      );
    }
    if (isList) {
      const L = pagedLocalNames(["em", "rows", "rootIds"] as const, findParamBindings(f.params));
      return lines(
        `  async ${name}(${params}): Promise<${storedRowType(agg, ctx)}[]> {`,
        ...queryLines(
          [
            `    const ${L.rows} = ${reads.many(L.em, `${L.em}.find(${row}, ${readArgs(filter, ignoring ? `{ ${ignoring} }` : null)})`)};`,
            dbg(f.name, `${L.rows}.length`),
            ...assocHydrateBind(agg, ctx, L.em, "", "return", "    ", L),
          ],
          L.em,
        ),
        `  }`,
      );
    }
    // Single-row find: load the children inline (owner id known) then
    // hydrate, mirroring findById.  Value-object collections need a per-row
    // local too (deserialised off the row's inline jsonb column), so the block
    // form fires for them as well as for associations / contained parts.
    // A must-exist read (`T`) answers the find-absence 404 on a miss, as the
    // drizzle path does; only a `T?` read answers null.
    const optional = f.returnType.kind === "optional" || f.returnType.kind === "union";
    const rowType = optional ? `${storedRowType(agg, ctx)} | null` : storedRowType(agg, ctx);
    const onMiss = optional
      ? "return null"
      : `throw new ${T.AggregateNotFoundError}(${JSON.stringify(FIND_ABSENT_DETAIL)})`;
    if (hasChildren) {
      return lines(
        `  async ${name}(${params}): Promise<${rowType}> {`,
        ...queryLines([
          `    const row = ${reads.one("em", `em.findOne(${row}, ${readArgs(filter, mikroFindOneOptions(agg, f, ignoring))})`)};`,
          `    if (row === null) ${onMiss};`,
          ...assocInlineLoadLines(agg, "em", "row.id", "    "),
          ...containInlineLoadLines(agg, ctx, "em", "row.id", "    "),
          `    return ${from.root("row", "locals")};`,
        ]),
        `  }`,
      );
    }
    return lines(
      `  async ${name}(${params}): Promise<${rowType}> {`,
      ...queryLines([
        `    const row = ${reads.one("em", `em.findOne(${row}, ${readArgs(filter, mikroFindOneOptions(agg, f, ignoring))})`)};`,
        ...(optional
          ? [`    return row === null ? null : ${from.root("row", "locals")};`]
          : [`    if (row === null) ${onMiss};`, `    return ${from.root("row", "locals")};`]),
      ]),
      `  }`,
    );
  });

  // Context `retrieval` query bundles targeting this aggregate (retrieval.md) —
  // `run<Name>(...)` methods (`mikroRetrievalMethod`).  Its rows
  // become instances as those of an array find do; `Id[]` reference collections
  // (associations) bulk-load from their pivot tables via `assocHydrateBind`.
  const retrievalMethods = (ctx.retrievals ?? [])
    .filter(
      (r): r is RetrievalIR => r.targetType.kind === "entity" && r.targetType.name === agg.name,
    )
    .map((r) =>
      mikroRetrievalMethod(
        agg,
        ctx,
        r,
        row,
        (n) => assocHydrateBind(agg, ctx, n.em, "", "return", "    ", n),
        mikroFilterOption(agg, pool, { bypassAll: r.bypassAll, bypassCaps: r.bypassCaps }),
        pool,
        reads,
      ),
    );

  // Child rows of the owner: its pivot rows and contained rows.
  const deleteCleanup = (): string[] => [
    ...(agg.associations ?? []).map(
      (a) =>
        `    await em.nativeDelete(${rowRef(joinRowClassOf(a))}, { ${mikroChildTenant(agg, "delete")}${joinColumnName(a.ownerFk)}: id as string });`,
    ),
    ...(hasContains ? containCascadeDeleteLines(agg, ctx, "em", "id as string", "    ") : []),
  ];

  const deleteMethod = canonicalDestroy(agg)
    ? guarded
      ? lines(
          ...mikroPreconditionDeleteMethod(agg, ctx, {
            idType: `${TT.Ids}.${agg.name}Id`,
            row,
            cleanup: deleteCleanup(),
          }),
        )
      : deletesByRowVersion(agg)
        ? lines(
            ...mikroRowVersionDeleteMethod(agg, ctx, {
              idType: `${TT.Ids}.${agg.name}Id`,
              row,
              cleanup: deleteCleanup(),
            }),
          )
        : hasChildren
          ? lines(
              `  async #delete(id: ${TT.Ids}.${agg.name}Id${tenantOfDelete(agg, ctx).param}): Promise<void> {`,
              ...deleteLines(
                [
                  // The root goes first, as a save locks it first: the other order
                  // deadlocks with a save that is writing the parts.
                  ...mikroDeleteLines(
                    "    ",
                    agg,
                    ctx,
                    `await em.nativeDelete(${row}, { ${mikroStoredRow(agg, ctx, "delete")} }, { filters: false })`,
                  ),
                ],
                deleteCleanup(),
              ),
              `  }`,
            )
          : lines(
              `  async #delete(id: ${TT.Ids}.${agg.name}Id${tenantOfDelete(agg, ctx).param}): Promise<void> {`,
              ...queryLines([
                ...mikroDeleteLines(
                  "    ",
                  agg,
                  ctx,
                  `await em.nativeDelete(${row}, { ${mikroStoredRow(agg, ctx, "delete")} }, { filters: false })`,
                ),
              ]),
              `  }`,
            )
    : "";

  const builtinStore = agg.builtin && runtimeTableStore(agg.name) !== undefined;
  const authoredSaveLines = () => [
    saveOpening(agg, ctx, clientVersionParam(agg)),
    ...attach,
    pendingEventsLine(agg),
    versioned && savedVersionDecl("    "),
    ...refPortLines(agg, ctx, foreign, "mikroorm"),
    ...saveTransactionLines(agg, [
      // Reference admission first, so a refused reference writes nothing.
      ...(membership ? mikroInviteGuardLines(membership) : []),
      ...mikroRefAdmissionLines(agg, ctx, foreign),
      ...(guarded ? guardedSaveLines : versioned ? versionedSaveLines : unversionedSaveLines),
      ...childTableWrites(
        agg,
        ctx,
        mikroChildWrites(agg, ctx),
        "    ",
        versioned ? "savedVersion" : undefined,
      ),
    ]),
    versioned && applySavedVersion("    "),
    `    ${T.requestLog}().debug({ event: "repository_save", aggregate: "${agg.name}", id: aggregate.id as string });`,
    `  }`,
  ];

  const body = lines(
    `export class ${agg.name}Repository implements ${implementedPorts(agg.name)} {`,
    ...mikroWorkMembers(database),
    "",
    ...partsReadMethod(agg, ctx, {
      db: "em",
      type: TT.EntityManager,
      lists: false,
      body: containInlineLoadLines(agg, ctx, "em", "id as string", "    "),
    }),
    `  async findById(id: ${TT.Ids}.${agg.name}Id): Promise<${storedRowType(agg, ctx)} | null> {`,
    ...queryLines([
      `    const row = ${reads.one("em", `em.findOne(${row}, { id: id as string })`)};`,
      `    if (row === null) {`,
      `      ${T.requestLog}().debug({ event: "aggregate_loaded", aggregate: "${agg.name}", id: id as string, found: false });`,
      `      return null;`,
      `    }`,
      ...assocInlineLoadLines(agg, "em", "id as string", "    "),
      ...(keepsRowsBelow(agg)
        ? partsBelowLines(agg, ctx, {
            indent: "    ",
            work: "this.#work",
            version: loadedVersion(agg, ctx, "row"),
            db: "em",
            lists: false,
          })
        : []),
      ...loadedRootLines(agg, ctx, from, { indent: "    ", row: "row", work: "this.#work" }),
      `    ${T.requestLog}().debug({ event: "aggregate_loaded", aggregate: "${agg.name}", id: id as string, found: true });`,
      `    return loaded;`,
    ]),
    `  }`,
    "",
    ...mikroGetByIdLines(agg, ctx, `${TT.Ids}.${agg.name}Id`, row),
    "",
    `  async findManyByIds(ids: ${TT.Ids}.${agg.name}Id[]): Promise<${storedRowType(agg, ctx)}[]> {`,
    `    if (ids.length === 0) return [];`,
    ...queryLines([
      `    const rows = ${reads.many("em", `em.find(${row}, { id: { $in: ids as string[] } })`)};`,
      ...assocHydrateBind(agg, ctx, "em", "", "return", "    "),
    ]),
    `  }`,
    "",
    ...(builtinStore ? mikroBuiltinSaveLines(agg, ctx, row) : authoredSaveLines()),
    deleteMethod ? "" : null,
    deleteMethod || null,
    "",
    removeMethod(agg, ctx),
    ...insertAllMember(
      agg,
      ctx,
      `this.#query((em) => em.insertMany(${row}, ROWS))`,
      inserted("entry", versioned ? `entry.${ROW_VERSION_FIELD}` : undefined),
    ),
    ...findMethods.flatMap((m) => ["", m]),
    ...retrievalMethods.flatMap((m) => ["", m]),
    `}`,
  );

  const rowsBelow = [
    ...rowsBelowFunction(agg, ctx, mikroChildWrites(agg, ctx).partRow),
    // The kept rows of a part hold no lists: those are rows of their own.
    ...partsBelowFunction(agg, ctx, false, fromKeptRows(agg, ctx)),
  ];
  const rowFunctions = calledFunctions(
    [...from.functions, ...fromKeptRows(agg, ctx).functions, columnsFunction],
    [...rowsBelow, body].join("\n"),
  );
  return (
    lines(
      ...repositoryHeader(agg),
      "",
      // The refusal a reference-admission probe miss throws (ref-admission.ts).
      ...refAdmissionHelper(agg, ctx, foreign),
      ...rowFunctions,
      ...rowsBelow,
      body,
      "",
    ) + "\n"
  );
}

/** The `save` of a built-in over a runtime table: it writes no fields.  It
 *  applies the runtime effect the operation asked for (`BuiltinOperation.effect`)
 *  to the one row it loaded, within the entity's row filter.  A row that stopped being
 *  this aggregate's since it was loaded (a dead letter another caller retried meanwhile)
 *  is left alone, and the caller hears that it is not there, as one who asks a moment
 *  later does. */
function mikroBuiltinSaveLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  row: string,
): string[] {
  const { fields, operations } = builtinDescriptor(agg.name);
  const propOf = (column: string): string =>
    fields.find((f) => f.column === column)?.name ?? camelizeSnake(column);
  const where = `{ id: aggregate.id as string }`;
  const arms = operations.map((op, i) => {
    const stmt =
      op.effect.kind === "delete"
        ? `nativeDelete(${row}, ${where})`
        : `nativeUpdate(${row}, ${where}, { ${Object.entries(op.effect.set)
            .map(([column, v]) => `${propOf(column)}: ${v === null ? "null" : String(v)}`)
            .join(", ")} })`;
    return [
      `    ${i === 0 ? "" : "} else "}if (effect === ${JSON.stringify(op.name)}) {`,
      `      done = await em.${stmt};`,
    ];
  });
  return [
    saveOpening(agg, ctx),
    `    const effect = aggregate.pullRuntimeEffect();`,
    ...queryLines([
      `    let done: number | undefined;`,
      ...arms.flat(),
      `    }`,
      `    if (done === 0) ${tsNotFoundThrow(agg.name, "aggregate.id")}`,
      `    ${T.requestLog}().debug({ event: "repository_save", aggregate: "${agg.name}", id: aggregate.id as string });`,
    ]),
    `  }`,
  ];
}
