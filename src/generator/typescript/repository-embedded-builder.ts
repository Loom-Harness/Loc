import { rowVersionGuarded } from "../../ir/enrich/version-check.js";
import { hasSavePreconditions } from "../../ir/plan/index.js";
import { codePointSortFields } from "../../ir/plan/sort-order.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  ContainmentIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FindIR,
  RepositoryIR,
} from "../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { directParentName } from "../../ir/util/containment-parent.js";
import { isRefCollectionType, type RefCollectionType } from "../../ir/util/ref-collection.js";
import { sortableFields } from "../../ir/util/sortable-fields.js";
import { isValueCollectionType } from "../../ir/util/value-collections.js";
import { idTypeName } from "../../ir/util/view-names.js";
import { lines } from "../../util/code-builder.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { DOMAIN_NAMES, tsTableConst } from "../_symbols/plan.js";
import {
  keepSavedLine,
  listsInRowFunction,
  plainFieldsFunction,
  rootLocals,
  rootUpdate,
} from "./child-rows.js";
import { aggregateIsAudited, stampInsertCall, stampUpdateCall } from "./emit/audit-stamp.js";
import { markAdmitted, removeMethod, saveOpening, storedRowType } from "./marked-rows.js";
import { OWN_CALLER, queryMember, workMember } from "./open-repository.js";
import { findParamBindings, pagedEnvelopeLiteral, pagedLocalNames } from "./paged-locals.js";
import { synthProjectionFinds } from "./projection-finds.js";
import { renderModuleType } from "./render-module-expr.js";
import {
  aggregateRetrievals,
  deserializeField,
  docFieldType,
  docType,
  docTypeAlias,
  entityFromDocFn,
  entityToDocFn,
  PAGED_TAIL_PARAMS,
  pagedReturnType,
  serializeField,
} from "./repository-document-builder.js";
import {
  buildFindWhereClause,
  readFilterPred,
  reifiableCriterion,
  renderCriterionFn,
  runMethod,
} from "./repository-find-builder.js";
import type { RowStore } from "./repository-find-hydrate.js";
import {
  combinePredicate,
  contextFilterPredicate,
  drizzleClientSortColumns,
  drizzleClientSortTieBreak,
  drizzleOrderBy,
  writeScopeGuardLines,
} from "./repository-find-predicate.js";
import {
  deletesByRowVersion,
  rowVersionDeleteMethod,
  savePreconditionDeleteMethod,
  savePreconditionGuardedWrite,
} from "./repository-guarded-write.js";
import { repositoryHeader } from "./repository-header.js";
import { implementedPorts } from "./repository-port-builder.js";
import {
  projectFieldEntries,
  rowFunction,
  STAMP,
  saveTransaction,
  versionedRow,
} from "./repository-save-builder.js";
import { calledFunctions, drizzleRows, type FromRow, fromRow, toRow } from "./row-functions.js";
import { expectedParam } from "./save-precondition-repo.js";
import {
  applySavedVersion,
  savedVersionDecl,
  savedVersionOnInsert,
  savedVersionOnUpdate,
} from "./saved-version.js";
import {
  allOf,
  drizzleDeleteLines,
  drizzleRemovalVersion,
  drizzleRootColumns,
  drizzleRootUpdate,
  drizzleStoredRow,
  drizzleVersion,
  rowLost,
  tenantOfDelete,
} from "./stored-row.js";
import { DB, T, TT } from "./ts-symbols.js";
import { tsNotFoundThrow } from "./wire-policy-ts.js";

/** Where `#query` goes once the class that may need it is rendered. */
const QUERY_SLOT = "  // #query";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// Embedded-children (`shape: embedded`) repository for the Hono/Drizzle
// backend — the queryable middle of the saving-shape spectrum.
//
// The aggregate ROOT stays a normal row (its scalar / `X id` fields are
// real columns), so the root is hydrated/saved exactly like the
// relational path (`rootOfRow` / `projectFieldEntries` reused) and
// finds run as real SQL `WHERE` on the root.  Each CONTAINMENT folds
// into a single jsonb column — (de)serialised through the same
// `<part>ToDoc` / `<part>FromDoc` helpers the document repository uses.
// No part tables, no join tables.
// ---------------------------------------------------------------------------

/** The rows of an embedded module: the root's row holds its lists and parts, an id list as a
 *  `jsonb` array of ids, a value-object list and a part as `jsonb`. */
