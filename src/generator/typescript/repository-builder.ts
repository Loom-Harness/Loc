import { hasSavePreconditions, observerAppendTargets, observesAt } from "../../ir/plan/index.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import type { MembershipRolePlan } from "../../ir/plan/membership-role.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FindIR,
  RepositoryIR,
} from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { lines } from "../../util/code-builder.js";
import { PERSISTED_NAME } from "../../util/save-precondition.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { observerCall, writeAppendedMethodLines } from "./emit/observe.js";
import { insertAllMember, markAdmitted, removeMethod, storedRowType } from "./marked-rows.js";
import { OWN_CALLER, raiseLine, workMember } from "./open-repository.js";
import { synthProjectionFinds } from "./projection-finds.js";
import { type ForeignProbe, refAdmissionHelper } from "./ref-admission.js";
import { domainClassType } from "./render-module-expr.js";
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
  storedRowMethod,
  storedRowRead,
} from "./repository-find-builder.js";
import { writeScopeGuardLines } from "./repository-find-predicate.js";
import {
  type DeleteObserve,
  deletesByRowVersion,
  onHandle,
  rowVersionDeleteMethod,
  savePreconditionDeleteMethod,
} from "./repository-guarded-write.js";
import { repositoryHeader } from "./repository-header.js";
import { implementedPorts } from "./repository-port-builder.js";
import { rootProjection, saveMethod } from "./repository-save-builder.js";
import { toWireMaskedMethod, toWireMethod } from "./repository-wire-builder.js";
import { rowTenantOf } from "./row-tenant.js";
import { allOf, drizzleDeleteLines, drizzleStoredRow, tenantOfDelete } from "./stored-row.js";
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
  // Context retrievals (retrieval.md) targeting this aggregate emit a
  // `run<Name>` method.
  const aggRetrievals = (ctx.retrievals ?? []).filter(
    (r) => r.targetType.kind === "entity" && r.targetType.name === agg.name,
  );
  // Reified criteria: one module-level predicate function per named criterion a
  // retrieval or find `where` reifies to, called by `runMethod` / `findQueryMethod`.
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
  const filterPred = contextFilterPredicate(agg, ctx, undefined, OWN_CALLER);
  const projectionFinds: FindIR[] = synthProjectionFinds(agg.name, ctx);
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
  const getByIdM = getByIdMethod(agg, ctx);
  // Bulk loader used by views that follow `X id` references in bind
  // expressions.  Same hydration path as the array-return finds; filter is a
  // single `inArray`.
  const findManyByIdsM = findManyByIdsMethod(agg, ctx, filterPred, actorTenant);
  const saveM = saveMethod(agg, ctx, emitTrace, foreign, crossOrg, attach, membership);
  // Hard delete — emitted only when the aggregate has a canonical `destroy`
  // (declared or via `crud`), so plain aggregates' repos are unchanged.
  const deleteM = canonicalDestroy(agg) ? deleteMethod(agg, ctx) : null;
  // Only a delete the repository has reads the row it removes.
  const showsStored = observesAt(agg, "update") || (deleteM !== null && observesAt(agg, "delete"));
  const storedM = showsStored ? storedRowMethod(agg, ctx, emitTrace) : null;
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
    `export class ${agg.name}Repository implements ${implementedPorts(agg.name)} {`,
    // Explicit field declarations + constructor assignments, not
    // parameter properties — the latter is non-erasable sugar Node's
    // type stripping rejects; see docs/debugging.md
    // (the generated TypeScript must stay erasable) and emit/value-objects.ts's renderValueObject.
    ...workMember(database),
    "",
    findByIdM,
    "",
    getByIdM,
    "",
    findManyByIdsM,
    "",
    saveM,
    "",
    ...writeAppendedMethodLines(agg, ctx),
    ...(storedM ? [storedM, ""] : []),
    ...(deleteM ? [deleteM, ""] : []),
    removeMethod(agg, ctx),
    ...insertAllMember(
      agg,
      ctx,
      `this.#work.run((handle) => ${T.sqlOf}<${DB}>(handle).insert(${T.schema}.${repoTableName(agg, ctx)}).values(ROWS))`,
      rootProjection(agg, "entry", ctx),
    ),
    "",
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
  const usesTx = renderedBody.includes(TX);
  return lines(
    ...repositoryHeader(agg),
    "",
    `type ${DB} = ${TT.NodePgDatabase}<typeof ${T.schema}>;`,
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
}

