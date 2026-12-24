// -------------------------------------------------------------------------
// Relational-shape repository — the default persistence shape: join-table
// association load/save, value-collection rows, entity-part / nested-
// containment hydration + cascade delete, and the TPC/TPH inheritance base
// readers (inheritance storage only applies to the relational shape).
// Split out of mikroorm.ts by packet 2.6 (wave-2) — mechanical move, no
// logic change.
// -------------------------------------------------------------------------

import { readOrderFor } from "../../../ir/enrich/read-scope.js";
import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import { claimsReadRows } from "../../../ir/plan/delivery.js";
import { hasSavePreconditions } from "../../../ir/plan/index.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import type { MembershipRolePlan } from "../../../ir/plan/membership-role.js";
import { queryMethodName } from "../../../ir/plan/query-method.js";
import { codePointSortFields } from "../../../ir/plan/sort-order.js";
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
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import { defaultSortOrder, sortableFields } from "../../../ir/util/sortable-fields.js";
import { isValueCollectionType, valueCollectionsFor } from "../../../ir/util/value-collections.js";
import { builtinDescriptor, runtimeTableStore } from "../../../util/builtin-aggregates.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { FIND_ABSENT_DETAIL } from "../../../util/repository-contract.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { tsImportSlot } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { joinColumnName } from "../emit.js";
import { mikroInviteGuardLines } from "../invite-guard.js";
import { aggregateModule, authModule, barrel, NODE_MODULES, obsModule } from "../layout.js";
import { markedWrites, saveOpening, storedRowType } from "../marked-rows.js";
import { ownHandle } from "../own-handle.js";
import { findParamBindings, pagedEnvelopeLiteral, pagedLocalNames } from "../paged-locals.js";
import { synthProjectionFinds } from "../projection-finds.js";
import {
  admittedTargets,
  type ForeignProbe,
  mikroRefAdmissionLines,
  refAdmissionHelper,
  refPortLines,
} from "../ref-admission.js";
import { renderTsType } from "../render-expr.js";
import { deserializeField } from "../repository-document-builder.js";
import { hydrateRootExpr } from "../repository-find-builder.js";
import { hydrateEntityExpr } from "../repository-find-hydrate.js";
import { deletesByRowVersion } from "../repository-guarded-write.js";
import { repoPortImportSlot, repoPortRef } from "../repository-port-builder.js";
import {
  projectFieldEntries,
  projectionObject,
  provColumnEntries,
  valueCollectionRows,
} from "../repository-save-builder.js";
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
  insertStampEntries,
  stampImportLine,
  stampInsertCall,
  stampUpdateCall,
  stampUpsertCall,
  updateStampEntries,
} from "./audit-stamp.js";
import {
  MIKRO_OUTBOX_DRAIN_LINES,
  mikroOutboxRecordLine,
  mikroSaveTxLines,
} from "./mikroorm-config.js";
import {
  joinRowClassOf,
  partRowClassOf,
  rowClassOf,
  valueCollectionRowClassOf,
} from "./mikroorm-entities.js";
import { AMBIENT_PRINCIPAL, mikroFilterOrRefuse, mikroGetByIdLines } from "./mikroorm-filter.js";
import {
  mikroPreconditionDeleteMethod,
  mikroPreconditionGuardedWrite,
  mikroRowVersionDeleteMethod,
} from "./mikroorm-guarded-write.js";
import { mikroFilterOption } from "./mikroorm-schema-filters.js";
import {
  maskUserImport,
  mikroClientSortEntry,
  mikroClientSortTieBreak,
  mikroFindOneOptions,
  mikroOrderBy,
  mikroOrderTerms,
  rowRef,
  usesRawFragment,
} from "./mikroorm-shared.js";
import { camelizeSnake } from "./schema.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// `Id[]` reference-collection associations (many-to-many pivot tables).  The
// domain aggregate carries the collection as a bare `<field>` in `_rehydrate`
// (hydrateRootExpr emits `${f.name}`), so each read loads the target-id list
// from the pivot table into that local; the save does a full-list replace (set
// semantics — delete every owner row, insert the current list).  Mirrors the
// drizzle join-table path; the aggregate delete also clears the owner's pivot
// rows.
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
    const rows = `${a.fieldName}JoinRows`;
    const map = `${a.fieldName}ByOwner`;
    return [
      `${indent}const ${rows} = ${ids}.length === 0 ? [] : await ${emVar}.find(${jc}, { ${oc}: { $in: ${ids} } }, { orderBy: { ${oc}: "asc", ${tc}: "asc" } });`,
      `${indent}const ${map} = new Map<string, ${TT.Ids}.${a.targetAgg}Id[]>();`,
      `${indent}for (const jr of ${rows}) {`,
      `${indent}  const list = ${map}.get(jr.${oc}) ?? [];`,
      `${indent}  list.push(${T.Ids}.${a.targetAgg}Id(jr.${tc}));`,
      `${indent}  ${map}.set(jr.${oc}, list);`,
      `${indent}}`,
    ];
  });
}

/** Per-row `const <field> = <field>ByOwner.get(row.id) ?? [];` decls. */

function assocRowDeclLines(agg: EnrichedAggregateIR, rowVar: string, indent: string): string[] {
  return (agg.associations ?? []).map(
    (a) => `${indent}const ${a.fieldName} = ${a.fieldName}ByOwner.get(${rowVar}.id) ?? [];`,
  );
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
    return `${indent}const ${a.fieldName} = (await ${emVar}.find(${jc}, { ${oc}: ${ownerIdExpr} }, { orderBy: { ${tc}: "asc" } })).map((jr) => ${T.Ids}.${a.targetAgg}Id(jr.${tc}));`;
  });
}

