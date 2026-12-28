// -------------------------------------------------------------------------
// Document-shape (`shape: document`) repository.  Split out of
// mikroorm.ts by packet 2.6 (wave-2) — mechanical move, no logic change.
// -------------------------------------------------------------------------

import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  RepositoryIR,
} from "../../../ir/types/loom-ir.js";
import {
  aggregateUsesPrincipalContextFilter,
  findUsesCurrentUser,
} from "../../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import { directParentName } from "../../../ir/util/containment-parent.js";
import { lines } from "../../../util/code-builder.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { removeMethod, saveOpening, storedRowType } from "../marked-rows.js";
import { synthProjectionFinds } from "../projection-finds.js";
import { renderModuleType } from "../render-module-expr.js";
import {
  docTypeAlias,
  documentCapabilityBody,
  documentFromRow,
  documentInsert,
  documentRunMethods,
  documentTenant,
  documentUpdate,
  entityFromDocFn,
  entityToDocFn,
  findPredicate,
  inMemoryPagedLocals,
  inMemoryPagedTailLines,
  mikroTenant,
  mikroWhere,
  PAGED_TAIL_PARAMS,
  pagedReturnType,
  storedDocumentFn,
} from "../repository-document-builder.js";
import { deletesByRowVersion } from "../repository-guarded-write.js";
import { repositoryHeader } from "../repository-header.js";
import { implementedPorts } from "../repository-port-builder.js";
import { toWireMaskedMethod, toWireMethod } from "../repository-wire-builder.js";
import { deletedTenantParam, mikroRootTenant } from "../row-tenant.js";
import {
  applySavedVersion,
  rowGone,
  savedVersionDecl,
  savedVersionOnInsert,
  savedVersionOnUpdate,
} from "../saved-version.js";
import { T, TT } from "../ts-symbols.js";
import {
  aggregateIsAudited,
  stampDocumentUpdateData,
  stampInsertCall,
  stampsOnUpdate,
} from "./audit-stamp.js";
import { rowClassOf } from "./mikroorm-entities.js";
import { mikroBlobGetByIdLines } from "./mikroorm-filter.js";
import { mikroRowVersionDeleteMethod } from "./mikroorm-guarded-write.js";
import { rowRef } from "./mikroorm-shared.js";
import {
  mikroWorkMembers,
  PENDING_EVENTS,
  queryLines,
  saveTransactionLines,
  WORK_USER,
  workStamp,
} from "./mikroorm-work.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// Document-shape (`shape: document`) MikroORM repository.  The whole aggregate
// tree collapses to ONE opaque jsonb blob (`(id, data, version)`) — the Marten-
// style end of the saving-shape spectrum.  Row ↔ domain mapping runs entirely
// through the shared `<agg>ToDoc` / `<agg>FromDoc` (de)serialisers the drizzle
// document repository uses (contained parts nest, `Id[]` references ride as id
// strings), so the wire contract is byte-identical to the drizzle document
// path.  Capability `filter`s and find predicates can't be column FilterQueries
// (every field lives in the blob), so they evaluate IN-APP over the rehydrated
// aggregates — mirroring `buildDocumentRepositoryFile`.
// ---------------------------------------------------------------------------

