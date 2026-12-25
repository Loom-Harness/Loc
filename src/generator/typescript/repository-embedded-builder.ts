import { rowVersionGuarded } from "../../ir/enrich/version-check.js";
import { hasSavePreconditions } from "../../ir/plan/index.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import { codePointSortFields } from "../../ir/plan/sort-order.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FindIR,
  RepositoryIR,
} from "../../ir/types/loom-ir.js";
import { aggregateUsesMoneyDeep, findUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { directParentName } from "../../ir/util/containment-parent.js";
import { valueObjectPool } from "../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import { sortableFields } from "../../ir/util/sortable-fields.js";
import { isValueCollectionType } from "../../ir/util/value-collections.js";
import { lines } from "../../util/code-builder.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { spellMarkers } from "../_imports/symbol.js";
import { tsImportSlot } from "../_imports/ts.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { DOMAIN_NAMES, tsTableConst } from "../_symbols/plan.js";
import { drizzleImportLine, stripStringLiterals } from "./drizzle-imports.js";
import {
  aggregateIsAudited,
  stampImportLine,
  stampInsertCall,
  stampUpdateCall,
} from "./emit/audit-stamp.js";
import { aggregateModule, authModule, barrel, NODE_MODULES, obsModule } from "./layout.js";
import { ownHandle } from "./own-handle.js";
import { findParamBindings, pagedEnvelopeLiteral, pagedLocalNames } from "./paged-locals.js";
import { synthProjectionFinds } from "./projection-finds.js";
import { renderTsType } from "./render-expr.js";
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
  hydrateRootExpr,
  readFilterPred,
  reifiableCriterion,
  renderCriterionFn,
  runMethod,
} from "./repository-find-builder.js";
import {
  combinePredicate,
  contextFilterPredicate,
  drizzleClientSortColumns,
  drizzleClientSortTieBreak,
  drizzleOrderBy,
  scopeImportLine,
  writeScopeGuardLines,
} from "./repository-find-predicate.js";
import {
  deletesByRowVersion,
  rowVersionDeleteMethod,
  savePreconditionDeleteMethod,
  savePreconditionGuardedWrite,
} from "./repository-guarded-write.js";
import { collectEnums, collectValueObjects } from "./repository-imports-builder.js";
import { repoPortImportSlot, repoPortRef } from "./repository-port-builder.js";
import { projectFieldEntries, saveTransaction } from "./repository-save-builder.js";
import { toWireMaskedMethod, toWireMethod } from "./repository-wire-builder.js";
import { inRowTenant } from "./row-tenant.js";
import { expectedParam } from "./save-precondition-repo.js";
import {
  applySavedVersion,
  rowGone,
  rowSaved,
  savedVersionDecl,
  savedVersionOnInsert,
  savedVersionOnUpdate,
} from "./saved-version.js";
import { DB, T, TT } from "./ts-symbols.js";
import { tsNotFoundThrow } from "./wire-policy-ts.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// Embedded-children (`shape: embedded`) repository for the Hono/Drizzle
// backend — the queryable middle of the saving-shape spectrum.
//
// The aggregate ROOT stays a normal row (its scalar / `X id` fields are
// real columns), so the root is hydrated/saved exactly like the
// relational path (`hydrateRootExpr` / `projectFieldEntries` reused) and
// finds run as real SQL `WHERE` on the root.  Each CONTAINMENT folds
// into a single jsonb column — (de)serialised through the same
// `<part>ToDoc` / `<part>FromDoc` helpers the document repository uses.
// No part tables, no join tables.
//
// `toWire` is reused unchanged.
// ---------------------------------------------------------------------------

/** Per-containment local-const declarations that materialise the jsonb
 *  columns into part instances, named `<c.name>` so `hydrateRootExpr`'s
 *  bare-name containment refs resolve to them.  `rowVar` is the loaded
 *  row.  Also covers reference and value-object collections (a `jsonb`
 *  id array, a `jsonb[]` column). */