/** Full-list-replace save of every association's pivot rows (set semantics). */

function assocSaveLines(agg: EnrichedAggregateIR, emVar: string, indent: string): string[] {
  return (agg.associations ?? []).flatMap((a) => {
    const jc = rowRef(joinRowClassOf(a));
    const oc = joinColumnName(a.ownerFk);
    const tc = joinColumnName(a.targetFk);
    return [
      `${indent}// Full-list replace of the '${a.fieldName}' reference set.`,
      `${indent}await ${emVar}.nativeDelete(${jc}, { ${oc}: aggregate.id as string });`,
      `${indent}for (const t of aggregate.${a.fieldName}) {`,
      `${indent}  await ${emVar}.insert(${jc}, { ${oc}: aggregate.id as string, ${tc}: t as string });`,
      `${indent}}`,
    ];
  });
}

/** The array-hydration statement(s) binding `rows` → `${targetVar}`.  With
 *  associations it bulk-loads the pivot maps and assembles each row's list in a
 *  block; without, it stays the byte-identical single `.map(...)`. */
/** The value-object collection fields of an aggregate (`<VO>[]` root fields) —
 *  each stored INLINE as one jsonb column on the owner row. */

export function valueCollFieldsOf(agg: EnrichedAggregateIR): FieldIR[] {
  return agg.fields.filter((f) => isValueCollectionType(f.type));
}

/** Per-row value-collection decls binding `<field>` from the owner row's inline
 *  jsonb column (`const lineItems = (row.lineItems ?? []).map((x) => new Money(
 *  Number(x.amount), x.currency));`).  No DB round-trip — the array rides on the
 *  root row, so this is pure deserialisation.  The value-collection analogue of
 *  `assocRowDeclLines`; empty for an aggregate without VO collections, so the
 *  output stays byte-identical. */

function valueCollRowDeclLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  rowVar: string,
  indent: string,
): string[] {
  return valueCollFieldsOf(agg).map(
    (f) => `${indent}const ${f.name} = ${deserializeField(f.type, `${rowVar}.${f.name}`, ctx)};`,
  );
}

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
  const hy = hydrateRootExpr(agg, "row", ctx);
  const head = keyword === "return" ? "return" : `const ${targetVar} =`;
  const hasValueColls = valueCollFieldsOf(agg).length > 0;
  const hasChildren =
    (agg.associations ?? []).length > 0 || (agg.contains ?? []).length > 0 || hasValueColls;
  if (!hasChildren) {
    return [`${indent}${head} ${rows}.map((row) => ${hy});`];
  }
  return [
    `${indent}const ${rootIds} = ${rows}.map((r) => r.id);`,
    ...assocMapLoadLines(agg, emVar, indent, rootIds),
    ...containMapLoadLines(agg, ctx, emVar, indent, rootIds),
    `${indent}${head} ${rows}.map((row) => {`,
    ...assocRowDeclLines(agg, "row", `${indent}  `),
    ...containRowDeclLines(agg, "row", `${indent}  `),
    ...valueCollRowDeclLines(agg, ctx, "row", `${indent}  `),
    `${indent}  return ${hy};`,
    `${indent}});`,
  ];
}

// ---------------------------------------------------------------------------
// Contained entity parts (`contains <name>: <Part>[]` / singular).  Relational
// shape: each part is a parent-scoped `<Part>Row` child table.  Mirrors the
// `Id[]` association machinery — bulk-load into a `<name>ByParent` map on the
// array reads, inline-load on findById, diff-sync on save.  The domain root
// hydrates each containment from a bare `<name>` local (hydrateRootExpr), so
// these helpers just supply those locals.  NESTED parts (part-in-part) recurse
// (deepest-first loads / tree-position-stamped saves / cascade deletes), and a
// COLLECTION field on a part folds into one jsonb column — so the full
// containment tree round-trips (validator only gates event-sourced /
// aggregate-inheritance participants, which have no relational child-table home).
// ---------------------------------------------------------------------------

/** The entity part a containment names (undefined if malformed — validator-
 *  gated, so callers no-op). */

function partForContainment(agg: EnrichedAggregateIR, c: ContainmentIR): EntityPartIR | undefined {
  return (agg.parts ?? []).find((p) => p.name === c.partName);
}

/** The MikroORM part hydrate — `hydrateEntityExpr` with the collection-field
 *  override wired in: a part's array field is stored as one serialised jsonb
 *  column, so it (de)serialises through the shared `deserializeField` (VO/id/
 *  money elements reconstructed) rather than the drizzle native-array
 *  passthrough.  For a part with no collection field this is byte-identical to a
 *  bare `hydrateEntityExpr` (the override never fires). */

/** A part's row entity. */
const partRow = (part: string): string => rowRef(partRowClassOf(part));