/** `async getById(id)` — the command-load path (distinct from `findById`, the
 *  read path): every mutation route loads through this.  When the aggregate
 *  carries a `writeScopeFilter` (authorization — the write scope is
 *  strictly narrower than the read scope), a write-scope existence pre-guard
 *  runs first: a row a caller may READ but not WRITE (out of write scope) is
 *  indistinguishable from a missing one (404), and the `findById` read filter
 *  still hydrates the row afterwards.  Byte-identical (plain
 *  `findById` + not-found throw) when there is no write narrowing. */
function getByIdMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  const tableName = repoTableName(agg, ctx);
  return lines(
    `  async getById(id: ${TT.Ids}.${agg.name}Id): Promise<${storedRowType(agg, ctx)}> {`,
    ...writeScopeGuardLines(agg, tableName, ctx),
    `    const found = await this.findById(id);`,
    `    if (!found) ${tsNotFoundThrow(agg.name, "id")}`,
    markAdmitted(agg, ctx),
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
  const tableName = repoTableName(agg, ctx);
  // …and it must carry the same `kind` predicate every READ on that shared
  // table carries.  Without it a concrete's delete is `WHERE id = …` over the
  // WHOLE hierarchy's table, so `carRepo.delete(id)` happily deletes a Truck
  // row — and such ids DO reach it: the polymorphic reader hands each concrete
  // repo a base id cast to that concrete's branded id, laundering the brand.
  // Non-TPH aggregates get `null` here, so their emission is byte-identical.
  const kindPred = kindPredicate(agg, ctx);
  const stored = drizzleStoredRow(agg, ctx, `${T.schema}.${tableName}`, "delete");
  const filter = allOf(kindPred ? [...stored, kindPred] : stored);
  const observe = deleteObserve(agg, ctx);
  if (hasSavePreconditions(agg)) {
    return lines(
      ...savePreconditionDeleteMethod(agg, ctx, {
        idType: `${TT.Ids}.${agg.name}Id`,
        tableName,
        kindPred: kindPredicate(agg, ctx),
        ...(observe ? { observe } : {}),
      }),
    );
  }
  if (deletesByRowVersion(agg)) {
    return lines(
      ...rowVersionDeleteMethod(agg, ctx, {
        idType: `${TT.Ids}.${agg.name}Id`,
        tableName,
        kindPred: kindPredicate(agg, ctx),
        ...(observe ? { observe } : {}),
      }),
    );
  }
  return lines(
    `  async #delete(id: ${TT.Ids}.${agg.name}Id${tenantOfDelete(agg, ctx).param}): Promise<void> {`,
    ...(observe?.before ?? []),
    ...onHandle(
      observe,
      drizzleDeleteLines(
        "    ",
        agg,
        ctx,
        `${T.schema}.${tableName}`,
        (rest) => `await tx.delete(${T.schema}.${tableName}).where(${filter})${rest}`,
      ),
    ),
    `  }`,
  );
}

/** The `observe onDelete` step (src/ir/plan/observers.ts): the stored row is
 *  loaded before the transaction, its observers run after the DELETE, what
 *  they emit is recorded on the transaction and dispatched after commit. */
function deleteObserve(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): DeleteObserve | undefined {
  if (!observesAt(agg, "delete")) return undefined;
  const principal = `${T.userOf}(this.#work.caller)`;
  return {
    before: [
      // The observers run on the class: a store may, on a row nobody else holds.
      `    const persisted = (await ${storedRowRead(agg, ctx)}(id)) as unknown as ${domainClassType(agg)} | null;`,
    ],
    inTx: [
      `      if (persisted !== null) {`,
      ...(observerAppendTargets(agg, "delete").length > 0
        ? [
            `        const appended = ${observerCall(agg, "delete", PERSISTED_NAME, PERSISTED_NAME, principal).slice(0, -1)};`,
            `        const pendingEvents = persisted.pullEvents();`,
          ]
        : [
            `        ${observerCall(agg, "delete", PERSISTED_NAME, PERSISTED_NAME, principal)}`,
            `        const pendingEvents = persisted.pullEvents();`,
          ]),
      `        ${raiseLine(agg, rowTenantOf(agg, PERSISTED_NAME), "pendingEvents", "id as string")}`,
      ...(observerAppendTargets(agg, "delete").length > 0
        ? [`        await this._writeAppended(appended, work);`]
        : []),
      `      }`,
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
