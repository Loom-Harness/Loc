import { sizeOf } from "../../ir/enrich/codec.js";
import { rowVersionGuarded } from "../../ir/enrich/version-check.js";
import { savesAsRead } from "../../ir/plan/list-judged.js";
import { type ReadRestriction, rowScopeWriteGuard } from "../../ir/plan/row-scope.js";
import { tenantFilterOf } from "../../ir/plan/tenant-compare.js";
import { rowTenantField } from "../../ir/plan/tenant-tables.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EntityPartIR,
  FindIR,
  RepositoryIR,
  RetrievalIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { directParentName } from "../../ir/util/containment-parent.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { defaultSortOrder, sortableFields } from "../../ir/util/sortable-fields.js";
import { tenantField } from "../../ir/util/tenant-field.js";
import { idTypeName } from "../../ir/util/view-names.js";
import { lines } from "../../util/code-builder.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { desugarAuthzFilterInApp } from "../_expr/authz-filter-inapp.js";
import { codePointCompare } from "../_expr/js-collection-ops.js";
import { tsPrivate } from "../_imports/ts.js";
import { numericEncode } from "../_numeric/target.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { runBypassesByRetrieval } from "../_persistence/run-bypass.js";
import { DOMAIN_NAMES, tsTableConst } from "../_symbols/plan.js";
import { type PositionTable, renderAt, renderElementAt } from "../_type/position.js";
import {
  asRead,
  keepSavedLine,
  listsInRowFunction,
  plainFieldsFunction,
  rootLocals,
  rootUpdate,
} from "./child-rows.js";
import {
  aggregateIsAudited,
  stampDocumentUpdateData,
  stampInsertCall,
  stampsOnUpdate,
} from "./emit/audit-stamp.js";
import { storedValueObject } from "./emit/value-objects.js";
import { inMemoryRunMethod, type RunLocals } from "./in-memory-run.js";
import {
  markAdmitted,
  markLoaded,
  removeMethod,
  saveOpening,
  storedRowType,
} from "./marked-rows.js";
import { TS_NUMERIC, tsExact } from "./numeric-codec.js";
import { queryMember, STORE_WORK, WORK_USER, workMember } from "./open-repository.js";
import { findParamBindings, pagedEnvelopeLiteral, pagedLocalNames } from "./paged-locals.js";
import { synthProjectionFinds } from "./projection-finds.js";
import {
  domainClass,
  domainClassType,
  domainTypeRef,
  renderModuleExpr,
  renderModuleType,
} from "./render-module-expr.js";
import type { FilterBypass } from "./repository-find-predicate.js";
import {
  allContextFilterEntries,
  drizzleOrderBy,
  readScopeUsesPrincipal,
} from "./repository-find-predicate.js";
import { deletesByRowVersion, rowVersionDeleteMethod } from "./repository-guarded-write.js";
import { repositoryHeader } from "./repository-header.js";
import { implementedPorts } from "./repository-port-builder.js";
import { STAMP, saveTransaction } from "./repository-save-builder.js";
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
// Document-shaped (`shape: document`) repository for the Hono/Drizzle
// backend — the TS counterpart of the .NET document emit.
//
// A document aggregate persists as ONE jsonb column (`(id, data,
// version)`) instead of the normalised table-per-entity tree.  Where
// C# needs snapshot records + STJ converters (private setters), TS is
// structural: the repository serialises the aggregate's public getters
// into a plain object (`<entity>ToDoc`) and rebuilds it through the
// same `_rehydrate({...})` factory the normalised hydrate uses
// (`<entity>FromDoc`).  Contained parts nest; references ride as id
// strings; finds evaluate in-memory over the rehydrated documents.
//
// The aggregate's serializer (`aggregate-wire.ts`) reads the domain
// instance's getters, not the DB row, so the wire contract is that of the
// normalised path.
// ---------------------------------------------------------------------------