function hydrateLocals(
  agg: EnrichedAggregateIR,
  rowVar: string,
  indent: string,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const out: string[] = [];
  for (const f of agg.fields) {
    if (isRefCollectionType(f.type)) {
      const target = f.type.element.targetName;
      out.push(
        `${indent}const ${f.name} = ((${rowVar}.${f.name} ?? []) as string[]).map((s) => ${T.Ids}.${target}Id(s));`,
      );
    } else if (isValueCollectionType(f.type)) {
      const stored = `(${rowVar}.${f.name} as ${docFieldType(f.type, ctx)})`;
      out.push(`${indent}const ${f.name} = ${deserializeField(f.type, stored, ctx)};`);
    }
  }
  for (const c of agg.contains) {
    const fromDoc = `${N.stem(c.partName)}FromDoc`;
    if (c.collection) {
      out.push(
        `${indent}const ${c.name} = ((${rowVar}.${c.name} ?? []) as ${docType(c.partName)}[]).map((x) => ${fromDoc}(x));`,
      );
    } else if (c.optional) {
      // Optional single containment: the jsonb cell is NULL when unset, so guard
      // the deserialiser — a null hydrates to `null`, not a `<Part>FromDoc(null)`
      // crash (parity with the nullable column emitted in emit/schema.ts).
      out.push(
        `${indent}const ${c.name} = ${rowVar}.${c.name} == null ? null : ${fromDoc}(${rowVar}.${c.name} as ${docType(c.partName)});`,
      );
    } else {
      out.push(
        `${indent}const ${c.name} = ${fromDoc}(${rowVar}.${c.name} as ${docType(c.partName)});`,
      );
    }
  }
  return out;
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
  const idVar = `${TT.Ids}.${agg.name}Id`;
  // `toWireMasked(root, currentUser: User | null)` NAMES `User` — the mask is
  // a second reason this file needs the import, as on the relational builder.
  const repoUsesUser = (repo?.finds ?? []).some(findUsesCurrentUser) || aggregateWireMasked(agg);

  // The `drizzle-orm` import is derived from the RENDERED BODY below
  // (`drizzleImportLine`), not from a candidate walk here — see the header of
  // `drizzle-imports.ts` for why the candidate half of the old
  // `candidates ∩ body` rule is the part that drifts.  This builder carried the
  // relational one's hole in the same shape: the walk saw `repo.finds` only,
  // while the emitted class also renders the synthesised projection finds.
  //
  // Kept only as the write-only out-parameter `contextFilterPredicate` and the
  // write-scope guard take; nothing reads it back.
  const drizzleOps = new Set<string>();
  // A `shape: embedded` aggregate keeps its root scalars as real columns, so a
  // (non-principal) capability `filter` AND-s into every root read as a Drizzle
  // SQL predicate — the same machinery the relational repository uses (DEBT-02).
  // null when the aggregate has no such filter → embedded reads stay identical.
  const filterPred = contextFilterPredicate(agg, ctx);

  // Root-row column entries (reused from the relational save projection)
  // + ref-collection jsonb arrays + one jsonb entry per containment.
  const rootEntries: string[] = [`id: aggregate.id as string`];
  for (const f of agg.fields) {
    if (isRefCollectionType(f.type)) {
      rootEntries.push(`${f.name}: aggregate.${N.prop(f.name)}.map((x) => x as string)`);
      continue;
    }
    if (isValueCollectionType(f.type)) {
      rootEntries.push(`${f.name}: ${serializeField(f.type, `aggregate.${N.prop(f.name)}`, ctx)}`);
      continue;
    }
    for (const e of projectFieldEntries(f, "aggregate", ctx)) {
      rootEntries.push(`${e.fieldName}: ${e.expr}`);
    }
  }
  for (const c of agg.contains) {
    const toDoc = `${N.stem(c.partName)}ToDoc`;
    if (c.collection) {
      rootEntries.push(`${c.name}: aggregate.${N.prop(c.name)}.map((e) => ${toDoc}(e))`);
    } else if (c.optional) {
      // Optional single containment serialises to a nullable jsonb cell.
      rootEntries.push(
        `${c.name}: aggregate.${N.prop(c.name)} == null ? null : ${toDoc}(aggregate.${N.prop(c.name)})`,
      );
    } else {
      // Required single containment — the domain getter is typed `Part | null`
      // (defaulted on create); assert before serialising (parity with .NET's
      // `= default!` owned entity).
      rootEntries.push(`${c.name}: ${toDoc}(aggregate.${N.prop(c.name)}!)`);
    }
  }
  const rootRow = `{ ${rootEntries.join(", ")} }`;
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
  const inserted = (row: string): string => (audited ? stampInsertCall(agg, row) : row);
  const updated = (row: string): string => (audited ? stampUpdateCall(agg, row) : row);
  const emitsDelete = !!canonicalDestroy(agg);
  // A versioned aggregate carries `version` as a projected column entry
  // (`version: aggregate.version`); the guarded path stamps version itself, so
  // drop that entry before re-appending the CAS value — else the object
  // literal has two `version` keys (TS1117).
  const rootEntriesNoVersion = rootEntries.filter((e) => !e.startsWith(`${ROW_VERSION_FIELD}:`));
  const rootRowInsert = `{ ${rootEntriesNoVersion.join(", ")}, ${ROW_VERSION_FIELD}: 1 }`;
  const rootRowUpdate = `{ ${rootEntriesNoVersion.join(", ")}, ${ROW_VERSION_FIELD}: expected + 1 }`;

  // Declared finds PLUS the query-time projections sourced from this
  // aggregate.  A query-time projection route calls `repo.<projName>()` by name
  // whatever the aggregate's SAVING SHAPE; the relational, document and
  // MikroORM builders all synthesise that read, and this one silently did not —
  // so a `projection … from <embedded aggregate>` emitted a project whose
  // `http/query-projections.ts` named a method the repository never declared
  // (**TS2339** on `tsc`, i.e. a project that does not compile).  Same fix, and
  // for the same reason, as the document builder's.
  const findMethods = [...(repo?.finds ?? []), ...synthProjectionFinds(agg.name, ctx)].map((find) =>
    embeddedFindMethod(agg, find, ctx, filterPred),
  );
  // A criterion read (`Repo.all(C(…))` / `Repo.find(C(…))`) calls
  // `run<Retrieval>` whatever the saving shape.  The root's scalars are real
  // columns, so the relational runner's query applies as is (criterion, read
  // scope, sort, page in SQL); only the hydrate is per row, over the jsonb.
  const embeddedMapRow = lines(
    `(row) => {`,
    ...hydrateLocals(agg, "row", "      ", ctx),
    `      return ${hydrateRootExpr(agg, "row", ctx)};`,
    `    }`,
  );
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

  const bodyStr = lines(
    `export class ${agg.name}Repository implements ${repoPortRef(agg.name)} {`,
    // Explicit field declarations + constructor assignments, not
    // parameter properties — see emit/value-objects.ts's renderValueObject.
    `  private readonly db: ${DB};`,
    `  private readonly events: ${TT.DomainEventDispatcher};`,
    `  constructor(`,
    `    db: ${DB},`,
    `    events: ${TT.DomainEventDispatcher},`,
    `  ) {`,
    `    this.db = ${ownHandle(database)};`,
    `    this.events = events;`,
    `  }`,
    "",
    `  async findById(id: ${idVar}): Promise<${agg.name} | null> {`,
    `    const rows = await this.db.select().from(schema.${tableName}).where(${combinePredicate(`eq(schema.${tableName}.id, id)`, filterPred)});`,
    `    const row = rows[0];`,
    `    ${renderHonoStoreLogCall("aggregateLoaded", `aggregate: "${agg.name}", id: id as string, found: !!row`)}`,
    `    if (!row) return null;`,
    ...hydrateLocals(agg, "row", "    ", ctx),
    `    return ${hydrateRootExpr(agg, "row", ctx)};`,
    `  }`,
    "",
    `  async getById(id: ${idVar}): Promise<${agg.name}> {`,
    // An embedded root keeps queryable columns, so a narrowing write scope is
    // a real SQL pre-guard here — the same one the relational builder emits
    // (F2-ADP-5); nothing is emitted when the write scope does not narrow.
    ...writeScopeGuardLines(agg, tableName, ctx, drizzleOps),
    `    const found = await this.findById(id);`,
    `    if (!found) ${tsNotFoundThrow(agg.name, "id")}`,
    `    return found;`,
    `  }`,
    "",
    `  async findManyByIds(ids: ${idVar}[]): Promise<${agg.name}[]> {`,
    `    if (ids.length === 0) return [];`,
    `    const rows = await this.db.select().from(schema.${tableName}).where(${combinePredicate(`inArray(schema.${tableName}.id, ids)`, filterPred)}).orderBy(${drizzleOrderBy(tableName)});`,
    `    return rows.map((row) => {`,
    ...hydrateLocals(agg, "row", "      ", ctx),
    `      return ${hydrateRootExpr(agg, "row", ctx)};`,
    `    });`,
    `  }`,
    "",
    // The unbounded list read an explicit list handler calls: every row, under
    // the same read filter as the by-id reads.
    `  async findAll(): Promise<${agg.name}[]> {`,
    `    const rows = await this.db.select().from(schema.${tableName})${filterPred ? `.where(${filterPred})` : ""}.orderBy(${drizzleOrderBy(tableName)});`,
    `    return rows.map((row) => {`,
    ...hydrateLocals(agg, "row", "      ", ctx),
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
    // The row to write and the version it expects, ahead of the transaction.
    guarded || !versioned ? `    const rootRow = ${rootRow};` : false,
    ...(versioned && !guarded
      ? [
          // CAS-guarded write: expected version from the route's `If-Match`
          // (falling back to the loaded version), a lost race → ConcurrencyError.
          `    const expected = expectedVersion ?? aggregate.${ROW_VERSION_FIELD};`,
          savedVersionDecl("    "),
        ]
      : []),
    ...saveTransaction(agg, [
      ...(guarded
        ? [
            ...savePreconditionGuardedWrite(agg, {
              tableName,
              indent: "      ",
              insertValues: inserted("rootRow"),
              updateSet: updated("rootRow"),
              db: "tx",
            }),
          ]
        : versioned
          ? [
              `      const existing = await tx.select({ ${ROW_VERSION_FIELD}: schema.${tableName}.${ROW_VERSION_FIELD} }).from(schema.${tableName}).where(eq(schema.${tableName}.id, aggregate.id));`,
              `      if (existing.length === 0 && !${T.isStored}(aggregate)) {`,
              `        await tx.insert(schema.${tableName}).values(${inserted(rootRowInsert)});`,
              savedVersionOnInsert("        "),
              `      } else {`,
              `        const updated = await tx.update(schema.${tableName}).set(${updated(rootRowUpdate)}).where(and(eq(schema.${tableName}.id, aggregate.id), eq(schema.${tableName}.${ROW_VERSION_FIELD}, expected))).returning({ id: schema.${tableName}.id });`,
              `        if (updated.length === 0) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
              savedVersionOnUpdate("        "),
              `      }`,
            ]
          : [
              `      if (${T.isStored}(aggregate)) {`,
              `        const updated = await tx.update(schema.${tableName}).set(${updated("rootRow")}).where(eq(schema.${tableName}.id, aggregate.id)).returning({ id: schema.${tableName}.id });`,
              rowGone("        ", "updated.length === 0", agg.name),
              `      } else {`,
              `        await tx.insert(schema.${tableName}).values(${inserted("rootRow")}).onConflictDoUpdate({ target: schema.${tableName}.id, set: ${updated("rootRow")} });`,
              `      }`,
            ]),
    ]),
    versioned && !guarded && applySavedVersion("    "),
    rowSaved("    "),
    `    ${renderHonoStoreLogCall("repositorySave", `aggregate: "${agg.name}", id: aggregate.id as string`)}`,
    `    for (const event of dispatchAfterCommit) {`,
    `      ${renderHonoStoreLogCall("eventDispatched", `event_type: (event as { type: string }).type, aggregate: "${agg.name}", id: aggregate.id as string`)}`,
    `      await ${inRowTenant(agg, "this.events.dispatch(event)")};`,
    `    }`,
    `  }`,
    "",
    // Single-row hard-delete (containments + ref-collections fold into the
    // row's jsonb, so nothing cascades).  Gated on a reachable `destroy`.
    ...(emitsDelete
      ? guarded
        ? [...savePreconditionDeleteMethod(agg, { idType: idVar, tableName }), ""]
        : deletesByRowVersion(agg)
          ? [...rowVersionDeleteMethod(agg, { idType: idVar, tableName }), ""]
          : [
              `  async delete(id: ${idVar}): Promise<void> {`,
              `    await this.db.delete(schema.${tableName}).where(eq(schema.${tableName}.id, id));`,
              `  }`,
              "",
            ]
      : []),
    ...findMethods.flatMap((m) => [m, ""]),
    ...runMethods.flatMap((m) => [m, ""]),
    toWireMethod(agg, ctx),
    "",
    // `mask unless` response redaction — the routes call
    // `repo.toWireMasked(row, __maskUser)` for every masked aggregate whatever
    // its saving shape (pairwise F2).
    ...(aggregateWireMasked(agg) ? [toWireMaskedMethod(agg, ctx.payloads), ""] : []),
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

  // Everything this module emits: the criterion fns sit outside the class but
  // render Drizzle operators, so they are part of what the imports must cover.
  const renderedBody =
    criterionFns.length > 0 ? `${criterionFns.join("\n")}\n\n${bodyStr}` : bodyStr;
  // Import narrowing — mirror buildRepositoryFile.
  const bodyScan = stripStringLiterals(renderedBody);
  const voOrEnumImports = [...collectValueObjects(agg, ctx), ...collectEnums(agg, ctx)];
  const isValueUsed = (n: string): boolean =>
    new RegExp(`new\\s+${n}\\(|\\b${n}\\.\\w`).test(bodyScan);
  const voOrEnumReferenced = voOrEnumImports.filter((n) => new RegExp(`\\b${n}\\b`).test(bodyScan));
  let voOrEnumImportLine: string | false = false;
  if (voOrEnumReferenced.length > 0) {
    const anyValue = voOrEnumReferenced.some(isValueUsed);
    voOrEnumImportLine = anyValue
      ? `import { ${voOrEnumReferenced.map((n) => (isValueUsed(n) ? n : `type ${n}`)).join(", ")} } from "${barrel("value-objects")}";`
      : `import type { ${voOrEnumReferenced.join(", ")} } from "${barrel("value-objects")}";`;
  }
  const partNames = agg.parts.map((p) => p.name);
  const domainImports = [agg.name, ...partNames].join(", ");

  return lines(
    "// Auto-generated.  Do not edit by hand.",
    aggregateUsesMoneyDeep(agg, valueObjectPool(ctx)) && `import Decimal from "decimal.js";`,
    // Domain-side repository PORT this concrete implements (audit S7).
    repoPortImportSlot(),
    `import type { NodePgDatabase } from "drizzle-orm/node-postgres";`,
    // The paged find's sort-column allowlist is typed `AnyPgColumn` (as on the
    // relational builder); absent from a repository with no paged find.
    /\bAnyPgColumn\b/.test(spellMarkers(bodyScan)) &&
      `import type { AnyPgColumn } from "drizzle-orm/pg-core";`,
    drizzleImportLine(renderedBody),
    `import * as schema from "${barrel("schema")}";`,
    scopeImportLine(agg, bodyScan),
    repoUsesUser && tsImportSlot(authModule("user-types")),
    `import { ${domainImports} } from "${aggregateModule(agg.name)}";`,
    voOrEnumImportLine,
    `import * as Ids from "${barrel("ids")}";`,
    tsImportSlot(NODE_MODULES.errors, { order: ["AggregateNotFoundError", "ConcurrencyError"] }),
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    audited && stampImportLine(agg, { update: true }),
    // A principal-referencing WRITE scope binds the ambient accessor in the
    // `getById` pre-guard (a principal read filter lives in the scope helper), so
    // key off the emitted body (F2-ADP-5).
    /\brequireCurrentUser\(/.test(bodyScan) &&
      `import { requireCurrentUser } from "${authModule("middleware")}";`,
    `import { requestLog } from "${obsModule("als")}";`,
    "",
    `type ${DB} = ${TT.NodePgDatabase}<typeof schema>;`,
    "",
    renderedBody,
    "",
  );
}

function embeddedFindMethod(
  agg: EnrichedAggregateIR,
  find: FindIR,
  ctx: EnrichedBoundedContextIR,
  filterPred: string | null,
): string {
  const tableName = tsTableConst(agg.name);
  const usesUser = findUsesCurrentUser(find);
  const baseParams = find.params.map((p) => `${N.binding(p.name)}: ${renderTsType(p.type)}`);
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
  const ret = isArray ? `${agg.name}[]` : isOptional ? `${agg.name} | null` : agg.name;
  const rowsExpr = isArray ? "result.length" : "result == null ? 0 : 1";
  // Map a loaded row → domain instance (root columns + containment jsonb).
  const mapRow = lines(
    `(row) => {`,
    ...hydrateLocals(agg, "row", "      ", ctx),
    `      return ${hydrateRootExpr(agg, "row", ctx)};`,
    `    }`,
  );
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
      `  async ${find.name}(${pagedAll}): Promise<${pagedReturnType(agg.name)}> {`,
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
      `    const ${L.sortColumn} = Object.hasOwn(${L.sortColumns}, sort) ? ${L.sortColumns}[sort]! : schema.${tableName}.id;`,
      `    const ${L.orderBy} = dir === "desc" ? desc(${L.sortColumn}) : asc(${L.sortColumn});`,
      `    const ${L.countRows} = await this.db.select({ value: count() }).from(schema.${tableName})${whereClause};`,
      `    const ${L.total} = Number(${L.countRows}[0]?.value ?? 0);`,
      `    const ${L.totalPages} = pageSize > 0 ? Math.ceil(${L.total} / pageSize) : 0;`,
      `    const rows = await this.db.select().from(schema.${tableName})${whereClause}.orderBy(${L.orderBy}, ${drizzleClientSortTieBreak(tableName)}).limit(pageSize).offset(${L.offset});`,
      `    const ${L.items} = rows.map(${mapRow});`,
      `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${L.total}`)}`,
      `    return ${pagedEnvelopeLiteral(L)};`,
      `  }`,
    );
  }
  return lines(
    `  async ${find.name}(${params}): Promise<${ret}> {`,
    `    const rows = await this.db.select().from(schema.${tableName})${whereClause}.orderBy(${drizzleOrderBy(tableName, find.defaultSort)});`,
    `    ${tail}`,
    `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${rowsExpr}`)}`,
    `    return result;`,
    `  }`,
  );
}