const embeddedRows = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): RowStore => ({
  ...drizzleRows(agg, ctx),
  own: (member, row) => {
    const column = `${row}.${member.name}`;
    if ("type" in member) {
      if (isRefCollectionType(member.type)) return embeddedIds(member.type, column);
      return isValueCollectionType(member.type)
        ? deserializeField(member.type, `(${column} as ${docFieldType(member.type, ctx)})`, ctx)
        : undefined;
    }
    return embeddedPart(member, column);
  },
});

/** The ids an embedded row holds in `column`. */
export const embeddedIds = (type: RefCollectionType, column: string): string =>
  `((${column} ?? []) as string[]).map((s) => ${T.Ids}.${idTypeName(type.element)}Id(s))`;

/** The part, or the list of them, an embedded row holds in `column`. */
export function embeddedPart(c: ContainmentIR, column: string): string {
  const fromDoc = `${N.stem(c.partName)}FromDoc`;
  const doc = docType(c.partName);
  if (c.collection) return `((${column} ?? []) as ${doc}[]).map((x) => ${fromDoc}(x))`;
  const one = `${fromDoc}(${column} as ${doc})`;
  // The cell of an optional part is NULL when unset.
  return c.optional ? `${column} == null ? null : ${one}` : one;
}

export function buildEmbeddedRepositoryFile(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  _emitTrace = false,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  /** What the save checks before anything else (`attachCheckLines`). */
  attach: readonly string[] = [],
): string {
  const tableName = tsTableConst(agg.name);
  const stored = drizzleStoredRow(agg, ctx, `${T.schema}.${tableName}`, "aggregate");
  const idVar = `${TT.Ids}.${agg.name}Id`;
  // A `shape: embedded` aggregate keeps its root scalars as real columns, so a
  // (non-principal) capability `filter` AND-s into every root read as a Drizzle
  // SQL predicate — the same machinery the relational repository uses (DEBT-02).
  // null when the aggregate has no such filter → embedded reads stay identical.
  const filterPred = contextFilterPredicate(agg, ctx, undefined, OWN_CALLER);

  // Root-row column entries (reused from the relational save projection)
  // + ref-collection jsonb arrays + one jsonb entry per containment.
  const rootEntries = [{ fieldName: "id", expr: "aggregate.id as string" }];
  for (const f of agg.fields) {
    if (isRefCollectionType(f.type)) {
      rootEntries.push({
        fieldName: f.name,
        expr: `aggregate.${N.prop(f.name)}.map((x) => x as string)`,
      });
      continue;
    }
    if (isValueCollectionType(f.type)) {
      rootEntries.push({
        fieldName: f.name,
        expr: serializeField(f.type, `aggregate.${N.prop(f.name)}`, ctx),
      });
      continue;
    }
    for (const e of projectFieldEntries(f, "aggregate", ctx)) {
      rootEntries.push(e);
    }
  }
  for (const c of agg.contains) {
    const toDoc = `${N.stem(c.partName)}ToDoc`;
    if (c.collection) {
      rootEntries.push({
        fieldName: c.name,
        expr: `aggregate.${N.prop(c.name)}.map((e) => ${toDoc}(e))`,
      });
    } else if (c.optional) {
      // Optional single containment serialises to a nullable jsonb cell.
      rootEntries.push({
        fieldName: c.name,
        expr: `aggregate.${N.prop(c.name)} == null ? null : ${toDoc}(aggregate.${N.prop(c.name)})`,
      });
    } else {
      // Required single containment — the domain getter is typed `Part | null`
      // (defaulted on create); assert before serialising (parity with .NET's
      // `= default!` owned entity).
      rootEntries.push({ fieldName: c.name, expr: `${toDoc}(aggregate.${N.prop(c.name)}!)` });
    }
  }
  /** What the row stores for one part or list of the root. */
  const listEntry = (member: string): string =>
    rootEntries.find((e) => e.fieldName === member)!.expr;
  const from = fromRow(agg, ctx, embeddedRows(agg, ctx));
  // Versioned save + delete under the same gates the relational builder /
  // routes-builder use, so an embedded aggregate with a reachable `destroy` /
  // `versioned` capability (e.g. via `crud`) compiles.  `rootEntries` omits
  // `version`, so the guarded path stamps it explicitly (1 on insert, expected
  // + 1 on the CAS update) — mirroring repository-save-builder.ts.
  const versioned = rowVersionGuarded(agg);
  const guarded = hasSavePreconditions(agg);
  // Persist-time lifecycle stamps (`stamp onCreate / onUpdate`, the tenant
  // among them) land on the row at this write, as in the relational builder:
  // the insert stamps every column, the update drops the create-only ones.
  const audited = aggregateIsAudited(agg);
  const inserted = (row: string): string => (audited ? stampInsertCall(agg, row, STAMP) : row);
  const updated = (row: string): string => (audited ? stampUpdateCall(agg, row, STAMP) : row);
  const emitsDelete = !!canonicalDestroy(agg);
  const rootOn = (set: string, conjuncts: readonly string[]) =>
    rootUpdate(agg, ctx, "        ", drizzleRootUpdate(agg, tableName, set, conjuncts));
  const plainRoot = rootOn(updated("rootRow"), stored);
  const rootRowInsert = versionedRow(agg, "aggregate", "1");
  const rootRowUpdate = versionedRow(agg, "aggregate", "expected + 1");

  const versionedRoot = rootOn(updated(rootRowUpdate), [
    ...stored,
    `${T.eq}(${T.schema}.${tableName}.${ROW_VERSION_FIELD}, expected)`,
  ]);

  // Declared finds PLUS the query-time projections sourced from this
  // aggregate.  A query-time projection route calls `repo.<projName>()` by name
  // whatever the aggregate's SAVING SHAPE; the relational, document and
  // MikroORM builders all synthesise that read, and this one silently did not —
  // so a `projection … from <embedded aggregate>` emitted a project whose
  // `http/query-projections.ts` named a method the repository never declared
  // (**TS2339** on `tsc`, i.e. a project that does not compile).  Same fix, and
  // for the same reason, as the document builder's.
  const findMethods = [...(repo?.finds ?? []), ...synthProjectionFinds(agg.name, ctx)].map((find) =>
    embeddedFindMethod(agg, find, ctx, from, filterPred),
  );
  // A criterion read (`Repo.all(C(…))` / `Repo.find(C(…))`) calls
  // `run<Retrieval>` whatever the saving shape.  The root's scalars are real
  // columns, so the relational runner's query applies as is (criterion, read
  // scope, sort, page in SQL); only the hydrate is per row, over the jsonb.
  const embeddedMapRow = `(row) => ${from.root("row", "maps")}`;
  const runMethods = aggregateRetrievals(agg, ctx).map((r) =>
    runMethod(agg, r, ctx, filterPred, embeddedMapRow),
  );
  // A find or retrieval whose `where` is exactly one named criterion calls the
  // reified module-level predicate fn `buildFindWhereClause` / `runMethod`
  // names, so the fn is emitted here as on the relational builder — the root
  // columns are real columns on both.
  const criterionFnByName = new Map<string, string>();
  const reifyingRefs = [
    ...(repo?.finds ?? []).map((f) => f.criterionRef),
    ...aggregateRetrievals(agg, ctx).map((r) => r.criterionRef),
  ];
  for (const ref of reifyingRefs) {
    const c = reifiableCriterion(ref, ctx, tableName);
    if (c && !criterionFnByName.has(c.name)) {
      criterionFnByName.set(c.name, renderCriterionFn(c, tableName, ctx));
    }
  }
  const criterionFns = [...criterionFnByName.values()];

  const classStr = lines(
    ...listsInRowFunction(agg, listEntry),
    ...plainFieldsFunction(agg, ctx),
    `export class ${agg.name}Repository implements ${implementedPorts(agg.name)} {`,
    // Explicit field declarations + constructor assignments, not
    // parameter properties — see emit/value-objects.ts's renderValueObject.
    ...workMember(database),
    "",
    QUERY_SLOT,
    `  async findById(id: ${idVar}): Promise<${storedRowType(agg, ctx)} | null> {`,
    `    const rows = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName}).where(${combinePredicate(`${T.eq}(${T.schema}.${tableName}.id, id)`, filterPred)}));`,
    `    const row = rows[0];`,
    `    ${renderHonoStoreLogCall("aggregateLoaded", `aggregate: "${agg.name}", id: id as string, found: !!row`)}`,
    `    if (!row) return null;`,
    `    return ${from.root("row", "maps")};`,
    `  }`,
    "",
    `  async getById(id: ${idVar}): Promise<${storedRowType(agg, ctx)}> {`,
    // An embedded root keeps queryable columns, so a narrowing write scope is
    // a real SQL pre-guard here — the same one the relational builder emits
    // (F2-ADP-5); nothing is emitted when the write scope does not narrow.
    ...writeScopeGuardLines(agg, tableName, ctx),
    `    const found = await this.findById(id);`,
    `    if (!found) ${tsNotFoundThrow(agg.name, "id")}`,
    markAdmitted(agg, ctx),
    `  }`,
    "",
    `  async findManyByIds(ids: ${idVar}[]): Promise<${storedRowType(agg, ctx)}[]> {`,
    `    if (ids.length === 0) return [];`,
    `    const rows = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName}).where(${combinePredicate(`${T.inArray}(${T.schema}.${tableName}.id, ids)`, filterPred)}).orderBy(${drizzleOrderBy(tableName)}));`,
    `    return rows.map((row) => ${from.root("row", "maps")});`,
    `  }`,
    "",
    // The unbounded list read an explicit list handler calls: every row, under
    // the same read filter as the by-id reads.
    `  async findAll(): Promise<${storedRowType(agg, ctx)}[]> {`,
    `    const rows = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${filterPred ? `.where(${filterPred})` : ""}.orderBy(${drizzleOrderBy(tableName)}));`,
    `    return rows.map((row) => ${from.root("row", "maps")});`,
    `  }`,
    "",
    guarded
      ? saveOpening(agg, ctx, expectedParam(agg))
      : saveOpening(agg, ctx, versioned ? ", expectedVersion?: number" : ""),
    ...attach,
    // The row to write and the version it expects, ahead of the transaction.
    guarded || !versioned ? `    const rootRow = ${toRow(agg, "aggregate")};` : false,
    ...(versioned && !guarded
      ? [
          // CAS-guarded write: expected version from the route's `If-Match`
          // (falling back to the loaded version), a lost race → ConcurrencyError.
          `    const expected = expectedVersion ?? aggregate.${ROW_VERSION_FIELD};`,
          savedVersionDecl("    "),
        ]
      : []),
    ...saveTransaction(agg, [
      ...rootLocals(agg, "      "),
      ...(guarded
        ? [
            ...savePreconditionGuardedWrite(agg, ctx, {
              tableName,
              indent: "      ",
              insertValues: inserted("rootRow"),
              updateSet: updated("rootRow"),
              db: "tx",
            }),
          ]
        : versioned
          ? [
              `      if (isNew) {`,
              `        await tx.insert(${T.schema}.${tableName}).values(${inserted(rootRowInsert)});`,
              savedVersionOnInsert("        "),
              `      } else {`,
              ...versionedRoot.lines,
              `        if (${versionedRoot.updated} === 0) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
              savedVersionOnUpdate("        "),
              `      }`,
            ]
          : [
              `      if (isNew) {`,
              `        await tx.insert(${T.schema}.${tableName}).values(${inserted("rootRow")});`,
              `      } else {`,
              ...plainRoot.lines,
              rowLost("        ", `${plainRoot.updated} === 0`, agg, ctx),
              `      }`,
            ]),
      ...keepSavedLine(agg, ctx, "      ", drizzleVersion(`${T.schema}.${tableName}`)),
    ]),
    versioned && !guarded && applySavedVersion("    "),
    `    ${renderHonoStoreLogCall("repositorySave", `aggregate: "${agg.name}", id: aggregate.id as string`)}`,
    `  }`,
    "",
    // Single-row hard-delete (containments + ref-collections fold into the
    // row's jsonb, so nothing cascades).  Gated on a reachable `destroy`.
    ...(emitsDelete
      ? guarded
        ? [...savePreconditionDeleteMethod(agg, ctx, { idType: idVar, tableName }), ""]
        : deletesByRowVersion(agg)
          ? [...rowVersionDeleteMethod(agg, ctx, { idType: idVar, tableName }), ""]
          : [
              `  async #delete(id: ${idVar}${tenantOfDelete(agg, ctx).param}): Promise<void> {`,
              ...drizzleDeleteLines(
                "    ",
                agg,
                ctx,
                `${T.schema}.${tableName}`,
                (rest) =>
                  `await this.#query((__conn) => __conn.delete(${T.schema}.${tableName}).where(${allOf(drizzleStoredRow(agg, ctx, `${T.schema}.${tableName}`, "delete"))})${rest})`,
              ),
              `  }`,
              "",
            ]
      : []),
    removeMethod(agg, ctx, drizzleRemovalVersion(`${T.schema}.${tableName}`)),
    "",
    ...findMethods.flatMap((m) => [m, ""]),
    ...runMethods.flatMap((m) => [m, ""]),
    `}`,
    "",
    // Containment (de)serialisers — parts only; the root uses columns.
    ...agg.parts.flatMap((p) => [docTypeAlias(p, false, agg.name, ctx), ""]),
    ...agg.parts.flatMap((p) => [entityToDocFn(agg, p, ctx), ""]),
    ...agg.parts.flatMap((p) => [
      entityFromDocFn(agg, p, directParentName(agg, p.name, agg.name), ctx),
      "",
    ]),
  );
  const bodyStr = classStr.replace(
    `${QUERY_SLOT}\n`,
    queryMember(DB, classStr)
      .map((l) => `${l}\n`)
      .join(""),
  );

  // Everything this module emits: the criterion fns sit outside the class but
  // render Drizzle operators, so they are part of what the imports must cover.
  const renderedBody =
    criterionFns.length > 0 ? `${criterionFns.join("\n")}\n\n${bodyStr}` : bodyStr;
  return lines(
    ...repositoryHeader(agg),
    "",
    `type ${DB} = ${TT.NodePgDatabase}<typeof ${T.schema}>;`,
    "",
    ...calledFunctions([...from.functions, rowFunction(agg, rootEntries)], bodyStr),
    renderedBody,
    "",
  );
}