function mikroHydrateEntity(
  part: EntityPartIR,
  rowVar: string,
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string {
  return hydrateEntityExpr(part, rowVar, agg, ctx, {
    collectionField: (f, rv) =>
      isValueCollectionType(f.type) ? deserializeField(f.type, `${rv}.${f.name}`, ctx) : undefined,
  });
}

/** Save projection for a child part row — `{ id, parentId, <fields> }`,
 *  reusing the shared field projector so the columns match the Row entity.
 *
 *  A NESTED part (part-in-part) is stamped from TREE POSITION instead of the
 *  object's own `parentId`: a freshly-built nested part has no reliable
 *  construction-time parentId (a `new Label` inside a `new Shipment` has no
 *  shipment id yet), so the recursive save passes the enclosing loop variable's
 *  id as `parentIdExpr` — mirroring the drizzle `entityProjection` FK-stamp
 *  rule.  A COLLECTION field folds into one jsonb column, serialised through the
 *  shared `serializeField` (the MikroORM json column stores the plain value
 *  directly — VOs flattened to plain objects, ids/money to strings). */

function partProjection(
  part: EntityPartIR,
  varExpr: string,
  ctx: EnrichedBoundedContextIR,
  parentIdExpr?: string,
): string {
  return projectionObject(varExpr, [
    { fieldName: "id", expr: `${varExpr}.id as string` },
    { fieldName: "parentId", expr: parentIdExpr ?? `${varExpr}.parentId as string` },
    ...part.fields.flatMap((f) =>
      isValueCollectionType(f.type) ? [] : projectFieldEntries(f, varExpr, ctx),
    ),
  ]);
}

/** Recursively bulk-load a part's OWN nested containments (part-in-part) into
 *  per-direct-parent `<name>ByParent` maps keyed by the child row's id, emitted
 *  BEFORE the `hydrateEntityExpr` that references them.  `rowsVar` is the parent
 *  level's already-loaded rows array local.  Deepest-first: each level loads its
 *  rows (`parentId $in <parent ids>`), recurses to build grandchild maps, then
 *  groups its own rows (whose hydrate now finds the grandchild maps in scope).
 *  Empty for a leaf part, so single-level output is byte-identical.  The
 *  MikroORM analogue of the drizzle `nestedContainLoads`. */

function nestedContainMikroLoads(
  part: EntityPartIR,
  rowsVar: string,
  emVar: string,
  indent: string,
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string[] {
  return part.contains.flatMap((nc) => {
    const ncPart = partForContainment(agg, nc);
    if (!ncPart) return [];
    const ncRow = partRow(ncPart.name);
    const rowsLocal = `${nc.name}Rows`;
    const out = [
      `${indent}const ${rowsLocal} = ${rowsVar}.length === 0 ? [] : await ${emVar}.find(${ncRow}, { parentId: { $in: ${rowsVar}.map((r) => r.id) } }, { orderBy: { parentId: "asc", id: "asc" } });`,
      ...nestedContainMikroLoads(ncPart, rowsLocal, emVar, indent, agg, ctx),
    ];
    if (nc.collection) {
      out.push(
        `${indent}const ${nc.name}ByParent = new Map<string, ${ncPart.name}[]>();`,
        `${indent}for (const r of ${rowsLocal}) {`,
        `${indent}  const list = ${nc.name}ByParent.get(r.parentId) ?? [];`,
        `${indent}  list.push(${mikroHydrateEntity(ncPart, "r", agg, ctx)});`,
        `${indent}  ${nc.name}ByParent.set(r.parentId, list);`,
        `${indent}}`,
      );
    } else {
      out.push(
        `${indent}const ${nc.name}ByParent = new Map<string, ${ncPart.name}>();`,
        `${indent}for (const r of ${rowsLocal}) {`,
        `${indent}  if (${nc.name}ByParent.has(r.parentId)) continue;`,
        `${indent}  ${nc.name}ByParent.set(r.parentId, ${mikroHydrateEntity(ncPart, "r", agg, ctx)});`,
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
  return (agg.contains ?? []).flatMap((c) => {
    const part = partForContainment(agg, c);
    if (!part) return [];
    const prow = partRow(part.name);
    // A part with its OWN nested containments must materialise its child rows
    // into a local so `nestedContainMikroLoads` can build the `<nc>ByParent`
    // maps the hydrate references; a leaf part keeps the byte-identical inline
    // form.
    const hasNested = part.contains.length > 0;
    if (c.collection) {
      if (!hasNested)
        return [
          `${indent}const ${c.name} = (await ${emVar}.find(${prow}, { parentId: ${ownerIdExpr} }, { orderBy: { id: "asc" } })).map((r) => ${mikroHydrateEntity(part, "r", agg, ctx)});`,
        ];
      const rows = `${c.name}Rows`;
      return [
        `${indent}const ${rows} = await ${emVar}.find(${prow}, { parentId: ${ownerIdExpr} }, { orderBy: { id: "asc" } });`,
        ...nestedContainMikroLoads(part, rows, emVar, indent, agg, ctx),
        `${indent}const ${c.name} = ${rows}.map((r) => ${mikroHydrateEntity(part, "r", agg, ctx)});`,
      ];
    }
    if (!hasNested)
      return [
        `${indent}const ${c.name}Row = await ${emVar}.findOne(${prow}, { parentId: ${ownerIdExpr} });`,
        `${indent}const ${c.name} = ${c.name}Row === null ? null : ${mikroHydrateEntity(part, `${c.name}Row`, agg, ctx)};`,
      ];
    const rows = `${c.name}Rows`;
    return [
      `${indent}const ${rows} = await ${emVar}.find(${prow}, { parentId: ${ownerIdExpr} }, { orderBy: { id: "asc" } });`,
      ...nestedContainMikroLoads(part, rows, emVar, indent, agg, ctx),
      `${indent}const ${c.name} = ${rows}.length === 0 ? null : ${mikroHydrateEntity(part, `${rows}[0]!`, agg, ctx)};`,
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
  return (agg.contains ?? []).flatMap((c) => {
    const part = partForContainment(agg, c);
    if (!part) return [];
    const prow = partRow(part.name);
    const rows = `${c.name}Rows`;
    const map = `${c.name}ByParent`;
    const elemT = c.collection ? `${part.name}[]` : part.name;
    // Load this containment's rows, then (for a part with its OWN nested
    // containments) recursively build the child `<nc>ByParent` maps BEFORE the
    // grouping hydrate references them.  Empty for a leaf part → byte-identical
    // single-level output.
    const rowsDecl = `${indent}const ${rows} = ${ids}.length === 0 ? [] : await ${emVar}.find(${prow}, { parentId: { $in: ${ids} } }, { orderBy: { parentId: "asc", id: "asc" } });`;
    const nested = nestedContainMikroLoads(part, rows, emVar, indent, agg, ctx);
    const mapDecl = `${indent}const ${map} = new Map<string, ${elemT}>();`;
    if (c.collection) {
      return [
        rowsDecl,
        ...nested,
        mapDecl,
        `${indent}for (const r of ${rows}) {`,
        `${indent}  const list = ${map}.get(r.parentId) ?? [];`,
        `${indent}  list.push(${mikroHydrateEntity(part, "r", agg, ctx)});`,
        `${indent}  ${map}.set(r.parentId, list);`,
        `${indent}}`,
      ];
    }
    return [
      rowsDecl,
      ...nested,
      mapDecl,
      `${indent}for (const r of ${rows}) ${map}.set(r.parentId, ${mikroHydrateEntity(part, "r", agg, ctx)});`,
    ];
  });
}

/** Per-row containment decls binding `<name>` from the bulk `<name>ByParent`
 *  map (the array-read analogue of `assocRowDeclLines`). */

function containRowDeclLines(agg: EnrichedAggregateIR, rowVar: string, indent: string): string[] {
  return (agg.contains ?? []).map(
    (c) =>
      `${indent}const ${c.name} = ${c.name}ByParent.get(${rowVar}.id) ?? ${c.collection ? "[]" : "null"};`,
  );
}

/** Diff-sync each containment's child rows on save: delete the rows the owner no
 *  longer holds, upsert the current set (id is the PK), then RECURSE into each
 *  part's own nested containments keyed by that part instance's id.  The
 *  MikroORM analogue of the drizzle `syncContain`: the locals are named after the
 *  part and numbered for `spellLocals`, and a NESTED part's `parentId`
 *  is stamped from tree position (the enclosing loop variable's id) rather than
 *  the object's own — a freshly-built nested part has no reliable parentId. */

function containSaveLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  emVar: string,
  indent: string,
): string[] {
  let syncs = 0;
  const sync = (
    containments: readonly ContainmentIR[],
    ownerExpr: string,
    ownerIdExpr: string,
    ind: string,
    depth: number,
  ): string[] =>
    containments.flatMap((c) => {
      const part = partForContainment(agg, c);
      if (!part) return [];
      const prow = partRow(part.name);
      const nth = syncs++;
      const existing = `__existing${N.type(c.name)}__${nth}`;
      const currentIds = `__current${part.name}Ids__${nth}`;
      const loopVar = `__${N.stem(part.name)}__${nth}`;
      const rowVar = `__${N.stem(part.name)}Row__${nth}`;
      const itemsRef = c.collection
        ? `${ownerExpr}.${N.prop(c.name)}`
        : `(${ownerExpr}.${N.prop(c.name)} ? [${ownerExpr}.${N.prop(c.name)}] : [])`;
      // Root-level part keeps its own `parentId`; a nested part FKs to the
      // enclosing loop variable's id (tree position).
      const parentIdExpr = depth === 0 ? undefined : `${ownerExpr}.id as string`;
      return [
        `${ind}// Full child sync of the '${c.name}' containment.`,
        `${ind}const ${existing} = await ${emVar}.find(${prow}, { parentId: ${ownerIdExpr} });`,
        `${ind}const ${currentIds} = new globalThis.Set(${itemsRef}.map((e) => e.id as string));`,
        `${ind}for (const ${rowVar} of ${existing}) {`,
        `${ind}  if (!${currentIds}.has(${rowVar}.id)) await ${emVar}.nativeDelete(${prow}, { id: ${rowVar}.id });`,
        `${ind}}`,
        `${ind}for (const ${loopVar} of ${itemsRef}) {`,
        `${ind}  await ${emVar}.upsert(${prow}, ${partProjection(part, loopVar, ctx, parentIdExpr)});`,
        ...mikroValueCollectionSyncLines(
          part,
          loopVar,
          `${loopVar}.id as string`,
          emVar,
          `${ind}  `,
          ctx,
          true,
        ),
        ...sync(part.contains, loopVar, `${loopVar}.id as string`, `${ind}  `, depth + 1),
        `${ind}}`,
      ];
    });
  return sync(agg.contains ?? [], "aggregate", "aggregate.id as string", indent, 0);
}

/** Replace each value-object collection of `owner` (the root or an entity
 *  part) in its child table: delete the owner's rows, then insert the current
 *  list with its ordinals — the rows `valueCollectionRows` derives for both node
 *  adapters. */
function mikroValueCollectionSyncLines(
  owner: { name: string; fields: readonly FieldIR[] },
  ownerExpr: string,
  ownerIdExpr: string,
  emVar: string,
  indent: string,
  ctx: EnrichedBoundedContextIR,
  isPart = false,
): string[] {
  return valueCollectionRows(owner, ownerExpr, ownerIdExpr, ctx, isPart).flatMap(
    ({ vc, list, items, rowFields }) => {
      const cls = rowRef(valueCollectionRowClassOf(vc));
      return [
        `${indent}await ${emVar}.nativeDelete(${cls}, { parentId: ${ownerIdExpr} });`,
        `${indent}const ${list} = ${items} ?? [];`,
        `${indent}if (${list}.length > 0) await ${emVar}.insertMany(${cls}, ${list}.map((e, i) => ({ ${rowFields} })));`,
      ];
    },
  );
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
  emVar: string,
  parentIdValue: string,
  indent: string,
): string[] {
  return containCascade(agg, agg.contains ?? [], emVar, parentIdValue, indent, { next: 0 });
}

function containCascade(
  agg: EnrichedAggregateIR,
  containments: readonly ContainmentIR[],
  emVar: string,
  parentIdValue: string,
  indent: string,
  /** Numbers the id lists of one method for `spellLocals`. */
  numbers: { next: number },
): string[] {
  return containments.flatMap((c) => {
    const part = partForContainment(agg, c);
    if (!part) return [];
    const prow = partRow(part.name);
    if (part.contains.length === 0) {
      return [`${indent}await ${emVar}.nativeDelete(${prow}, { parentId: ${parentIdValue} });`];
    }
    const idsVar = `__${N.stem(part.name)}Ids__${numbers.next++}`;
    return [
      `${indent}const ${idsVar} = (await ${emVar}.find(${prow}, { parentId: ${parentIdValue} })).map((r) => r.id);`,
      ...containCascade(agg, part.contains, emVar, `{ $in: ${idsVar} }`, indent, numbers),
      `${indent}await ${emVar}.nativeDelete(${prow}, { parentId: ${parentIdValue} });`,
    ];
  });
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
  const baseParams = r.params.map((p) => `${N.binding(p.name)}: ${renderTsType(p.type)}`);
  // The method's own names — its call-site `page` and every local the body
  // declares — step aside for a same-named retrieval param.
  const L = pagedLocalNames(
    ["page", "em", "rows", "rootIds"] as const,
    findParamBindings(r.params),
  );
  const params = [...baseParams, `${L.page}?: { offset?: number; limit?: number }`].join(", ");
  const filter = mikroFilterOrRefuse(r.where, AMBIENT_PRINCIPAL, agg.associations, pool);
  // The declared terms with the `id` tie-break, or `id` alone (`readOrderFor`).
  // Only the first path segment (a direct column) is used in v1 — nested /
  // collection sort paths are gated by validateRetrievals, same as drizzle.
  const orderBy = `, ${mikroOrderBy(readOrderFor(r.sort), codePointSortFields(agg.fields))}`;
  // MikroORM takes a pessimistic lock only inside a transaction.
  const claim = claimsReadRows(agg)
    ? `, lockMode: ${L.em}.isInTransaction() ? ${T.MikroLockMode}.PESSIMISTIC_PARTIAL_WRITE : undefined`
    : "";
  return lines(
    `  async ${methodName}(${params}): Promise<${storedRowType(agg, ctx)}[]> {`,
    `    const ${L.em} = this.em.fork({ keepTransactionContext: true });`,
    `    const ${L.rows} = ${reads.many(L.em, `${L.em}.find(${row}, ${filter}, { limit: ${L.page}?.limit, offset: ${L.page}?.offset${orderBy}${claim}${ignoring ? `, ${ignoring}` : ""} })`)};`,
    `    requestLog().debug({ event: "find_executed", aggregate: "${agg.name}", find: "${r.name}", rows: ${L.rows}.length });`,
    ...hydrateTail(L),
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
    `await ${T.resolveRowActors}(${em}, ${rows}, (r) => r.${actorTenant})`;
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
  const row = rowRef(rowClassOf(agg.name));
  const tableRow = rowRef(rowClassOf(tableOwnerName(agg, pool)));
  const kindProjection = kind ? [{ fieldName: "kind", expr: JSON.stringify(kind) }] : [];
  const hydrate = (rowVar: string) => hydrateRootExpr(agg, rowVar, ctx);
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
  const valueCollFields = valueCollFieldsOf(agg);
  const hasAssocs = (agg.associations ?? []).length > 0;
  const hasContains = (agg.contains ?? []).length > 0;
  const hasValueColls = valueCollFields.length > 0;
  const hasChildren = hasAssocs || hasContains;
  // Whether a read must declare per-row hydrate locals before the `_rehydrate`
  // (associations / contained parts / value-object collections all bind a bare
  // `<field>` local `hydrateRootExpr` references).  A plain flat aggregate has
  // none, so its single-row reads stay the byte-identical inline expression.
  const hasHydrateLocals = hasChildren || hasValueColls;
  // The id (primary key) leads the upsert payload — `projectFieldEntries`
  // covers only the declared fields, so it's prepended explicitly (matching
  // the drizzle save row).
  // Co-located provenance sidecar (provenance.md): each provenanced field's
  // `<field>_provenance` jsonb column reads straight off the domain getter, the
  // same shared entries the drizzle root projection uses.  Empty for a plain
  // aggregate → byte-identical mikro output.
  const provEntries = provColumnEntries(agg.fields, "aggregate");
  const saveProjection = projectionObject("aggregate", [
    { fieldName: "id", expr: "aggregate.id as string" },
    ...kindProjection,
    ...scalarFields.flatMap((f) => projectFieldEntries(f, "aggregate", ctx)),
    ...provEntries,
  ]);

  // Persist-time audit stamping (node-persist-time-auditing): on an audited
  // aggregate the upsert payload is wrapped in `stampInsert(...)` so the audit
  // columns are filled from the ambient request principal at save time, and
  // the create-only columns (createdAt/createdBy — insert-set minus update-set)
  // are excluded from the conflict UPDATE via `onConflictExcludeFields`, so a
  // re-save leaves them at their on-disk values (immutable).  A non-audited
  // aggregate keeps the byte-identical bare upsert.
  const audited = aggregateIsAudited(agg);
  const upsertCall = audited
    ? (() => {
        const updateFields = new Set(updateStampEntries(agg).map((e) => e.field));
        const createOnly = insertStampEntries(agg)
          .map((e) => e.field)
          .filter((f) => !updateFields.has(f));
        const opts =
          createOnly.length > 0
            ? `, { onConflictExcludeFields: [${createOnly.map((f) => JSON.stringify(f)).join(", ")}] }`
            : "";
        return [
          ...(hasUpdateOnlyStamps(agg)
            ? [
                `    const existed = (await em.count(${tableRow}, { id: aggregate.id as string }, { filters: false })) > 0;`,
              ]
            : []),
          `    await em.upsert(${row}, ${stampUpsertCall(agg, saveProjection, "existed")}${opts});`,
        ].join("\n");
      })()
    : `    await em.upsert(${row}, ${saveProjection});`;

  // Versioned optimistic-concurrency save (M-T3.4, default-on) — the MikroORM
  // analogue of the drizzle guarded write (repository-save-builder.ts).  No
  // existing row → `em.insert` seeding `version: 1`.  Existing row → a guarded
  // `em.nativeUpdate` whose WHERE pins `version = expected` and whose SET bumps
  // it; zero affected rows means another request won the race in between →
  // `ConcurrencyError` (mapped to 409 by the shared onError arm).  `expected` is
  // the caller's `expectedVersion` (threaded from the route's `If-Match`) falling
  // back to the just-loaded `aggregate.version`.
  const versioned = rowVersionGuarded(agg);
  // Every scalar the UPDATE of a guarded write sets (the `kind` discriminator
  // and the id are fixed at insert).
  const nonVersionEntriesAll = scalarFields.flatMap((f) =>
    projectFieldEntries(f, "aggregate", ctx),
  );
  const nonVersionEntries = scalarFields
    .filter((f) => f.name !== ROW_VERSION_FIELD)
    .flatMap((f) => projectFieldEntries(f, "aggregate", ctx));
  const insertProjection = projectionObject("aggregate", [
    { fieldName: "id", expr: "aggregate.id as string" },
    ...kindProjection,
    ...nonVersionEntries,
    ...provEntries,
    { fieldName: ROW_VERSION_FIELD, expr: "1" },
  ]);
  // The UPDATE never writes `kind`: the row's discriminator is fixed at insert,
  // and the statement runs through the concrete's Row, which scopes it to that
  // `kind` already.
  const updateData = projectionObject("aggregate", [
    ...nonVersionEntries,
    ...provEntries,
    { fieldName: ROW_VERSION_FIELD, expr: "expected + 1" },
  ]);
  const insertValues = audited ? stampInsertCall(agg, insertProjection) : insertProjection;
  const updateSet = audited ? stampUpdateCall(agg, updateData) : updateData;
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
    `    const existing = await em.findOne(${tableRow}, { id: aggregate.id as string }, { filters: false });`,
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
  // (the plan fact, `ir/plan/save-preconditions.ts`).  Transitional: the
  // name-gated `versioned` guard above steps aside on such an aggregate.
  const guarded = hasSavePreconditions(agg);
  const guardedSaveLines = guarded
    ? mikroPreconditionGuardedWrite(agg, {
        row,
        tableRow,
        insertValues: audited ? stampInsertCall(agg, saveProjection) : saveProjection,
        updateSet: audited
          ? stampUpdateCall(
              agg,
              projectionObject("aggregate", [...nonVersionEntriesAll, ...provEntries]),
            )
          : projectionObject("aggregate", [...nonVersionEntriesAll, ...provEntries]),
      })
    : [];

  // The id keeps the SET non-empty for an aggregate with no column of its own.
  const unversionedUpdate = projectionObject("aggregate", [
    { fieldName: "id", expr: "aggregate.id as string" },
    ...nonVersionEntriesAll,
    ...provEntries,
  ]);
  const unversionedSaveLines = [
    `    if (${T.isStored}(aggregate)) {`,
    `      const affected = await em.nativeUpdate(${row}, { id: aggregate.id as string }, ${audited ? stampUpdateCall(agg, unversionedUpdate) : unversionedUpdate}, { filters: false });`,
    rowGone("      ", "affected === 0", agg.name),
    `    } else {`,
    ...upsertCall.split("\n").map((l) => `  ${l}`),
    `    }`,
  ];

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
      const declaredOrder = declaredTerms ? mikroOrderTerms(declaredTerms, codePoint) : undefined;
      return lines(
        `  async ${name}(${pagedParams}): Promise<{ items: ${storedRowType(agg, ctx)}[]; page: number; pageSize: number; total: number; totalPages: number }> {`,
        `    const ${L.em} = this.em.fork({ keepTransactionContext: true });`,
        // `globalThis.Set`: a model type named `Set` is imported into this module.
        `    const ${L.sortable} = new globalThis.Set<string>([${sortable}]);`,
        `    const ${L.sortField} = ${L.sortable}.has(sort) ? sort : ${declaredOrder ? "null" : '"id"'};`,
        `    const ${L.orderBy}: Record<string, "asc" | "desc">[] = ${declaredOrder ? `${L.sortField} === null ? [${declaredOrder}] : ` : ""}[${mikroClientSortEntry(L.sortField, sortableFields(agg), codePoint)}, ${mikroClientSortTieBreak()}];`,
        `    const ${L.total} = await ${L.em}.count(${row}, ${readArgs(filter, ignoring ? `{ ${ignoring} }` : null)});`,
        `    const ${L.totalPages} = pageSize > 0 ? Math.ceil(${L.total} / pageSize) : 0;`,
        `    const ${L.rows} = ${reads.many(L.em, `${L.em}.find(${row}, ${filter}, { limit: pageSize, offset: (page - 1) * pageSize, ${L.orderBy === "orderBy" ? "orderBy" : `orderBy: ${L.orderBy}`}${ignoring ? `, ${ignoring}` : ""} })`)};`,
        dbg(f.name, `${L.rows}.length`),
        ...assocHydrateBind(agg, ctx, L.em, L.items, "const", "    ", L),
        `    return ${pagedEnvelopeLiteral(L)};`,
        `  }`,
      );
    }
    if (isList) {
      const L = pagedLocalNames(["em", "rows", "rootIds"] as const, findParamBindings(f.params));
      return lines(
        `  async ${name}(${params}): Promise<${storedRowType(agg, ctx)}[]> {`,
        `    const ${L.em} = this.em.fork({ keepTransactionContext: true });`,
        `    const ${L.rows} = ${reads.many(L.em, `${L.em}.find(${row}, ${readArgs(filter, ignoring ? `{ ${ignoring} }` : null)})`)};`,
        dbg(f.name, `${L.rows}.length`),
        ...assocHydrateBind(agg, ctx, L.em, "", "return", "    ", L),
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
    if (hasHydrateLocals) {
      return lines(
        `  async ${name}(${params}): Promise<${rowType}> {`,
        `    const em = this.em.fork({ keepTransactionContext: true });`,
        `    const row = ${reads.one("em", `em.findOne(${row}, ${readArgs(filter, mikroFindOneOptions(f, ignoring))})`)};`,
        `    if (row === null) ${onMiss};`,
        ...assocInlineLoadLines(agg, "em", "row.id", "    "),
        ...containInlineLoadLines(agg, ctx, "em", "row.id", "    "),
        ...valueCollRowDeclLines(agg, ctx, "row", "    "),
        `    return ${hydrate("row")};`,
        `  }`,
      );
    }
    return lines(
      `  async ${name}(${params}): Promise<${rowType}> {`,
      `    const em = this.em.fork({ keepTransactionContext: true });`,
      `    const row = ${reads.one("em", `em.findOne(${row}, ${readArgs(filter, mikroFindOneOptions(f, ignoring))})`)};`,
      optional
        ? `    return row === null ? null : ${hydrate("row")};`
        : [`    if (row === null) ${onMiss};`, `    return ${hydrate("row")};`],
      `  }`,
    );
  });

  // Context `retrieval` query bundles targeting this aggregate (retrieval.md) —
  // `run<Name>(...)` methods (`mikroRetrievalMethod`).  The hydrate is the
  // flat `hydrateRootExpr` the finds use; `Id[]` reference collections
  // (associations) bulk-load from their pivot tables via `assocHydrateBind`,
  // same as an array find.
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
        `    await em.nativeDelete(${rowRef(joinRowClassOf(a))}, { ${joinColumnName(a.ownerFk)}: id as string });`,
    ),
    ...(hasContains ? containCascadeDeleteLines(agg, "em", "id as string", "    ") : []),
  ];

  const deleteMethod = canonicalDestroy(agg)
    ? guarded
      ? lines(
          ...mikroPreconditionDeleteMethod(agg, {
            idType: `${TT.Ids}.${agg.name}Id`,
            row,
            cleanup: deleteCleanup(),
          }),
        )
      : deletesByRowVersion(agg)
        ? lines(
            ...mikroRowVersionDeleteMethod(agg, {
              idType: `${TT.Ids}.${agg.name}Id`,
              row,
              cleanup: deleteCleanup(),
            }),
          )
        : hasChildren
          ? lines(
              `  async delete(id: ${TT.Ids}.${agg.name}Id): Promise<void> {`,
              `    const em = this.em.fork({ keepTransactionContext: true });`,
              // The root goes first, as a save locks it first: the other order
              // deadlocks with a save that is writing the parts.
              `    await em.nativeDelete(${row}, { id: id as string }, { filters: false });`,
              ...deleteCleanup(),
              `  }`,
            )
          : lines(
              `  async delete(id: ${TT.Ids}.${agg.name}Id): Promise<void> {`,
              `    await this.em.fork({ keepTransactionContext: true }).nativeDelete(${row}, { id: id as string }, { filters: false });`,
              `  }`,
            )
    : "";

  const builtinStore = agg.builtin && runtimeTableStore(agg.name) !== undefined;
  const authoredSaveLines = () => [
    saveOpening(
      agg,
      ctx,
      guarded ? expectedParam(agg) : versioned ? ", expectedVersion?: number" : "",
    ),
    ...attach,
    ...MIKRO_OUTBOX_DRAIN_LINES,
    versioned && savedVersionDecl("    "),
    ...refPortLines(agg, ctx, foreign, "mikroorm"),
    ...mikroSaveTxLines([
      // Reference admission first, so a refused reference writes nothing.
      ...(membership ? mikroInviteGuardLines(membership) : []),
      ...mikroRefAdmissionLines(agg, ctx, foreign),
      ...(guarded ? guardedSaveLines : versioned ? versionedSaveLines : unversionedSaveLines),
      ...(hasAssocs ? assocSaveLines(agg, "em", "    ") : []),
      ...(hasContains ? containSaveLines(agg, ctx, "em", "    ") : []),
      ...mikroValueCollectionSyncLines(
        agg,
        "aggregate",
        "aggregate.id as string",
        "em",
        "    ",
        ctx,
      ),
      mikroOutboxRecordLine(agg),
    ]),
    versioned && applySavedVersion("    "),
    rowSaved("    "),
    `    requestLog().debug({ event: "repository_save", aggregate: "${agg.name}", id: aggregate.id as string });`,
    "",
    `    for (const event of dispatchAfterCommit) {`,
    `      requestLog().info({ event: "event_dispatched", event_type: (event as { type: string }).type, aggregate: "${agg.name}", id: aggregate.id as string });`,
    `      await ${inRowTenant(agg, "this.events.dispatch(event)")};`,
    `    }`,
    `  }`,
  ];

  const body = lines(
    `export class ${agg.name}Repository implements ${repoPortRef(agg.name)} {`,
    // Explicit field declarations + constructor assignments, not
    // parameter properties — see emit/value-objects.ts's renderValueObject.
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
    `  async findById(id: ${TT.Ids}.${agg.name}Id): Promise<${storedRowType(agg, ctx)} | null> {`,
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const row = ${reads.one("em", `em.findOne(${row}, { id: id as string })`)};`,
    `    if (row === null) {`,
    `      requestLog().debug({ event: "aggregate_loaded", aggregate: "${agg.name}", id: id as string, found: false });`,
    `      return null;`,
    `    }`,
    ...assocInlineLoadLines(agg, "em", "id as string", "    "),
    ...containInlineLoadLines(agg, ctx, "em", "id as string", "    "),
    ...valueCollRowDeclLines(agg, ctx, "row", "    "),
    `    const loaded = ${hydrate("row")};`,
    `    requestLog().debug({ event: "aggregate_loaded", aggregate: "${agg.name}", id: id as string, found: true });`,
    `    return loaded;`,
    `  }`,
    "",
    ...mikroGetByIdLines(agg, ctx, `${TT.Ids}.${agg.name}Id`, row),
    "",
    `  async findManyByIds(ids: ${TT.Ids}.${agg.name}Id[]): Promise<${storedRowType(agg, ctx)}[]> {`,
    `    if (ids.length === 0) return [];`,
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const rows = ${reads.many("em", `em.find(${row}, { id: { $in: ids as string[] } })`)};`,
    ...assocHydrateBind(agg, ctx, "em", "", "return", "    "),
    `  }`,
    "",
    ...(builtinStore ? mikroBuiltinSaveLines(agg, ctx, row) : authoredSaveLines()),
    deleteMethod ? "" : null,
    deleteMethod || null,
    "",
    markedWrites(agg, ctx),
    ...findMethods.flatMap((m) => ["", m]),
    ...retrievalMethods.flatMap((m) => ["", m]),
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
  );

  // Narrow VO/enum imports to the symbols the body actually references
  // (value when `new <Vo>(` or `<Enum>.<member>`, else type-only) — same
  // body-scan strategy the drizzle repository builder uses.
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
      // Domain-side repository PORT this concrete implements (audit S7).
      repoPortImportSlot(),
      usesPrincipal && `import { requireCurrentUser } from "${authModule("middleware")}";`,
      usesRaw && `import { raw } from "@mikro-orm/core";`,
      maskUserImport(agg, repo),
      // The aggregate Row + every `Id[]` association's pivot Row entity + each
      // contained entity part's child Row entity.
      tsImportSlot(barrel("entities"), {
        order: [
          rowClassOf(agg.name),
          rowClassOf(tableOwnerName(agg, pool)),
          ...admittedTargets(agg, ctx, foreign).map((t) => rowClassOf(t.name)),
          ...(agg.associations ?? []).map(joinRowClassOf),
          ...(agg.parts ?? []).map((p) => partRowClassOf(p.name)),
          ...[agg, ...(agg.parts ?? [])].flatMap((o) =>
            valueCollectionsFor(o).map(valueCollectionRowClassOf),
          ),
        ],
      }),
      // Persist-time audit stamping helper — pulled in only when this
      // aggregate's `save()` stamps (audited).  Stamps the audit columns from
      // the ambient request principal at the upsert (db/audit-stamp.ts).
      audited && stampImportLine(agg, { update: true }),
      // The aggregate root + its contained entity parts (same domain module).
      `import { ${[agg.name, ...(agg.parts ?? []).map((p) => p.name)].join(", ")} } from "${aggregateModule(agg.name)}";`,
      voImportLine,
      `import * as Ids from "${barrel("ids")}";`,
      tsImportSlot(NODE_MODULES.errors, { order: ["AggregateNotFoundError", "ConcurrencyError"] }),
      `import type { DomainEventDispatcher } from "${barrel("events")}";`,
      `import { requestLog } from "${obsModule("als")}";`,
      "",
      // The refusal a reference-admission probe miss throws (ref-admission.ts).
      ...refAdmissionHelper(agg, ctx, foreign),
      body,
      "",
    ) + "\n"
  );
}

/** The `save` of a built-in over a runtime table: it writes no fields.  It
 *  applies the runtime effect the operation asked for (`BuiltinOperation.effect`)
 *  to the one row it loaded, within the entity's row filter — so a row that
 *  stopped being this aggregate's (a dead letter another caller already
 *  retried) is left alone. */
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
      `      await em.${stmt};`,
    ];
  });
  return [
    saveOpening(agg, ctx),
    `    const effect = aggregate.pullRuntimeEffect();`,
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    ...arms.flat(),
    `    }`,
    `    requestLog().debug({ event: "repository_save", aggregate: "${agg.name}", id: aggregate.id as string });`,
    `  }`,
  ];
}
