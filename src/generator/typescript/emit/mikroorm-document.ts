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
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { lines } from "../../../util/code-builder.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { tsImportSlot } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { aggregateModule, authModule, barrel, NODE_MODULES, obsModule } from "../layout.js";
import { ownHandle } from "../own-handle.js";
import { synthProjectionFinds } from "../projection-finds.js";
import { renderTsType } from "../render-expr.js";
import {
  docType,
  docTypeAlias,
  documentCapabilityBody,
  documentRunMethods,
  entityFromDocFn,
  entityToDocFn,
  findPredicate,
  inMemoryPagedLocals,
  inMemoryPagedTailLines,
  PAGED_TAIL_PARAMS,
  pagedReturnType,
} from "../repository-document-builder.js";
import { deletesByRowVersion } from "../repository-guarded-write.js";
import { repoPortImportSlot, repoPortRef } from "../repository-port-builder.js";
import { toWireMaskedMethod, toWireMethod } from "../repository-wire-builder.js";
import { inRowTenant } from "../row-tenant.js";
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
  documentUpdateStamps,
  stampDocumentUpdateData,
  stampImportLine,
  stampInsertCall,
} from "./audit-stamp.js";
import { mikroSaveTxLines } from "./mikroorm-config.js";
import { rowClassOf } from "./mikroorm-entities.js";
import { mikroBlobGetByIdLines } from "./mikroorm-filter.js";
import { mikroRowVersionDeleteMethod } from "./mikroorm-guarded-write.js";
import { maskUserImport, rowRef, usesRawFragment } from "./mikroorm-shared.js";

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
  const fromDocOf = (rowVar: string): string =>
    versioned
      ? `${N.stem(agg.name)}FromDoc(${rowVar}.data as ${docType(agg.name)}, ${rowVar}.${ROW_VERSION_FIELD})`
      : `${N.stem(agg.name)}FromDoc(${rowVar}.data as ${docType(agg.name)})`;
  // In-app capability predicate over a rehydrated aggregate (soft-delete /
  // tenancy).  On `shape: document` the filter CANNOT be pushed into the query
  // — the row is one opaque jsonb blob — so it is evaluated over the
  // rehydrated record, and a PRINCIPAL-referencing filter therefore needs
  // `currentUser` bound in each read's scope, exactly as the drizzle document
  // builder does (`principalBind`).  Pairwise F5: this bind was missing here,
  // so every read named a free `currentUser` (TS2304).
  const capRec = documentCapabilityBody(agg, ctx, "rec");
  const capX = documentCapabilityBody(agg, ctx, "x");
  const principalBind = aggregateUsesPrincipalContextFilter(agg)
    ? `    const currentUser = requireCurrentUser();`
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
    const baseParams = f.params.map((p) => `${N.binding(p.name)}: ${renderTsType(p.type)}`);
    const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(", ");
    const pred = findPredicate(agg, f, ctx);
    const isArray = f.returnType.kind === "array";
    const isOptional = f.returnType.kind === "optional";
    const ret = isArray ? `${agg.name}[]` : isOptional ? `${agg.name} | null` : agg.name;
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
      `    const em = this.em.fork({ keepTransactionContext: true });`,
      // orderBy id — the document carrier's whole-table read is heap-ordered
      // without it, and an `update` moves the row.  See the drizzle/java note.
      `    const rows = await em.find(${row}, {}, { orderBy: { id: "ASC" } });`,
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
        `  async ${f.name}(${pagedAll}): Promise<${pagedReturnType(agg.name)}> {`,
        ...loadLines,
        `    const ${L.matched} = ${pred ? `${allExpr}.filter(${pred})` : allExpr};`,
        ...inMemoryPagedTailLines(agg, L, f),
        `  }`,
      );
    }
    return lines(
      `  async ${f.name}(${params}): Promise<${ret}> {`,
      ...loadLines,
      `    const result = ${selector};`,
      `    requestLog().debug({ event: "find_executed", aggregate: "${agg.name}", find: "${f.name}", rows: ${rowsExpr} });`,
      `    return result;`,
      `  }`,
    );
  });

  // Criterion reads (`Repo.all(C(…))` / `Repo.find(C(…))`) call
  // `run<Retrieval>` whatever the saving shape — the same in-app runner the
  // drizzle document repository emits, over this adapter's id-ordered load.
  const runMethods = documentRunMethods(agg, ctx, ({ all, rows, em }) => [
    `    const ${em} = this.em.fork({ keepTransactionContext: true });`,
    `    const ${rows} = await ${em}.find(${row}, {}, { orderBy: { id: "ASC" } });`,
    `    const ${all} = ${rows}.map((r) => ${fromDocOf("r")});`,
  ]);

  const docAudited = aggregateIsAudited(agg);
  const deleteMethod = !emitsDelete
    ? ""
    : deletesByRowVersion(agg)
      ? lines(...mikroRowVersionDeleteMethod(agg, { idType: idVar, row, cleanup: [] }))
      : lines(
          `  async delete(id: ${idVar}): Promise<void> {`,
          `    await this.em.fork({ keepTransactionContext: true }).nativeDelete(${row}, { id: id as string });`,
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
  const docData = docAudited ? `data: ${stampInsertCall(agg, "data")}` : "data";
  const updateData = documentUpdateStamps(agg)
    ? `data: ${stampDocumentUpdateData(agg, "data")}`
    : "data";
  const saveLines = versioned
    ? [
        `    const expected = expectedVersion ?? aggregate.${ROW_VERSION_FIELD};`,
        `    const existing = await em.findOne(${row}, { id: aggregate.id as string });`,
        `    if (existing === null && !${T.isStored}(aggregate)) {`,
        `      await em.insert(${row}, { id: aggregate.id as string, ${docData}, ${ROW_VERSION_FIELD}: 1 });`,
        savedVersionOnInsert("      "),
        `    } else {`,
        `      const affected = await em.nativeUpdate(${row}, { id: aggregate.id as string, ${ROW_VERSION_FIELD}: expected }, { ${updateData}, ${ROW_VERSION_FIELD}: expected + 1 });`,
        `      if (affected === 0) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
        savedVersionOnUpdate("      "),
        `    }`,
      ]
    : [
        `    const existing = await em.findOne(${row}, { id: aggregate.id as string });`,
        `    if (existing === null && !${T.isStored}(aggregate)) {`,
        `      await em.insert(${row}, { id: aggregate.id as string, ${docData}, ${ROW_VERSION_FIELD}: 1 });`,
        `    } else {`,
        `      const affected = await em.nativeUpdate(${row}, { id: aggregate.id as string }, { ${updateData}, ${ROW_VERSION_FIELD}: (existing?.${ROW_VERSION_FIELD} ?? 0) + 1 });`,
        rowGone("      ", "affected === 0", agg.name),
        `    }`,
      ];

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
    `    requestLog().debug({ event: "aggregate_loaded", aggregate: "${agg.name}", id: id as string, found: !!row });`,
    `    if (row === null) return null;`,
    ...(capRec
      ? [
          ...(principalBind ? [principalBind] : []),
          `    const rec = ${fromDocOf("row")};`,
          `    if (!(${capRec})) return null;`,
          `    return rec;`,
        ]
      : [`    return ${fromDocOf("row")};`]),
    `  }`,
    "",
    ...mikroBlobGetByIdLines(agg, idVar),
    "",
    `  async findManyByIds(ids: ${idVar}[]): Promise<${agg.name}[]> {`,
    `    if (ids.length === 0) return [];`,
    ...(principalBind && capX ? [principalBind] : []),
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const rows = await em.find(${row}, { id: { $in: ids as string[] } });`,
    `    return rows.map((r) => ${fromDocOf("r")})${capX ? `.filter((x) => ${capX})` : ""};`,
    `  }`,
    "",
    // The unbounded list read: every row, capability-filtered like the by-id reads.
    `  async findAll(): Promise<${agg.name}[]> {`,
    ...(principalBind && capX ? [principalBind] : []),
    `    const em = this.em.fork({ keepTransactionContext: true });`,
    `    const rows = await em.find(${row}, {}, { orderBy: { id: "ASC" } });`,
    `    return rows.map((r) => ${fromDocOf("r")})${capX ? `.filter((x) => ${capX})` : ""};`,
    `  }`,
    "",
    versioned
      ? `  async save(aggregate: ${agg.name}, expectedVersion?: number): Promise<void> {`
      : `  async save(aggregate: ${agg.name}): Promise<void> {`,
    ...attach,
    versioned && savedVersionDecl("    "),
    ...mikroSaveTxLines([`    const data = ${N.stem(agg.name)}ToDoc(aggregate);`, ...saveLines]),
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
    // Document (de)serialisers — module-level so they recurse into contained
    // parts.  The root carries a `<Agg>Doc` type alias; parts carry their own.
    docTypeAlias(agg, true, agg.name, ctx),
    "",
    ...agg.parts.flatMap((p) => [docTypeAlias(p, false, agg.name, ctx), ""]),
    entityToDocFn(agg, ctx),
    "",
    ...agg.parts.flatMap((p) => [entityToDocFn(p, ctx), ""]),
    entityFromDocFn(agg, true, agg.name, ctx),
    "",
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
      `import { ${[agg.name, ...agg.parts.map((p) => p.name)].join(", ")} } from "${aggregateModule(agg.name)}";`,
      voImportLine,
      `import * as Ids from "${barrel("ids")}";`,
      tsImportSlot(NODE_MODULES.errors, { order: ["AggregateNotFoundError", "ConcurrencyError"] }),
      `import type { DomainEventDispatcher } from "${barrel("events")}";`,
      docAudited && stampImportLine(agg, { update: documentUpdateStamps(agg) }),
      `import { requestLog } from "${obsModule("als")}";`,
      "",
      body,
      "",
    ) + "\n"
  );
}