export function renderMikroDocumentRepository(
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
  const versioned = rowVersionGuarded(agg);
  const emitsDelete = !!canonicalDestroy(agg);
  // Root rehydrate — a versioned root takes the authoritative `version` COLUMN
  // (the blob copy lags a write), matching the drizzle document path.
  const fromDocOf = (rowVar: string): string => documentFromRow(agg, rowVar);
  // In-app capability predicate over a rehydrated aggregate (soft-delete /
  // tenancy).  On `shape: document` the filter CANNOT be pushed into the query
  // — the row is one opaque jsonb blob — so it is evaluated over the
  // rehydrated record, and a PRINCIPAL-referencing filter therefore needs
  // `currentUser` bound in each read's scope, exactly as the drizzle document
  // builder does (`principalBind`).  Pairwise F5: this bind was missing here,
  // so every read named a free `currentUser` (TS2304).
  const capRec = documentCapabilityBody(agg, ctx, "rec");
  const capX = documentCapabilityBody(agg, ctx, "x");
  const inTenant = mikroTenant(documentTenant(agg, ctx));
  const principalBind = aggregateUsesPrincipalContextFilter(agg)
    ? `    const currentUser = ${WORK_USER};`
    : null;

  // Finds evaluate in-memory over the rehydrated read model (the read already
  // deserialises every row), narrowed first by the capability filter then by
  // the find's own predicate — same selector shape as the drizzle document
  // builder's `documentFindMethod`.
  const findMethods = [...(repo?.finds ?? []), ...synthProjectionFinds(agg.name, ctx)].map((f) => {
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
    const pred = findPredicate(agg, f, ctx);
    const isArray = f.returnType.kind === "array";
    const isOptional = f.returnType.kind === "optional";
    const stored = storedRowType(agg, ctx);
    const ret = isArray ? `${stored}[]` : isOptional ? `${stored} | null` : stored;
    // Per-find capability predicate: the aggregate-wide `capX` above cannot see
    // THIS find's `ignoring <Cap>` / `ignoring *`, so reusing it here silently
    // re-applied a bypassed capability filter — the MikroORM twin of the
    // drizzle document defect (M-T6.51).  The relational mikro path already
    // threads the bypass (`mikroContextFilters(agg, { bypassAll, bypassCaps })`);
    // the document path now does too.
    const findCap = documentCapabilityBody(agg, ctx, "x", {
      bypassAll: f.bypassAll,
      bypassCaps: f.bypassCaps,
    });
    const findTenant = mikroTenant(
      documentTenant(agg, ctx, { bypassAll: f.bypassAll, bypassCaps: f.bypassCaps }),
    );
    const allExpr = findCap ? `all.filter((x) => ${findCap})` : "all";
    const selector = isArray
      ? pred
        ? `${allExpr}.filter(${pred})`
        : allExpr
      : isOptional
        ? `${allExpr}.find(${pred ?? "() => true"}) ?? null`
        : `${allExpr}.find(${pred ?? "() => true"})!`;
    const rowsExpr = isArray ? "result.length" : "result == null ? 0 : 1";
    // A find that already takes a `currentUser: User` param reuses it; any
    // other find under a principal filter binds the ambient accessor
    // (fail-closed), matching `documentFindMethod` on the drizzle side.
    const needsPrincipalBind = principalBind !== null && !findUsesCurrentUser(f);
    const loadLines = [
      ...(needsPrincipalBind ? [principalBind] : []),
      // orderBy id — the document carrier's whole-table read is heap-ordered
      // without it, and an `update` moves the row.  See the drizzle/java note.
      `    const rows = await this.#query((em) => em.find(${row}, ${mikroWhere(findTenant)}, { orderBy: { id: "ASC" } }));`,
      `    const all = rows.map((r) => ${fromDocOf("r")});`,
    ];
    // `find … paged` — no queryable columns on a document blob, so the page is
    // taken in-memory over the rehydrated list, exactly as the drizzle document
    // repository does.  Without this the route's paged contract met an unpaged
    // single-get method (F2-CB-C1).
    if (pagedReturn(f.returnType)) {
      const pagedParams = [...baseParams, ...PAGED_TAIL_PARAMS];
      const pagedAll = (usesUser ? [...pagedParams, `currentUser: ${TT.User}`] : pagedParams).join(
        ", ",
      );
      const L = inMemoryPagedLocals(f.params);
      return lines(
        `  async ${f.name}(${pagedAll}): Promise<${pagedReturnType(storedRowType(agg, ctx))}> {`,
        ...loadLines,
        `    const ${L.matched} = ${pred ? `${allExpr}.filter(${pred})` : allExpr};`,
        ...inMemoryPagedTailLines(agg, storedRowType(agg, ctx), L, f),
        `  }`,
      );
    }
    return lines(
      `  async ${f.name}(${params}): Promise<${ret}> {`,
      ...loadLines,
      `    const result = ${selector};`,
      `    ${T.requestLog}().debug({ event: "find_executed", aggregate: "${agg.name}", find: "${f.name}", rows: ${rowsExpr} });`,
      `    return result;`,
      `  }`,
    );
  });

  // Criterion reads (`Repo.all(C(…))` / `Repo.find(C(…))`) call
  // `run<Retrieval>` whatever the saving shape — the same in-app runner the
  // drizzle document repository emits, over this adapter's id-ordered load.
  const runMethods = documentRunMethods(
    agg,
    ctx,
    ({ all, rows }, bypass) => [
      `    const ${rows} = await this.#query((em) => em.find(${row}, ${mikroWhere(mikroTenant(documentTenant(agg, ctx, bypass)))}, { orderBy: { id: "ASC" } }));`,
      `    const ${all} = ${rows}.map((r) => ${fromDocOf("r")});`,
    ],
    WORK_USER,
  );

  const docAudited = aggregateIsAudited(agg);
  const deleteMethod = !emitsDelete
    ? ""
    : deletesByRowVersion(agg)
      ? lines(...mikroRowVersionDeleteMethod(agg, { idType: idVar, row, cleanup: [] }))
      : lines(
          `  async #delete(id: ${idVar}${deletedTenantParam(agg)}): Promise<void> {`,
          ...queryLines([
            `    await em.nativeDelete(${row}, { id: id as string${mikroRootTenant(agg, "delete")} });`,
          ]),
          `  }`,
        );

  // The `onCreate` stamps land on the doc payload at INSERT, exactly as on the
  // drizzle document path (repository-document-builder.ts) and the relational
  // MikroORM path above (`em.upsert(row, stampInsert(...))`).  A document
  // aggregate is one jsonb column, so the stamped fields live INSIDE `data` —
  // same helper, same lifecycle.
  //
  // The UPDATE lays only the `onUpdate` stamps over the blob
  // (`stampDocumentUpdateData`): `stampUpdate` drops the create-only fields from
  // its result, so the spread leaves `tenantId` and the other create stamps on
  // the values the rehydrated aggregate carries.
  //
  // This adapter was the SIXTH emission site of one bug: a `tenantOwned`
  // document row written with an empty tenant is invisible to every principal
  // including its creator.  It surfaced only when `policy-document` gained a
  // `test e2e` — the caller runs on every behavioural leg, and the mikroorm leg
  // failed while drizzle passed.
  // Property SHORTHAND when unaudited (`data`, not `data: data`) so an
  // aggregate with no lifecycle stamps emits byte-identically to before.
  const docData = documentInsert(
    agg,
    docAudited ? stampInsertCall(agg, "data", workStamp()) : "data",
  );
  const updateData = documentUpdate(
    agg,
    stampsOnUpdate(agg) ? stampDocumentUpdateData(agg, "data", workStamp()) : "data",
  );
  const saveLines = versioned
    ? [
        `    const expected = expectedVersion ?? aggregate.${ROW_VERSION_FIELD};`,
        `    if (isNew) {`,
        `      await em.insert(${row}, { id: aggregate.id as string, ${docData}, ${ROW_VERSION_FIELD}: 1 });`,
        savedVersionOnInsert("      "),
        `    } else {`,
        `      const affected = await em.nativeUpdate(${row}, { id: aggregate.id as string${mikroRootTenant(agg, "save")}, ${ROW_VERSION_FIELD}: expected }, { ${updateData}, ${ROW_VERSION_FIELD}: expected + 1 });`,
        `      if (affected === 0) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
        savedVersionOnUpdate("      "),
        `    }`,
      ]
    : [
        `    if (isNew) {`,
        `      await em.insert(${row}, { id: aggregate.id as string, ${docData}, ${ROW_VERSION_FIELD}: 1 });`,
        `    } else {`,
        `      const existing = await em.findOne(${row}, { id: aggregate.id as string });`,
        `      const affected = await em.nativeUpdate(${row}, { id: aggregate.id as string${mikroRootTenant(agg, "save")} }, { ${updateData}, ${ROW_VERSION_FIELD}: (existing?.${ROW_VERSION_FIELD} ?? 0) + 1 });`,
        rowGone("      ", "affected === 0", agg.name),
        `    }`,
      ];

  const body = lines(
    `export class ${agg.name}Repository implements ${implementedPorts(agg.name)} {`,
    ...mikroWorkMembers(database),
    "",
    `  async findById(id: ${idVar}): Promise<${storedRowType(agg, ctx)} | null> {`,
    ...queryLines([
      ...(principalBind && capRec ? [principalBind] : []),
      `    const row = await em.findOne(${row}, { ${["id: id as string", ...inTenant].join(", ")} });`,
      `    ${T.requestLog}().debug({ event: "aggregate_loaded", aggregate: "${agg.name}", id: id as string, found: !!row });`,
      `    if (row === null) return null;`,
      ...(capRec
        ? [
            `    const rec = ${fromDocOf("row")};`,
            `    if (!(${capRec})) return null;`,
            `    return rec;`,
          ]
        : [`    return ${fromDocOf("row")};`]),
    ]),
    `  }`,
    "",
    ...mikroBlobGetByIdLines(agg, ctx, idVar),
    "",
    `  async findManyByIds(ids: ${idVar}[]): Promise<${storedRowType(agg, ctx)}[]> {`,
    `    if (ids.length === 0) return [];`,
    ...(principalBind && capX ? [principalBind] : []),
    ...queryLines([
      `    const rows = await em.find(${row}, { ${["id: { $in: ids as string[] }", ...inTenant].join(", ")} });`,
      `    return rows.map((r) => ${fromDocOf("r")})${capX ? `.filter((x) => ${capX})` : ""};`,
    ]),
    `  }`,
    "",
    // The unbounded list read: every row, capability-filtered like the by-id reads.
    `  async findAll(): Promise<${storedRowType(agg, ctx)}[]> {`,
    ...(principalBind && capX ? [principalBind] : []),
    ...queryLines([
      `    const rows = await em.find(${row}, ${mikroWhere(inTenant)}, { orderBy: { id: "ASC" } });`,
      `    return rows.map((r) => ${fromDocOf("r")})${capX ? `.filter((x) => ${capX})` : ""};`,
    ]),
    `  }`,
    "",
    saveOpening(agg, ctx, versioned ? ", expectedVersion?: number" : ""),
    ...attach,
    versioned && savedVersionDecl("    "),
    PENDING_EVENTS,
    ...saveTransactionLines(agg, [
      `    const data = ${N.stem(agg.name)}ToDoc(aggregate);`,
      ...saveLines,
    ]),
    versioned && applySavedVersion("    "),
    `    ${T.requestLog}().debug({ event: "repository_save", aggregate: "${agg.name}", id: aggregate.id as string });`,
    `  }`,
    deleteMethod ? "" : null,
    deleteMethod || null,
    "",
    removeMethod(agg, ctx),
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
    ...(aggregateWireMasked(agg) ? ["", toWireMaskedMethod(agg, ctx)] : []),
    `}`,
    "",
    // Document (de)serialisers — module-level so they recurse into contained
    // parts.  The root carries a `<Agg>Doc` type alias; parts carry their own.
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

  return lines(...repositoryHeader(agg), "", body, "") + "\n";
}
