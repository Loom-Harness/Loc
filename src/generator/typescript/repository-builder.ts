import { hasSavePreconditions, observerAppendTargets, observesAt } from "../../ir/plan/index.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import type { MembershipRolePlan } from "../../ir/plan/membership-role.js";
import { hasReadObservers } from "../../ir/plan/read-observers.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FindIR,
  RepositoryIR,
} from "../../ir/types/loom-ir.js";
import { aggregateUsesMoneyDeep, findUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { tableOwnerName } from "../../ir/util/inheritance.js";
import { valueObjectPool } from "../../ir/util/reachable-types.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { lines } from "../../util/code-builder.js";
import { PERSISTED_NAME } from "../../util/save-precondition.js";
import { spellMarkers } from "../_imports/symbol.js";
import { tsImportSlot } from "../_imports/ts.js";
import { DOMAIN_NAMES, tsTableConst } from "../_symbols/plan.js";
import { drizzleImportLine, stripStringLiterals } from "./drizzle-imports.js";
import { aggregateIsAudited, stampImportLine } from "./emit/audit-stamp.js";
import { observerCall, writeAppendedMethodLines } from "./emit/observe.js";
import { aggregateModule, authModule, barrel, NODE_MODULES, obsModule } from "./layout.js";
import { ownHandle } from "./own-handle.js";
import { synthProjectionFinds } from "./projection-finds.js";
import { appendAllMethodLines } from "./read-record.js";
import { admittedTargets, type ForeignProbe, refAdmissionHelper } from "./ref-admission.js";
import {
  contextFilterPredicate,
  findByIdMethod,
  findManyByIdsMethod,
  findQueryMethod,
  kindPredicate,
  reifiableCriterion,
  renderCriterionFn,
  repoTableName,
  runMethod,
  withKind,
} from "./repository-find-builder.js";
import { scopeImportLine, writeScopeGuardLines } from "./repository-find-predicate.js";
import {
  type DeleteObserve,
  deletesByRowVersion,
  rowVersionDeleteMethod,
  savePreconditionDeleteMethod,
  wrapInTransaction,
} from "./repository-guarded-write.js";
import { collectEnums, collectValueObjects } from "./repository-imports-builder.js";
import { repoPortImportSlot, repoPortRef } from "./repository-port-builder.js";
import { insertedRow, saveMethod } from "./repository-save-builder.js";
import { toWireMaskedMethod, toWireMethod } from "./repository-wire-builder.js";
import { inRowTenant } from "./row-tenant.js";
import { DB, T, TT, TX } from "./ts-symbols.js";
import { tsNotFoundThrow } from "./wire-policy-ts.js";

const _N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// Generates the TypeScript repository file for an aggregate.
//
// The repository shape is fixed:
//   - `findById(id)` loads root + all contained part rows in a transaction
//     and reconstructs the aggregate tree
//   - `getById(id)` is `findById` with a not-found error
//   - `save(aggregate)` upserts root, then diff-syncs each contained
//     collection (insert new + update existing + delete removed) inside a
//     transaction, then dispatches drained domain events
//   - one method per repository-defined `find` query, body filled by
//     convention-based parameter-name → property-name matching
//
// All projection logic (Domain ↔ Drizzle row) is generated procedurally
// so type-safety in the output survives strict `tsc`.
// ---------------------------------------------------------------------------

export function buildRepositoryFile(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  emitTrace = false,
  /** The references into other contexts the save checks. */
  foreign: readonly ForeignProbe[] = [],
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  /** An operation of `agg` raises events in another tenant
   *  (`aggregateCrossOrgEmits`): the save checks them and keeps their tenant. */
  crossOrg = false,
  /** What the save checks before anything else (`attachCheckLines`). */
  attach: readonly string[] = [],
  /** The tenant column whose view decides the rows' actors, for the audit store
   *  (`auditEntryActorTenant`). */
  actorTenant?: string,
  /** `agg` is the system's membership table. */
  membership?: MembershipRolePlan,
): string {
  // The `drizzle-orm` import is derived from the RENDERED BODY at the bottom of
  // this function (`drizzleImportLine`), not from a candidate walk up here.
  //
  // It used to be both: a hand-kept candidate set accumulated from the IR
  // shapes this file expects to render, intersected with a scan of what it
  // actually rendered.  The intersection was sound; the candidate half was a
  // SECOND enumeration of "what this file renders", and it drifted.  Query-time
  // projections synthesise repository reads (`synthProjectionFinds` below) that
  // render through the very same `findQueryMethod` as a declared find — but
  // only `repo.finds` was ever walked, so `projection … where t.status != Closed`
  // emitted `.where(ne(…))` into a file importing `and, asc, count, desc, eq,
  // inArray` and nothing else: `TS2304: Cannot find name 'ne'`, from a
  // `generate system` that reported `0 error(s)` (eval F-009).  Deriving from
  // the emitted text is the only description of "what this file renders" that
  // cannot fall behind the render sites.
  //
  // This set survives ONLY because `contextFilterPredicate`,
  // `getByIdMethod` and the write-scope guard take it as a write-only
  // out-parameter.  Nothing reads it back; adding to it no longer changes the
  // header one way or the other.
  const drizzleOps = new Set<string>();
  // Context retrievals (retrieval.md) targeting this aggregate emit a
  // `run<Name>` method.  Their `where` lowers to Drizzle (same oracle as
  // finds, so collect its ops), and a non-empty `sort` pulls in `asc` /
  // `desc` from drizzle-orm.
  const aggRetrievals = (ctx.retrievals ?? []).filter(
    (r) => r.targetType.kind === "entity" && r.targetType.name === agg.name,
  );
  // Reified criteria (one module-level predicate fn per named criterion a
  // retrieval or find `where` reifies to — the functional analog of .NET's
  // `Criterion<T>`).  Deduped by name across both consumers (a criterion used
  // by a find *and* a retrieval emits one fn); the fn body lowers the
  // criterion's own predicate against the candidate table, so its Drizzle ops
  // join the import narrowing walk.  runMethod / findQueryMethod call these
  // instead of inlining (parity-clean).
  const retrievalTable = repoTableName(agg, ctx);
  const criterionFnByName = new Map<string, string>();
  const reifyingRefs = [
    ...aggRetrievals.map((r) => r.criterionRef),
    ...(repo?.finds ?? []).map((f) => f.criterionRef),
  ];
  for (const ref of reifyingRefs) {
    const c = reifiableCriterion(ref, ctx, retrievalTable);
    if (c && !criterionFnByName.has(c.name)) {
      criterionFnByName.set(c.name, renderCriterionFn(c, retrievalTable, ctx));
    }
  }
  const criterionFns = [...criterionFnByName.values()];
  // The single AND-able capability-filter predicate for this aggregate's
  // table (null when it has no non-principal capability filter).  Threaded
  // into each root-table read site below; child/containment reads
  // (parentId-keyed) are unaffected — the filter constrains root rows.
  const filterPred = contextFilterPredicate(agg, ctx);
  // If any find or matching capability filter references currentUser, the
  // per-method signature gains a `currentUser: User` parameter that
  // the closure-captured Drizzle predicate reads.  Pull the User
  // type in as a type-only import so the file compiles even when
  // the verifier hook isn't wired yet.
  // A find that threads `currentUser`, OR a `mask unless` field (whose
  // `toWireMasked` takes a `currentUser: User` param), needs the `User` import.
  const repoUsesUser = (repo?.finds ?? []).some(findUsesCurrentUser) || aggregateWireMasked(agg);
  // A principal-referencing capability `filter` (`filter this.tenantId ==
  // currentUser.tenantId`) reads the ambient principal via `requireCurrentUser()`
  // inside every root read's predicate — so the repo imports that accessor
  // (DEBT-01).  Unlike a per-find `currentUser` use, no method signature changes.
  const partNames = agg.parts.map((p) => p.name);
  const domainImports = [agg.name, ...partNames].join(", ");
  // A find's parameter types are spelled in its method signature, so an enum
  // or value object only a parameter names (an authored find's, or a
  // parameterised projection's synthesised one) is imported too.
  const projectionFinds: FindIR[] = synthProjectionFinds(agg.name, ctx);
  const findParamTypes = [...(repo?.finds ?? []), ...projectionFinds].flatMap((f) =>
    f.params.map((q) => q.type),
  );
  const valueObjectsUsed = collectValueObjects(agg, ctx, findParamTypes);
  const enumsUsed = collectEnums(agg, ctx, findParamTypes);
  const voOrEnumImports = [...valueObjectsUsed, ...enumsUsed];
  // Query-time projections (read-path-architecture.md rev.13) sourced from this
  // aggregate synthesise a parameterless-find repository read —
  // `repo.<projName>()` returns the filtered aggregate
  // rows the projection route then follows (`join`) + projects (`select`).
  // Shared with the MikroORM + document builders (`projection-finds.ts`), which
  // must emit the same method names for the same routes.
  // Individual methods, hoisted so the same strings feed BOTH the class body
  // AND the derived repository PORT (audit S7 — the concrete `implements` a
  // domain-side `<Agg>RepositoryPort`; the members are extracted from these
  // exact headers, so `implements` always type-checks).  `toWire` is
  // presentation, not part of the repository contract, so it is excluded from
  // the port.
  const findByIdM = findByIdMethod(agg, ctx, emitTrace, filterPred, actorTenant);
  const getByIdM = getByIdMethod(agg, ctx, drizzleOps);
  // Bulk loader used by views that follow `X id` references in bind
  // expressions.  Same hydration path as the array-return finds; filter is a
  // single `inArray`.
  const findManyByIdsM = findManyByIdsMethod(agg, ctx, filterPred, actorTenant);
  const saveM = saveMethod(agg, ctx, emitTrace, foreign, crossOrg, attach, membership);
  // Hard delete — emitted only when the aggregate has a canonical `destroy`
  // (declared or via `crud`), so plain aggregates' repos are unchanged.
  const deleteM = canonicalDestroy(agg) ? deleteMethod(agg, ctx) : null;
  // Find queries — capability filter AND-ed into each read.
  const findMs = (repo?.finds ?? []).map((find) =>
    findQueryMethod(agg, find, ctx, filterPred, actorTenant),
  );
  const viewFindMs = [...projectionFinds].map((find) =>
    findQueryMethod(agg, find, ctx, filterPred, actorTenant),
  );
  // `run<Name>` per context retrieval targeting this aggregate.
  const runMs = aggRetrievals.map((r) =>
    runMethod(agg, r, ctx, filterPred, undefined, actorTenant),
  );
  const toWireM = toWireMethod(agg, ctx);
  // Response-boundary read masking (`mask unless`): a sibling serializer that
  // redacts masked fields per the caller.  Only for aggregates that declare a
  // mask — a mask-free aggregate emits no `toWireMasked` and stays byte-identical.
  const toWireMaskedM = aggregateWireMasked(agg) ? toWireMaskedMethod(agg, ctx) : "";

  // Render the class body first so the file's imports + `type Tx` can be
  // narrowed to what's actually referenced — keeps the generated header
  // free of dead names (Biome generated-code gate).
  const bodyStr = lines(
    `export class ${agg.name}Repository implements ${repoPortRef(agg.name)} {`,
    // Explicit field declarations + constructor assignments, not
    // parameter properties — the latter is non-erasable sugar Node's
    // type stripping rejects; see docs/debugging.md
    // (the generated TypeScript must stay erasable) and emit/value-objects.ts's renderValueObject.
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
    findByIdM,
    "",
    getByIdM,
    "",
    findManyByIdsM,
    "",
    saveM,
    "",
    ...writeAppendedMethodLines(agg),
    ...(agg.name === AUDIT_ENTRY_AGGREGATE && hasReadObservers(ctx)
      ? appendAllMethodLines(insertedRow(agg, "entry", ctx), `schema.${repoTableName(agg, ctx)}`)
      : []),
    ...(deleteM ? [deleteM, ""] : []),
    ...findMs.flatMap((m) => [m, ""]),
    ...viewFindMs.flatMap((m) => [m, ""]),
    ...runMs.flatMap((m) => [m, ""]),
    // toWire — domain instance → wire DTO (plain object).  Used by the
    // Hono routes layer to serialize responses; the shape mirrors the
    // .NET <Agg>Response record so the cross-check sees identical specs.
    toWireM,
    "",
    ...(toWireMaskedM ? [toWireMaskedM, ""] : []),
    `}`,
  );

  // Everything this module emits, as one string.  The criterion fns sit
  // outside the class but render the same Drizzle operators, so they are part
  // of "what this file spells".
  const admissionHelper = refAdmissionHelper(agg, ctx, foreign);
  const renderedBody = `${criterionFns.join("\n")}\n${admissionHelper.join("\n")}\n${bodyStr}`;
  // Strip string contents so symbols mentioned only inside error messages or
  // labels don't register as references for the import narrowing below.
  const bodyScan = stripStringLiterals(renderedBody);
  const usesTx = renderedBody.includes(TX);
  // VO / enum imports: per-symbol. A name needs a runtime value when
  // the body uses `new <Vo>(` (value-object construction) or `<Name>.<member>`
  // (enum value access). Otherwise it's type-only.
  const isValueUsed = (n: string): boolean =>
    new RegExp(`new\\s+${n}\\(|\\b${n}\\.\\w`).test(bodyScan);
  const voOrEnumReferenced = voOrEnumImports.filter((n) => new RegExp(`\\b${n}\\b`).test(bodyScan));
  const anyVoOrEnumValueUsed = voOrEnumReferenced.some(isValueUsed);
  let voOrEnumImportLine: string | false = false;
  if (voOrEnumReferenced.length > 0) {
    if (!anyVoOrEnumValueUsed) {
      voOrEnumImportLine = `import type { ${voOrEnumReferenced.join(", ")} } from "${barrel("value-objects")}";`;
    } else {
      const symbols = voOrEnumReferenced.map((n) => (isValueUsed(n) ? n : `type ${n}`));
      voOrEnumImportLine = `import { ${symbols.join(", ")} } from "${barrel("value-objects")}";`;
    }
  }

  const repoUsesMoney = aggregateUsesMoneyDeep(agg, valueObjectPool(ctx));

  const file = lines(
    "// Auto-generated.  Do not edit by hand.",
    repoUsesMoney && `import Decimal from "decimal.js";`,
    // Domain-side repository PORT this concrete implements (audit S7).
    repoPortImportSlot(),
    `import type { NodePgDatabase } from "drizzle-orm/node-postgres";`,
    // A paged find's server-side ORDER BY types its sort-column whitelist as
    // `Record<string, AnyPgColumn>` (M-T2.6).
    /\bAnyPgColumn\b/.test(spellMarkers(bodyScan)) &&
      `import type { AnyPgColumn } from "drizzle-orm/pg-core";`,
    drizzleImportLine(renderedBody),
    `import * as schema from "${barrel("schema")}";`,
    // Its own scope helper, plus each target's a reference-admission probe reads.
    scopeImportLine([agg, ...admittedTargets(agg, ctx, foreign)], bodyScan),
    repoUsesUser && tsImportSlot(authModule("user-types")),
    // …or a reified criterion fn (a tenancy `criterion` used by a
    // find/retrieval) binds the principal through the same accessor — detected
    // from the scanned body, which includes the criterion fns (line above).
    /\brequireCurrentUser\(/.test(bodyScan) &&
      `import { requireCurrentUser } from "${authModule("middleware")}";`,
    // Persist-time audit stamping helper — pulled in only when this aggregate's
    // `save()` stamps (audited).  Stamps the audit columns from the ambient
    // request principal at the upsert (db/audit-stamp.ts).
    aggregateIsAudited(agg) && stampImportLine(agg, { update: true }),
    `import { ${domainImports} } from "${aggregateModule(agg.name)}";`,
    voOrEnumImportLine,
    `import * as Ids from "${barrel("ids")}";`,
    // `ConcurrencyError` only when this aggregate is `versioned` — a
    // non-versioned repository's imports stay byte-identical.
    tsImportSlot(NODE_MODULES.errors, { order: ["AggregateNotFoundError", "ConcurrencyError"] }),
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    `import { requestLog } from "${obsModule("als")}";`,
    "",
    `type ${DB} = ${TT.NodePgDatabase}<typeof schema>;`,
    usesTx && `type ${TX} = Parameters<Parameters<${DB}["transaction"]>[0]>[0];`,
    "",
    // Reified-criterion predicate functions (module-level, ahead of the class
    // that calls them).  Empty when no retrieval reifies a named criterion.
    criterionFns.length > 0 && criterionFns.join("\n"),
    criterionFns.length > 0 && "",
    // The refusal a reference-admission probe miss throws (ref-admission.ts).
    ...admissionHelper,
    bodyStr,
    "",
  );
  return file;
}

/** `async getById(id)` — the command-load path (distinct from `findById`, the
 *  read path): every mutation route loads through this.  When the aggregate
 *  carries a `writeScopeFilter` (authorization — the write scope is
 *  strictly narrower than the read scope), a write-scope existence pre-guard
 *  runs first: a row a caller may READ but not WRITE (out of write scope) is
 *  indistinguishable from a missing one (404), and the `findById` read filter
 *  still hydrates the row afterwards.  Byte-identical (plain
 *  `findById` + not-found throw) when there is no write narrowing. */
function getByIdMethod(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  drizzleOps: Set<string>,
): string {
  const tableName = repoTableName(agg, ctx);
  return lines(
    `  async getById(id: ${TT.Ids}.${agg.name}Id): Promise<${agg.name}> {`,
    ...writeScopeGuardLines(agg, tableName, ctx, drizzleOps),
    `    const found = await this.findById(id);`,
    `    if (!found) ${tsNotFoundThrow(agg.name, "id")}`,
    `    return found;`,
    `  }`,
  );
}

/** `async delete(id)` — hard-delete the aggregate root row.  A single
 * `DELETE … WHERE id = …`; containment children and join-table rows are
 * removed by their `ON DELETE CASCADE` foreign keys, so no per-child
 * cleanup is needed here (unlike `save`, which diffs collections).  Only
 * emitted when `canonicalDestroy(agg)` is set. */
function deleteMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  // A TPH concrete subtype lives in its abstract base's shared table, so the
  // delete targets the owner's table (`tableOwnerName`) — not the subtype's
  // own pluralised name, which has no `schema` export (matches save/find).
  const tableName = tsTableConst(tableOwnerName(agg, ctx.aggregates));
  // …and it must carry the same `kind` predicate every READ on that shared
  // table carries.  Without it a concrete's delete is `WHERE id = …` over the
  // WHOLE hierarchy's table, so `carRepo.delete(id)` happily deletes a Truck
  // row — and such ids DO reach it: the polymorphic reader hands each concrete
  // repo a base id cast to that concrete's branded id, laundering the brand.
  // Non-TPH aggregates get `null` here, so their emission is byte-identical.
  const filter = withKind(`eq(schema.${tableName}.id, id)`, kindPredicate(agg, ctx));
  const observe = deleteObserve(agg);
  if (hasSavePreconditions(agg)) {
    return lines(
      ...savePreconditionDeleteMethod(agg, {
        idType: `${TT.Ids}.${agg.name}Id`,
        tableName,
        kindPred: kindPredicate(agg, ctx),
        ...(observe ? { observe } : {}),
      }),
    );
  }
  if (deletesByRowVersion(agg)) {
    return lines(
      ...rowVersionDeleteMethod(agg, {
        idType: `${TT.Ids}.${agg.name}Id`,
        tableName,
        kindPred: kindPredicate(agg, ctx),
        ...(observe ? { observe } : {}),
      }),
    );
  }
  return lines(
    `  async delete(id: ${TT.Ids}.${agg.name}Id): Promise<void> {`,
    ...(observe?.before ?? []),
    ...wrapInTransaction(observe, [
      `    await ${observe ? "tx" : "this.db"}.delete(schema.${tableName}).where(${filter});`,
    ]),
    `  }`,
  );
}

/** The `observe onDelete` step (src/ir/plan/observers.ts): the stored row is
 *  loaded before the transaction, its observers run after the DELETE, what
 *  they emit is recorded on the transaction and dispatched after commit. */
function deleteObserve(agg: EnrichedAggregateIR): DeleteObserve | undefined {
  if (!observesAt(agg, "delete")) return undefined;
  const principal = `${T.requestContext}()?.currentUser as ${TT.User}`;
  return {
    before: [
      `    const persisted = await this.findById(id);`,
      `    let dispatchAfterCommit: ReturnType<${agg.name}["pullEvents"]> = [];`,
    ],
    inTx: [
      `      if (persisted !== null) {`,
      ...(observerAppendTargets(agg, "delete").length > 0
        ? [
            `        const appended = ${observerCall(agg, "delete", PERSISTED_NAME, PERSISTED_NAME, principal).slice(0, -1)};`,
            `        const pendingEvents = persisted.pullEvents();`,
            `        await this._writeAppended(appended, pendingEvents, tx);`,
          ]
        : [
            `        ${observerCall(agg, "delete", PERSISTED_NAME, PERSISTED_NAME, principal)}`,
            `        const pendingEvents = persisted.pullEvents();`,
          ]),
      `        dispatchAfterCommit = (await ${inRowTenant(agg, "this.events.recordDurable?.(pendingEvents, tx)", PERSISTED_NAME)}) ?? pendingEvents;`,
      `      }`,
    ],
    after: [
      `    for (const event of dispatchAfterCommit) {`,
      `      await ${inRowTenant(agg, "this.events.dispatch(event)", `${PERSISTED_NAME}?`)};`,
      `    }`,
    ],
  };
}

// ---------------------------------------------------------------------------
// toWire — domain → wire DTO serializer (matches the routes-builder's
// `<Agg>Response` zod schema; see routes-builder.ts).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// findById — load root, load each part collection, hydrate
// ---------------------------------------------------------------------------

// Restore the co-located lineage so a fresh load (and any subsequent GET)
// surfaces it — without this the lineage would vanish after the request
// that wrote it.  The column is `$type`d ProvLineage, so no cast needed.

// ---------------------------------------------------------------------------
// save — upsert root + diff-sync children + dispatch events
// ---------------------------------------------------------------------------

// Co-located provenance sidecar: the `<field>_provenance` column reads
// straight off the domain getter (typed `ProvLineage | null`), so save
// and the `$type`d jsonb column line up without a cast.

// ---------------------------------------------------------------------------
// Find queries — convention-based equality predicates
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