function embeddedFindMethod(
  agg: EnrichedAggregateIR,
  find: FindIR,
  ctx: EnrichedBoundedContextIR,
  from: FromRow,
  filterPred: string | null,
): string {
  const tableName = tsTableConst(agg.name);
  const usesUser = findUsesCurrentUser(find);
  const baseParams = find.params.map((p) => `${N.binding(p.name)}: ${renderModuleType(p.type)}`);
  const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(", ");
  // An `ignoring <Cap>` / `ignoring *` on THIS find drops the named capability
  // conjuncts from its `where` (other finds keep them).  The repo-wide
  // `filterPred` cannot see the bypass, so handing it straight to
  // `buildFindWhereClause` re-applied a capability the read explicitly asked to
  // ignore — wrong data, fail-closed, no diagnostic (M-T6.51).
  const readPred = readFilterPred(agg, ctx, filterPred, find);
  const whereClause = buildFindWhereClause(agg, find, tableName, ctx, readPred);
  const isArray = find.returnType.kind === "array";
  const isOptional = find.returnType.kind === "optional";
  const stored = storedRowType(agg, ctx);
  const ret = isArray ? `${stored}[]` : isOptional ? `${stored} | null` : stored;
  const rowsExpr = isArray ? "result.length" : "result == null ? 0 : 1";
  // Map a loaded row → domain instance (root columns + containment jsonb).
  const mapRow = `(row) => ${from.root("row", "maps")}`;
  const tail = isArray
    ? `const result = rows.map(${mapRow});`
    : isOptional
      ? `const result = rows.length > 0 ? [rows[0]!].map(${mapRow})[0]! : null;`
      : `const result = [rows[0]!].map(${mapRow})[0]!;`;
  // `find … paged` — an embedded root keeps real columns, so the page is taken
  // in SQL exactly as the relational builder does (count + ORDER BY over the
  // `?sort=` whitelist + limit/offset).  Before this, `paged` fell through to
  // the single-get branch and the emitted method did not match the route built
  // for it (F2-CB-C1).
  if (pagedReturn(find.returnType)) {
    const pagedParams = [...baseParams, ...PAGED_TAIL_PARAMS];
    const pagedAll = (usesUser ? [...pagedParams, `currentUser: ${TT.User}`] : pagedParams).join(
      ", ",
    );
    const sortCols = drizzleClientSortColumns(
      tableName,
      sortableFields(agg),
      codePointSortFields(agg.fields),
    );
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
        "items",
      ] as const,
      findParamBindings(find.params),
    );
    return lines(
      `  async ${find.name}(${pagedAll}): Promise<${pagedReturnType(storedRowType(agg, ctx))}> {`,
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
      `    const ${L.sortColumn} = Object.hasOwn(${L.sortColumns}, sort) ? ${L.sortColumns}[sort]! : ${T.schema}.${tableName}.id;`,
      `    const ${L.orderBy} = dir === "desc" ? ${T.desc}(${L.sortColumn}) : ${T.asc}(${L.sortColumn});`,
      `    const ${L.countRows} = await this.#query((__conn) => __conn.select({ value: ${T.count}() }).from(${T.schema}.${tableName})${whereClause});`,
      `    const ${L.total} = Number(${L.countRows}[0]?.value ?? 0);`,
      `    const ${L.totalPages} = pageSize > 0 ? Math.ceil(${L.total} / pageSize) : 0;`,
      `    const rows = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${whereClause}.orderBy(${L.orderBy}, ${drizzleClientSortTieBreak(tableName)}).limit(pageSize).offset(${L.offset}));`,
      `    const ${L.items} = rows.map(${mapRow});`,
      `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${L.total}`)}`,
      `    return ${pagedEnvelopeLiteral(L)};`,
      `  }`,
    );
  }
  return lines(
    `  async ${find.name}(${params}): Promise<${ret}> {`,
    `    const rows = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${whereClause}.orderBy(${drizzleOrderBy(tableName, find.defaultSort)}));`,
    `    ${tail}`,
    `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${rowsExpr}`)}`,
    `    return result;`,
    `  }`,
  );
}