export function buildDocumentRepositoryFile(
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
  // A principal-referencing (tenancy) capability filter evaluates the user
  // IN-APP over the rehydrated document: each read binds the user of the repository's
  // caller for it (`currentUser.tenantId`).  Fail-closed: `userOf` throws for nobody.
  const usesPrincipalFilter = readScopeUsesPrincipal(agg, ctx);
  const principalBind = usesPrincipalFilter ? `    const currentUser = ${WORK_USER};` : null;
  // `save` grows the optimistic-concurrency overload + a `delete` method under
  // the SAME gates the relational builder + routes-builder use, so a document
  // aggregate with a reachable `destroy` / a `versioned` capability (e.g. via
  // `crud`) compiles: the routes call `repo.delete(id)` and
  // `repo.save(agg, expectedVersion)` regardless of saving shape.
  const versioned = rowVersionGuarded(agg);
  // Lifecycle stamps land on the doc payload at INSERT — see the save()
  // comment below for why only the insert branch stamps.
  const audited = aggregateIsAudited(agg);
  const updateData = documentUpdate(
    agg,
    stampsOnUpdate(agg) ? stampDocumentUpdateData(agg, "data", STAMP) : "data",
  );
  const emitsDelete = !!canonicalDestroy(agg);
  // Root rehydrate call — a versioned root takes the authoritative `version`
  // COLUMN (`<rowVar>.version`), not the stale blob copy (see entityFromDocFn).
  const fromDocOf = (rowVar: string): string => documentFromRow(agg, rowVar);

  // Declared finds PLUS the query-time projections sourced from this aggregate.
  // A query-time projection route calls `repo.<projName>()` by name, and it does
  // that whatever the aggregate's SAVING SHAPE — the relational and MikroORM
  // builders both synthesise the read, and this one silently did not, so a
  // `projection … from <document aggregate>` emitted a project whose routes
  // named a method the repository never declared (TS2339 on `tsc`, an
  // AttributeError-equivalent at request time).  The synthesised finds are
  // parameterless array reads whose `filter` is the projection's own `where`, so
  // `documentFindMethod` renders them exactly like a declared filtered find:
  // load the table, rehydrate, narrow in-app.
  const findMethods = [...(repo?.finds ?? []), ...synthProjectionFinds(agg.name, ctx)].map((find) =>
    documentFindMethod(agg, find, ctx),
  );

  // Capability filter (e.g. soft-delete / tenancy) applied in-app on the by-id
  // reads so a hidden / cross-tenant record reads as not-found, matching the
  // find paths above.
  const capRec = documentCapabilityBody(agg, ctx, "rec");
  const capX = documentCapabilityBody(agg, ctx, "x");
  const inTenant = drizzleTenant(agg, documentTenant(agg, ctx));
  const byTenant = inTenant.length > 0 ? `.where(${inTenant[0]})` : "";
  /** `id` beside the tenant. */
  const inTenantToo = (id: string): string =>
    inTenant.length > 0 ? `${T.and}(${id}, ${inTenant[0]})` : id;
  const runMethods = documentRunMethods(
    agg,
    ctx,
    ({ all, rows }, bypass) => [
      `    const ${rows} = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${drizzleTenant(
        agg,
        documentTenant(agg, ctx, bypass),
      )
        .map((c) => `.where(${c})`)
        .join("")}.orderBy(${T.schema}.${tableName}.id));`,
      `    const ${all} = ${rows}.map((r) => ${fromDocOf("r")});`,
    ],
    WORK_USER,
  );

  const rootOn = (version: string, conjuncts: readonly string[]) => {
    const table = `${T.schema}.${tableName}`;
    const { before, data } = documentRootData(
      agg,
      updateData,
      `tx.select({ data: ${table}.data }).from(${table}).where(${allOf(stored)}).for("update").then((rows) => rows[0])`,
    );
    const set = `{ ${data}, ${ROW_VERSION_FIELD}: ${version} }`;
    return rootUpdate(agg, ctx, "        ", {
      ...drizzleRootUpdate(agg, tableName, set, conjuncts, { whole: true }),
      before,
    });
  };
  const versionedRoot = rootOn("expected + 1", [
    ...stored,
    `${T.eq}(${T.schema}.${tableName}.${ROW_VERSION_FIELD}, expected)`,
  ]);
  const plainRoot = rootOn(`(existing[0]?.${ROW_VERSION_FIELD} ?? 0) + 1`, stored);

  const classStr = lines(
    ...documentListsFunction(agg, ctx),
    `export class ${agg.name}Repository implements ${implementedPorts(agg.name)} {`,
    // Explicit field declarations + constructor assignments, not
    // parameter properties — see emit/value-objects.ts's renderValueObject.
    ...workMember(database),
    "",
    QUERY_SLOT,
    `  async findById(id: ${idVar}): Promise<${storedRowType(agg, ctx)} | null> {`,
    ...(principalBind && capRec ? [principalBind] : []),
    `    const rows = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName}).where(${inTenantToo(`${T.eq}(${T.schema}.${tableName}.id, id)`)}));`,
    `    const row = rows[0];`,
    `    ${renderHonoStoreLogCall("aggregateLoaded", `aggregate: "${agg.name}", id: id as string, found: !!row`)}`,
    `    if (!row) return null;`,
    // No capability filter → return the rehydrated doc directly (byte-identical
    // to the pre-DEBT-02 emission); with one, bind it and gate by the predicate.
    ...(capRec
      ? [
          `    const rec = ${fromDocOf("row")};`,
          `    if (!(${capRec})) return null;`,
          `    return rec;`,
        ]
      : [`    return ${fromDocOf("row")};`]),
    `  }`,
    "",
    ...blobGetByIdLines(agg, ctx, idVar),
    "",
    `  async findManyByIds(ids: ${idVar}[]): Promise<${storedRowType(agg, ctx)}[]> {`,
    `    if (ids.length === 0) return [];`,
    ...(principalBind && capX ? [principalBind] : []),
    `    const rows = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName}).where(${inTenantToo(`${T.inArray}(${T.schema}.${tableName}.id, ids)`)}).orderBy(${drizzleOrderBy(tableName)}));`,
    `    return rows.map((r) => ${fromDocOf("r")})${capX ? `.filter((x) => ${capX})` : ""};`,
    `  }`,
    "",
    // The unbounded list read: every row, capability-filtered like the by-id reads.
    `  async findAll(): Promise<${storedRowType(agg, ctx)}[]> {`,
    ...(principalBind && capX ? [principalBind] : []),
    `    const rows = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${byTenant}.orderBy(${drizzleOrderBy(tableName)}));`,
    `    return rows.map((r) => ${fromDocOf("r")})${capX ? `.filter((x) => ${capX})` : ""};`,
    `  }`,
    "",
    // Versioned: the UPDATE is CAS-guarded on the expected version (from the
    // route's `If-Match`, falling back to the loaded version) and a 0-row
    // update is a lost race → `ConcurrencyError` (409).  Non-versioned keeps
    // the unconditional write.  Mirrors repository-save-builder.ts.
    saveOpening(agg, ctx, versioned ? ", expectedVersion?: number" : ""),
    ...attach,
    `    const data = ${N.stem(agg.name)}ToDoc(aggregate);`,
    ...(versioned
      ? [
          `    const expected = expectedVersion ?? aggregate.${ROW_VERSION_FIELD};`,
          savedVersionDecl("    "),
        ]
      : []),
    ...saveTransaction(agg, [
      ...rootLocals(agg, "      "),
      `      if (isNew) {`,
      // The `onCreate` stamps (`timestamped` / `attributed`, `tenantOwned`'s tenantId, a
      // hand-written `stamp onCreate`) land HERE, on the doc payload, exactly as
      // the relational path lands them on the row (`.values(stampInsert(row))`,
      // emit/audit-stamp.ts).  A document aggregate has one opaque jsonb column,
      // so the stamped fields live INSIDE `data` — but the helper is the same one,
      // and the save is the same upsert, so the create lifecycle stamps once.
      //
      // The UPDATE branch lays only the `onUpdate` stamps over the blob
      // (`stampDocumentUpdateData`): `stampUpdate` drops the create-only fields
      // from its result, so spreading it over `data` leaves `tenantId` and the
      // other create stamps on the values the rehydrated aggregate carries.
      //
      // Without this a `tenantOwned` document row was written with an EMPTY
      // tenant and was invisible to every principal INCLUDING ITS CREATOR — the
      // read filter is correct, and `"" === currentUser.tenantId` is false, so a
      // 201 create was followed by a 404 on every read, update and destroy.
      `        await tx.insert(${T.schema}.${tableName}).values({ id: aggregate.id as string, ${documentInsert(agg, audited ? stampInsertCall(agg, "data", STAMP) : "data")}, ${ROW_VERSION_FIELD}: 1 });`,
      versioned && savedVersionOnInsert("        "),
      `      } else {`,
      ...(versioned
        ? [
            ...versionedRoot.lines,
            `        if (${versionedRoot.updated} === 0) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
            savedVersionOnUpdate("        "),
          ]
        : [
            `        const existing = await tx.select({ ${ROW_VERSION_FIELD}: ${T.schema}.${tableName}.${ROW_VERSION_FIELD} }).from(${T.schema}.${tableName}).where(${T.eq}(${T.schema}.${tableName}.id, aggregate.id));`,
            ...plainRoot.lines,
            rowLost("        ", `${plainRoot.updated} === 0`, agg, ctx),
          ]),
      `      }`,
      ...keepSavedLine(agg, ctx, "      ", drizzleVersion(`${T.schema}.${tableName}`)),
    ]),
    versioned && applySavedVersion("    "),
    `    ${renderHonoStoreLogCall("repositorySave", `aggregate: "${agg.name}", id: aggregate.id as string`)}`,
    `  }`,
    "",
    // Hard-delete the single document row.  Contained parts / references live
    // inside the jsonb, so there's nothing to cascade.  Gated on a reachable
    // `destroy` (the routes only call `repo.delete` then).
    ...(emitsDelete
      ? deletesByRowVersion(agg)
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
    // Document (de)serialisers — module-level so they can recurse into
    // contained parts without widening the class surface.
    docTypeAlias(agg, true, agg.name, ctx),
    "",
    ...agg.parts.flatMap((p) => [docTypeAlias(p, false, agg.name, ctx), ""]),
    entityToDocFn(agg, agg, ctx),
    "",
    ...storedDocumentFn(agg),
    ...agg.parts.flatMap((p) => [entityToDocFn(agg, p, ctx), ""]),
    entityFromDocFn(agg, agg, agg.name, ctx),
    "",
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

  return lines(
    ...repositoryHeader(agg),
    "",
    `type ${DB} = ${TT.NodePgDatabase}<typeof ${T.schema}>;`,
    "",
    bodyStr,
    "",
  );
}

// --- find methods (in-memory over rehydrated documents) -------------------

/** The aggregate of a stored row: its document, with the tenant and the version its
 *  own columns hold. */
export function documentFromRow(agg: EnrichedAggregateIR, row: string): string {
  const type = docType(agg.name);
  const tenant = tenantField(agg)?.name;
  const data = tenant
    ? `{ ...(${row}.data as Omit<${type}, ${JSON.stringify(tenant)}>), ${tenant}: ${row}.${tenant} } as ${type}`
    : `${row}.data as ${type}`;
  const version = rowVersionGuarded(agg) ? `, ${row}.${ROW_VERSION_FIELD}` : "";
  return `${N.stem(agg.name)}FromDoc(this.#work, ${data}${version}${savesAsRead(agg) ? `, ${row}.xmin` : ""})`;
}

const storedDocument = (agg: AggregateIR): string => `${N.stem(agg.name)}StoredDoc`;

/** The members an insert writes for the document `data`: the tenant of the row
 *  goes to its own column and is not repeated in the document. */
export function documentInsert(agg: AggregateIR, data: string): string {
  if (tenantField(agg)) return `...${storedDocument(agg)}(${data})`;
  return data === "data" ? "data" : `data: ${data}`;
}

/** The members an update writes: a row never changes its tenant. */
export function documentUpdate(agg: AggregateIR, data: string): string {
  if (tenantField(agg)) return `data: ${storedDocument(agg)}(${data}).data`;
  return data === "data" ? "data" : `data: ${data}`;
}

/** `rowsBelow` and `plainFields` of a document store module. */
export const documentListsFunction = (
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string[] => [
  ...listsInRowFunction(agg, (member) => `__doc__0.${member}`, [
    `const __doc__0 = ${N.stem(agg.name)}ToDoc(aggregate);`,
  ]),
  ...plainFieldsFunction(
    agg,
    ctx,
    (f) => `${f.name}: ${serializeField(f.type, `aggregate.${f.name}`, ctx)}`,
  ),
];

/** What an UPDATE of the document writes, and the lines before it.  One that writes the plain
 *  fields alone takes the parts and lists of the stored document: `row` reads it, and locks
 *  it until the update. */
export function documentRootData(
  agg: EnrichedAggregateIR,
  updateData: string,
  row: string,
): { readonly before: readonly string[]; readonly data: string } {
  if (!savesAsRead(agg)) return { before: [], data: updateData };
  const own = updateData === "data" ? "data" : updateData.slice("data: ".length);
  const type = docType(agg.name);
  return {
    before: [
      `const __held__0 = plain ? ((await ${row})?.data as ${type} | undefined) : undefined;`,
      `const __saved__0 = plain === undefined ? ${own} : { ...__held__0, ...${T.setOf}(${own}, plain) };`,
    ],
    data: "data: __saved__0",
  };
}

/** `<agg>StoredDoc`: the tenant and the document as the row stores them. */
export function storedDocumentFn(agg: AggregateIR): string[] {
  const tenant = tenantField(agg)?.name;
  if (!tenant) return [];
  return [
    `function ${storedDocument(agg)}({ ${tenant}, ...data }: ${docType(agg.name)}) {`,
    `  return { ${tenant}, data };`,
    "}",
    "",
  ];
}

/** One `run<Retrieval>` per context retrieval over a `shape: document`
 *  aggregate, on either adapter — `loadLines` is the adapter's id-ordered
 *  whole-table load binding the rehydrated documents to `all`.  The load is
 *  RAW but for the tenant: the runner re-applies the capability conjunct itself, minus what the
 *  retrieval's call sites name in their `ignoring` clauses (one method serves
 *  every call site, so it takes their union — `run-bypass.ts`). */
export function documentRunMethods(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  loadLines: (names: RunLocals, bypass?: FilterBypass) => readonly string[],
  /** The user a predicate reads, as an expression. */
  caller: string,
): string[] {
  const bypasses = runBypassesByRetrieval(ctx, agg.name);
  return aggregateRetrievals(agg, ctx).map((r) =>
    inMemoryRunMethod(agg, ctx, r, {
      loadLines: (names) => loadLines(names, bypasses.get(r.name)),
      capability: documentCapabilityBody(agg, ctx, "x", bypasses.get(r.name)),
      caller,
    }),
  );
}

/** The context retrievals whose candidate is `agg` — each is a `run<Name>`
 *  method on `agg`'s repository, whatever its saving shape. */
export function aggregateRetrievals(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): RetrievalIR[] {
  return (ctx.retrievals ?? []).filter(
    (r) => r.targetType.kind === "entity" && r.targetType.name === agg.name,
  );
}

/** A `shape: document` aggregate stores every field inside the `data` jsonb
 *  column, so a capability `filter` can't be a SQL column predicate — it's
 *  applied in-app against the rehydrated aggregate (the read already
 *  deserialises every row, so this matches the document read model).  Returns
 *  the boolean body under `varName` (`!varName.isDeleted`), AND-ed across ALL
 *  the aggregate's filters, or null.  A principal/tenancy predicate renders its
 *  `currentUser.<claim>` access against a `currentUser` binding the caller
 *  introduces (the user of the repository's caller for by-id reads, the find's own
 *  `currentUser` param when it has one).
 *
 *  An `authz-filter` SENTINEL (a policy `deny`) is desugared to ordinary IR
 *  first: it exists to be intercepted by a backend's QUERY-filter translator,
 *  and this path has no query to translate into.  In-app, the decision is a
 *  plain expression over the rehydrated row.
 *
 *  `bypass` is the READ's OWN `ignoring <Cap>` / `ignoring *` clause.  It used
 *  to be absent here, so the predicate came from the aggregate's default filter
 *  set and every find reused it: a declared `find … ignoring softDeletable` on
 *  a `shape: document` aggregate STILL filtered the soft-deleted rows out —
 *  wrong data, fail-closed, no diagnostic (M-T6.51; the elixir twin is §A11,
 *  fixed in #2667).  Bypassed entries are now dropped through the same
 *  `allContextFilterEntries` the relational and MikroORM builders use, so all
 *  three adapters answer `ignoring` from one rule. */
export function documentCapabilityBody(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  varName: string,
  bypass?: FilterBypass,
  /** The restrictions to render; absent, every one. */
  applies?: (r: ReadRestriction) => boolean,
): string | null {
  const preds = allContextFilterEntries(agg, ctx, bypass, applies).map(
    (e) =>
      `(${renderModuleExpr(desugarAuthzFilterInApp(e.predicate, agg.name), { thisName: varName })})`,
  );
  return preds.length > 0 ? preds.join(" && ") : null;
}

/** The tenant filter of a read as its query asks it: the row's tenant column and the
 *  caller's tenant.  A document's other fields are inside `data`, so the predicate over
 *  the rehydrated aggregate still decides; the query keeps the other tenants' rows out of
 *  the process.  Undefined for a read that drops the filter (`ignoring`), and where a
 *  policy opens rows of another tenant, whose filter is no plain compare. */
export function documentTenant(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  bypass?: FilterBypass,
): { field: string; value: string } | undefined {
  const field = rowTenantField(agg);
  if (field === undefined) return undefined;
  for (const { predicate } of allContextFilterEntries(agg, ctx, bypass)) {
    const caller = tenantFilterOf(predicate, field.name);
    if (caller) return { field: field.name, value: `${renderModuleExpr(caller)} as string` };
  }
  return undefined;
}

/** Its Drizzle conjunct, and its MikroORM member. */
const drizzleTenant = (agg: AggregateIR, t: ReturnType<typeof documentTenant>): string[] =>
  t ? [`${T.eq}(${T.schema}.${tsTableConst(agg.name)}.${t.field}, ${t.value})`] : [];
export const mikroWhere = (members: readonly string[]): string =>
  members.length > 0 ? `{ ${members.join(", ")} }` : "{}";
export const mikroTenant = (t: ReturnType<typeof documentTenant>): string[] =>
  t ? [`${t.field}: ${t.value}`] : [];

/** The aggregate's write guard (authorization — the WRITE
 *  scope is strictly narrower than the read scope) as an IN-APP boolean over a
 *  rehydrated aggregate bound to `varName`, or null when nothing narrows.
 *
 *  The blob-shaped stores (`shape: document`, and the event-sourced stream —
 *  neither has queryable columns) cannot push the write scope into a `where`,
 *  so the command load checks it over the loaded instance instead.  Same
 *  sentinel desugar as {@link documentCapabilityBody}: `deny` collapses to the
 *  `false` literal, which callers should special-case into an unconditional
 *  not-found rather than emitting `if (!(false))`. */
export function documentWriteScopeBody(agg: EnrichedAggregateIR, varName: string): string | null {
  const guard = rowScopeWriteGuard(agg, { split: true });
  if (!guard) return null;
  return renderModuleExpr(desugarAuthzFilterInApp(guard.predicate, agg.name), {
    thisName: varName,
  });
}

/** True when the aggregate's write scope denies EVERY row (`policy { deny write
 *  on X }`) — the in-app form is the constant `false`, so a command load can
 *  answer not-found without loading anything. */
export function writeScopeDeniesAll(agg: EnrichedAggregateIR): boolean {
  return rowScopeWriteGuard(agg, { split: true })?.deniesAll === true;
}

/** The `getById` body lines for a BLOB shape (`shape: document`, event-sourced
 *  stream) on the DRIZZLE adapter — the in-app twin of the relational
 *  pre-guard, and the exact shape `mikroBlobGetByIdLines` (emit/mikroorm.ts)
 *  already emits on the MikroORM adapter.  Every mutation route loads through
 *  `getById`, so that is where a narrowed write scope is enforced: a row the
 *  caller may READ but not WRITE reads as missing (404).  Byte-identical to the
 *  plain `findById` + not-found throw when nothing narrows. */
export function blobGetByIdLines(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  idVar: string,
): readonly string[] {
  const notFound = tsNotFoundThrow(agg.name, "id");
  // `deny write` → the in-app form is the constant `false`, so no row is ever
  // writable: answer not-found without loading (and without emitting the
  // `if (!(false))` a constant-condition lint would flag).
  if (writeScopeDeniesAll(agg)) {
    return [
      `  async getById(id: ${idVar}): Promise<${storedRowType(agg, ctx)}> {`,
      `    // policy { deny write on ${agg.name} } — no row is in write scope.`,
      `    ${notFound}`,
      `  }`,
    ];
  }
  const pred = documentWriteScopeBody(agg, "found");
  const bind =
    pred && rowScopeWriteGuard(agg, { split: true })?.usesPrincipal
      ? [`    const currentUser = ${WORK_USER};`]
      : [];
  return [
    `  async getById(id: ${idVar}): Promise<${storedRowType(agg, ctx)}> {`,
    ...bind,
    `    const found = await this.findById(id);`,
    `    if (!found) ${notFound}`,
    ...(pred ? [`    if (!(${pred})) ${notFound}`] : []),
    markAdmitted(agg, ctx),
    `  }`,
  ];
}

/** The extra parameters a PAGED find carries, in the order every route /
 *  workflow caller passes them (the relational builder's `pagedParams`). */
export const PAGED_TAIL_PARAMS = [
  "page: number",
  "pageSize: number",
  "sort: string",
  "dir: string",
] as const;

/** The wrapper type a paged find returns — identical on every saving shape,
 *  because the ROUTE contract (`<Agg>Paged`) does not vary with persistence. */
export function pagedReturnType(row: string): string {
  return `{ items: ${row}[]; page: number; pageSize: number; total: number; totalPages: number }`;
}

/** IN-MEMORY paging tail for a BLOB shape (`shape: document`, event-sourced
 *  stream) — the body lines after `matchedVar` holds the full filtered list.
 *
 *  Neither shape has queryable columns to push `ORDER BY`/`LIMIT` into, so the
 *  page is taken over the rehydrated list, exactly as java's document/event
 *  stores do (`inMemoryPagedSortLines` + `skip`/`limit`).  The comparator table
 *  is the SAME `?sort=` whitelist every other layer validates against
 *  (`sortableFields`), with an unknown key falling back to `id` — so a paged
 *  find answers the same contract on every saving shape (F2-CB-C1: these
 *  builders used to classify only `array` / `optional` returns, so a `paged`
 *  find fell through to the single-get branch and the emitted repository did
 *  not match the route built for it). */
export function inMemoryPagedTailLines(
  agg: EnrichedAggregateIR,
  /** The type of a row in the list. */
  row: string,
  L: InMemoryPagedLocals,
  find: FindIR,
): string[] {
  const findName = find.name;
  const matchedVar = L.matched;
  const cmpEntries = sortableFields(agg).map(
    (f) => `${JSON.stringify(f)}: (a, b) => (${inMemoryFieldCompare(agg, f)})`,
  );
  // An unwhitelisted `sort` (the route's `""` default) takes the read's
  // declared order (`defaultSortOrder`), term by term.
  const declared = defaultSortOrder(find.defaultSort);
  const declaredCmp = declared
    ? `(a: ${row}, b: ${row}) => ${declared
        .map((t) => `${t.direction === "desc" ? "-" : ""}(${inMemoryFieldCompare(agg, t.field)})`)
        .join(" || ")}`
    : undefined;
  const clientCmp = `(dir === "desc" ? (a: ${row}, b: ${row}) => -${L.__base}(a, b) : ${L.__base})`;
  return [
    `    const ${L.__cmps}: Record<string, (a: ${row}, b: ${row}) => number> = { ${cmpEntries.join(", ")} };`,
    `    const ${L.__base} = ${L.__cmps}[sort] ?? ${L.__cmps}["id"]!;`,
    declaredCmp
      ? `    const ${L.__cmp} = Object.hasOwn(${L.__cmps}, sort) ? ${clientCmp} : ${declaredCmp};`
      : `    const ${L.__cmp} = ${clientCmp};`,
    `    const ${L.total} = ${matchedVar}.length;`,
    `    const ${L.totalPages} = pageSize > 0 ? Math.ceil(${L.total} / pageSize) : 0;`,
    `    const ${L.offset} = (page - 1) * pageSize;`,
    `    const ${L.items} = [...${matchedVar}].sort(${L.__cmp}).slice(${L.offset}, ${L.offset} + pageSize);`,
    `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${findName}", rows: ${L.total}`)}`,
    `    return ${pagedEnvelopeLiteral(L)};`,
  ];
}

/** The ascending three-way comparison of field `f` between two rehydrated
 *  aggregates bound to `a` and `b` — the in-memory twin of a SQL `ORDER BY` on
 *  that column, shared by the paged finds and the criterion runner
 *  (`in-memory-run.ts`).
 *
 *  `Number(...)` covers every ordered scalar this backend represents as a
 *  number-like: int/decimal are numbers, money is a decimal.js `Decimal`
 *  (numeric `valueOf`), bool coerces to 0/1, and a `Date` coerces to its epoch
 *  milliseconds.  A `long` compares as the `bigint` it is.  Everything else (string, enum, json) orders as text — the
 *  same two families the SQL `ORDER BY` collapses to. */
export function inMemoryFieldCompare(agg: EnrichedAggregateIR, f: string): string {
  // A provenanced field orders as text: its value crosses as the carrier.
  const field = agg.fields.find((x) => x.name === f);
  const t = field
    ? field.provenanced
      ? undefined
      : field.type
    : agg.derived.find((d) => d.name === f)?.type;
  const prim = t?.kind === "optional" ? t.inner : t;
  const name = prim?.kind === "primitive" ? prim.name : undefined;
  const numeric =
    name === "int" ||
    name === "decimal" ||
    name === "money" ||
    name === "bool" ||
    name === "datetime";
  // The one sort order (`src/ir/plan/sort-order.ts`): an absent key last (the
  // caller negates the whole comparison for `desc`, which puts it first), text
  // and enums by code point.
  const present = numeric
    ? "Number(keyA) - Number(keyB)"
    : name === "long"
      ? "keyA < keyB ? -1 : keyA > keyB ? 1 : 0"
      : `((textA, textB) => ${codePointCompare("textA", "textB")})(String(keyA), String(keyB))`;
  return `((keyA, keyB) => keyA == null ? (keyB == null ? 0 : 1) : keyB == null ? -1 : ${present})(a.${f}, b.${f})`;
}

/** The locals an in-memory paged find declares (the caller's `matched` list
 *  plus {@link inMemoryPagedTailLines}' own), renamed off any same-named find
 *  param — see `paged-locals.ts`. */
export type InMemoryPagedLocals = ReturnType<typeof inMemoryPagedLocals>;
export function inMemoryPagedLocals(params: readonly { name: string }[]) {
  return pagedLocalNames(
    ["matched", "__cmps", "__base", "__cmp", "total", "totalPages", "offset", "items"] as const,
    findParamBindings(params),
  );
}

function documentFindMethod(
  agg: EnrichedAggregateIR,
  find: FindIR,
  ctx: EnrichedBoundedContextIR,
): string {
  const tableName = tsTableConst(agg.name);
  const usesUser = findUsesCurrentUser(find);
  const baseParams = find.params.map((p) => `${N.binding(p.name)}: ${renderModuleType(p.type)}`);
  const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(", ");
  const pred = findPredicate(agg, find, ctx);
  const isArray = find.returnType.kind === "array";
  const isOptional = find.returnType.kind === "optional";
  const stored = storedRowType(agg, ctx);
  const ret = isArray ? `${stored}[]` : isOptional ? `${stored} | null` : stored;
  // Capability filter narrows `all` to the visible set BEFORE the find's own
  // predicate runs, so a find never returns a capability-hidden (soft-deleted)
  // record — UNLESS this find carries its own `ignoring` clause, in which case
  // the named (or all) capability conjuncts are dropped for this read only.
  // Recomputed PER FIND: the aggregate-wide predicate that used to be reused
  // here could not see `bypassAll` / `bypassCaps` at all (M-T6.51).  The
  // synthesised query-time-projection reads carry the projection's own bypass
  // on their `FindIR` (`projection-finds.ts`), so they inherit this correctly.
  const cap = documentCapabilityBody(agg, ctx, "x", {
    bypassAll: find.bypassAll,
    bypassCaps: find.bypassCaps,
  });
  const [inTenant] = drizzleTenant(
    agg,
    documentTenant(agg, ctx, { bypassAll: find.bypassAll, bypassCaps: find.bypassCaps }),
  );
  const byTenant = inTenant ? `.where(${inTenant})` : "";
  const allExpr = cap ? `all.filter((x) => ${cap})` : "all";
  const selector = isArray
    ? pred
      ? `${allExpr}.filter(${pred})`
      : allExpr
    : isOptional
      ? `${allExpr}.find(${pred ?? "() => true"}) ?? null`
      : `${allExpr}.find(${pred ?? "() => true"})!`;
  const rowsExpr = isArray ? "result.length" : "result == null ? 0 : 1";
  // A principal capability filter needs `currentUser` in scope.  A find that
  // already takes a `currentUser: User` param (findUsesCurrentUser) reuses it;
  // otherwise bind the user of the repository's own caller (fail-closed).
  const needsPrincipalBind = readScopeUsesPrincipal(agg, ctx) && !usesUser;
  const loadLines = [
    ...(needsPrincipalBind ? [`    const currentUser = ${WORK_USER};`] : []),
    // ORDER BY id — a document aggregate's whole-table read is the root LIST
    // route's only source, and an unordered `select` answers in Postgres heap
    // order, which MOVES a row the moment an `update` rewrites its tuple.  The
    // java document store has ordered here since it was written; the other four
    // did not, so the same fixture answered one order on java and another
    // everywhere else — caught by the wire golden, not by any assertion.  `id`
    // is the primary key, so this is an index scan, not a sort.
    `    const rows = await this.#query((__conn) => __conn.select(${drizzleRootColumns(agg, `${T.schema}.${tableName}`)}).from(${T.schema}.${tableName})${byTenant}.orderBy(${T.schema}.${tableName}.id));`,
    `    const all = rows.map((r) => ${documentFromRow(agg, "r")});`,
  ];
  // `find … paged` — the route is built for the paged contract, so the
  // repository has to answer it (F2-CB-C1).  The match set is the same
  // capability-filtered, predicate-filtered list the array branch computes;
  // only the tail (sort + slice + totals) differs.
  if (pagedReturn(find.returnType)) {
    const pagedParams = [...baseParams, ...PAGED_TAIL_PARAMS];
    const pagedAll = (usesUser ? [...pagedParams, `currentUser: ${TT.User}`] : pagedParams).join(
      ", ",
    );
    const L = inMemoryPagedLocals(find.params);
    return lines(
      `  async ${find.name}(${pagedAll}): Promise<${pagedReturnType(storedRowType(agg, ctx))}> {`,
      ...loadLines,
      `    const ${L.matched} = ${pred ? `${allExpr}.filter(${pred})` : allExpr};`,
      ...inMemoryPagedTailLines(agg, storedRowType(agg, ctx), L, find),
      `  }`,
    );
  }
  return lines(
    `  async ${find.name}(${params}): Promise<${ret}> {`,
    ...loadLines,
    `    const result = ${selector};`,
    `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${rowsExpr}`)}`,
    `    return result;`,
    `  }`,
  );
}

/** In-memory predicate `(x) => …` for a document find, or `undefined`
 *  for a filter-less find (findAll). */
export function findPredicate(
  agg: AggregateIR,
  find: FindIR,
  ctx: EnrichedBoundedContextIR,
): string | undefined {
  void agg;
  void ctx;
  return find.filter ? `(x) => ${renderModuleExpr(find.filter, { thisName: "x" })}` : undefined;
}

// --- document (de)serialisers --------------------------------------------

export function entityToDocFn(
  agg: EnrichedAggregateIR,
  entity: AggregateIR | EntityPartIR,
  ctx: EnrichedBoundedContextIR,
): string {
  const fnName = `${N.stem(entity.name)}ToDoc`;
  const entries: string[] = [`id: a.id as string`];
  if (isPart(entity)) entries.push(`parentId: a.parentId as string`);
  for (const f of entity.fields) {
    entries.push(`${f.name}: ${serializeField(f.type, `a.${f.name}`, ctx)}`);
  }
  for (const c of entity.contains) {
    const toDoc = N.stem(c.partName);
    entries.push(
      c.collection
        ? `${c.name}: a.${c.name}.map((e) => ${toDoc}ToDoc(e))`
        : c.optional
          ? `${c.name}: a.${c.name} == null ? null : ${toDoc}ToDoc(a.${c.name})`
          : `${c.name}: ${toDoc}ToDoc(a.${c.name})`,
    );
  }
  return lines(
    `function ${fnName}(a: ${domainClassType(agg, entity)}): ${docType(entity.name)} {`,
    `  return { ${entries.join(", ")} };`,
    `}`,
  );
}

export function entityFromDocFn(
  agg: EnrichedAggregateIR,
  entity: AggregateIR | EntityPartIR,
  /** The entity whose id a part's `parentId` is: the part that contains it, else the root. */
  parentName: string,
  ctx: EnrichedBoundedContextIR,
): string {
  const fnName = `${N.stem(entity.name)}FromDoc`;
  // The `version` COLUMN is authoritative — the blob's copy lags a write (it's
  // serialised at save time, before the column is bumped), so a versioned ROOT
  // takes the column as a `version` param and ignores `d.version`.  Without
  // this the loaded aggregate's version is stale, and the CAS `save` (which the
  // route feeds `aggregate.version` when there's no `If-Match`) 409s on the
  // next update.  Parity with the python document repo (`_x_from_doc(raw, version)`).
  const isRoot = entity === agg;
  const versionedRoot = isRoot && rowVersionGuarded(agg);
  const entries: string[] = [`id: ${T.Ids}.${entity.name}Id(d.id)`];
  if (!isRoot) entries.push(`parentId: ${T.Ids}.${parentName}Id(d.parentId)`);
  for (const f of entity.fields) {
    if (versionedRoot && f.name === ROW_VERSION_FIELD) {
      entries.push(`${ROW_VERSION_FIELD}: rowVersion`);
      continue;
    }
    entries.push(`${f.name}: ${deserializeField(f.type, `d.${f.name}`, ctx)}`);
  }
  for (const c of entity.contains) {
    const fromDoc = N.stem(c.partName);
    entries.push(
      c.collection
        ? `${c.name}: (d.${c.name} ?? []).map((x) => ${fromDoc}FromDoc(x))`
        : c.optional
          ? `${c.name}: d.${c.name} == null ? null : ${fromDoc}FromDoc(d.${c.name})`
          : `${c.name}: ${fromDoc}FromDoc(d.${c.name})`,
    );
  }
  const instance = `${domainClass(agg, entity)}._rehydrate({ ${entries.join(", ")} })`;
  return lines(
    `function ${fnName}(${isRoot ? `work: ${STORE_WORK}, ` : ""}d: ${docType(entity.name)}${versionedRoot ? ", rowVersion: number" : ""}${isRoot && savesAsRead(agg) ? ", xmin: string | undefined" : ""}): ${isRoot ? storedRowType(agg, ctx) : domainClassType(agg, entity)} {`,
    `  return ${isRoot ? markLoaded(agg, ctx, asRead(agg, ctx, instance, { work: "work", xmin: "xmin" }), "work") : instance};`,
    `}`,
  );
}

/** The stored document shape of `entity`, a type private to its repository. */
export const docType = (entity: string): string => tsPrivate(`${entity}Doc`);

export function docTypeAlias(
  entity: AggregateIR | EntityPartIR,
  isRoot: boolean,
  rootName: string,
  ctx: EnrichedBoundedContextIR,
): string {
  const members: string[] = ["id: string"];
  if (!isRoot) members.push(`parentId: string`);
  void rootName;
  for (const f of entity.fields) members.push(`${f.name}: ${docFieldType(f.type, ctx)}`);
  for (const c of entity.contains) {
    members.push(
      c.collection
        ? `${c.name}: ${docType(c.partName)}[]`
        : c.optional
          ? `${c.name}: ${docType(c.partName)} | null`
          : `${c.name}: ${docType(c.partName)}`,
    );
  }
  return `type ${docType(entity.name)} = { ${members.join("; ")} };`;
}

function isPart(e: AggregateIR | EntityPartIR): e is EntityPartIR {
  return "parentName" in e;
}

export function serializeField(t: TypeIR, accessor: string, ctx: BoundedContextIR): string {
  if (t.kind === "optional") {
    return `(${accessor} == null ? null : ${serializeField(t.inner, accessor, ctx)})`;
  }
  if (t.kind === "primitive") {
    // The size holds in JSON as in a column; it is JSON that would not check it.
    if (t.name === "money") return tsExact(sizeOf(t), "repo-write", accessor);
    // JSON has no form for a number that is not finite, so it is refused.
    if (t.name === "decimal") return `${T.finite}(${accessor})`;
    if (t.name === "datetime") return `${accessor}.toISOString()`;
    if (t.name === "long") return numericEncode(TS_NUMERIC, "long", "dto-map", accessor);
    return accessor;
  }
  if (t.kind === "id") return `${accessor} as string`;
  if (t.kind === "enum") return accessor;
  if (t.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, t.name);
    if (!vo) return accessor;
    return `{ ${vo.fields.map((vf) => `${vf.name}: ${serializeField(vf.type, `${accessor}.${N.prop(vf.name)}`, ctx)}`).join(", ")} }`;
  }
  if (t.kind === "array") {
    if (t.element.kind === "id") return `${accessor}.map((x) => x as string)`;
    const elem = serializeField(t.element, "x", ctx);
    // A value-object element serialises to an object literal — parenthesise it
    // so it's a valid arrow RETURN (`(x) => ({...})`), not an arrow BLOCK body
    // (`(x) => {...}`, a syntax error).  Mirrors the wire builder's `({...})`.
    const body = t.element.kind === "valueobject" ? `(${elem})` : elem;
    return `${accessor}.map((x) => ${body})`;
  }
  return accessor;
}

export function deserializeField(
  t: TypeIR,
  accessor: string,
  ctx: EnrichedBoundedContextIR,
): string {
  if (t.kind === "optional") {
    // An OPTIONAL COLLECTION still hydrates to `[]`, never null (RS-8): the wire
    // contract for a collection is the empty array, so a client can iterate
    // without a guard.  Delegating to the array arm below (which already
    // coalesces `?? []`) instead of short-circuiting on null is what makes an
    // absent `Money[]?` column read back as `[]` — the null-guard here was
    // winning first, which is how the adapters that store the collection as a
    // nullable jsonb COLUMN (mikroorm; .NET's dapper does the same in its own
    // emitter) round-tripped SQL NULL onto the wire.  A nullable SCALAR keeps
    // its null — only collections are coalesced.
    if (t.inner.kind === "array") return deserializeField(t.inner, accessor, ctx);
    return `(${accessor} == null ? null : ${deserializeField(t.inner, accessor, ctx)})`;
  }
  if (t.kind === "primitive") {
    if (t.name === "money") return tsExact(sizeOf(t), "repo-read", accessor);
    if (t.name === "datetime") return `new Date(${accessor})`;
    if (t.name === "long") return numericEncode(TS_NUMERIC, "long", "repo-read", accessor);
    if (t.name === "decimal") return numericEncode(TS_NUMERIC, "decimal", "repo-read", accessor);
    return accessor;
  }
  if (t.kind === "id") return `${T.Ids}.${idTypeName(t)}Id(${accessor})`;
  if (t.kind === "enum") return `${accessor} as ${renderModuleType(t)}`;
  if (t.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, t.name);
    if (!vo) return accessor;
    const args = vo.fields
      .map((vf) => deserializeField(vf.type, `${accessor}.${vf.name}`, ctx))
      .join(", ");
    return storedValueObject(vo, domainTypeRef(vo.name), args);
  }
  if (t.kind === "array") {
    if (t.element.kind === "id") {
      return `(${accessor} ?? []).map((s: string) => ${T.Ids}.${idTypeName(t.element)}Id(s))`;
    }
    return `(${accessor} ?? []).map((x) => ${deserializeField(t.element, "x", ctx)})`;
  }
  return accessor;
}

/** The TypeScript type a stored field has inside a JSON document. */
export function docFieldType(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  return renderAt("documentField", DOCUMENT_FIELD, t, ctx);
}

const asNumber = (): string => "number";
/** Text in JSON: also money, a `long`, an instant, an id and an enum. */
const asText = (): string => "string";

type DocumentTable = PositionTable<"documentField", EnrichedBoundedContextIR, string>;

const DOCUMENT_VALUE: DocumentTable["value"] = {
  int: asNumber,
  long: asText,
  decimal: asNumber,
  bool: () => "boolean",
  json: () => "unknown",
  string: asText,
  guid: asText,
  money: asText,
  date: asText,
  datetime: asText,
  id: asText,
  enum: asText,
  // Stored as the object it is.
  File: (t) => renderModuleType(t),
  valueobject: (t, ctx) => {
    const vo = findValueObjectInScope(ctx, t.name);
    if (!vo) return "unknown";
    return `{ ${vo.fields.map((vf) => `${vf.name}: ${docFieldType(vf.type, ctx)}`).join("; ")} }`;
  },
};

const DOCUMENT_FIELD: DocumentTable = {
  value: DOCUMENT_VALUE,
  element: DOCUMENT_VALUE,
  optional: (inner, ctx) => `${docFieldType(inner, ctx)} | null`,
  list: (element, ctx) => `${renderElementAt("documentField", DOCUMENT_FIELD, element, ctx)}[]`,
};
