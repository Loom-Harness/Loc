// Repository save builder — write-side methods (saveMethod / saveTxBody)
// plus the project family (domain → row).
//
// Cleanly separated from find: per the dependency audit, project* is
// only ever called from save paths.  This file owns the save half;
// findById / findManyByIds / findQueryMethod live in
// repository-find-builder.ts.

import { rowVersionGuarded } from "../../ir/enrich/version-check.js";
import { hasSavePreconditions, observesAt } from "../../ir/plan/index.js";
import type { MembershipRolePlan } from "../../ir/plan/membership-role.js";
import { rowScopeDiscriminator } from "../../ir/plan/row-scope.js";
import type {
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EntityPartIR,
  FieldIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { tableOwnerName } from "../../ir/util/inheritance.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import {
  isValueCollectionType,
  type ValueCollectionIR,
  valueCollectionsFor,
} from "../../ir/util/value-collections.js";
import { builtinDescriptor, runtimeTableStore } from "../../util/builtin-aggregates.js";
import { lines } from "../../util/code-builder.js";
import { nestedKey } from "../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { PERSISTED_NAME } from "../../util/save-precondition.js";
import { jsGlobal } from "../_imports/ts.js";
import { numericEncode } from "../_numeric/target.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { DOMAIN_NAMES, TS_RUNTIME, tsTableConst } from "../_symbols/plan.js";
import { aggregateIsAudited, stampInsertCall, stampUpdateCall } from "./emit/audit-stamp.js";
import { observerStep } from "./emit/observe.js";
import { camelizeSnake } from "./emit/schema.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { inviteGuardLines } from "./invite-guard.js";
import { TS_NUMERIC } from "./numeric-codec.js";
import { tsProvSibling } from "./prov-names.js";
import { type ForeignProbe, refAdmissionLines, refPortLines } from "./ref-admission.js";
import { associationsOf } from "./repository-associations-builder.js";
import {
  drizzleKindPredicate,
  drizzleScopeCall,
  repoTableName,
} from "./repository-find-predicate.js";
import { savePreconditionGuardedWrite } from "./repository-guarded-write.js";
import { crossOrgSaveCheck, dispatchSavedEvent, inRowTenant } from "./row-tenant.js";
import { expectedParam } from "./save-precondition-repo.js";
import {
  applySavedVersion,
  rowGone,
  rowSaved,
  savedVersionDecl,
  savedVersionOnInsert,
  savedVersionOnUpdate,
} from "./saved-version.js";
import { T, TT } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** The rows each value-object collection of `owner` (the aggregate root or an
 *  entity part) writes to its child table: per collection, the list local, the
 *  owner's list it reads, and the row object over one element `e` at index `i`
 *  (`parentId`, `ordinal`, the element's leaf props).  Both node adapters
 *  render their writes from these rows.  A part's lists are named for their
 *  child table, so a part's `tags` never shadows the root's. */
export function valueCollectionRows(
  owner: { name: string; fields: readonly FieldIR[] },
  ownerExpr: string,
  ownerIdExpr: string,
  ctx: BoundedContextIR,
  isPart = false,
): { vc: ValueCollectionIR; list: string; items: string; rowFields: string }[] {
  return valueCollectionsFor(owner).map((vc) => {
    const vo = findValueObjectInScope(ctx, vc.voName);
    const voEntries = (vo?.fields ?? []).flatMap((vf) =>
      projectValueEntries(vf.name, vf.type, `e.${N.prop(vf.name)}`, ctx, vf.optional),
    );
    const rowFields = [
      `parentId: ${ownerIdExpr} as string`,
      `ordinal: i`,
      ...voEntries.map((en) => `${en.fieldName}: ${en.expr}`),
    ].join(", ");
    const list = isPart ? `${vc.tableConst}List` : `${vc.fieldName}List`;
    const items = isPart ? `${ownerExpr}.${N.prop(vc.fieldName)}` : `${ownerExpr}.${vc.fieldName}`;
    return { vc, list, items, rowFields };
  });
}

/** Replace each value-object collection of `owner` wholesale: the elements are
 *  identity-less, so there is nothing to diff on.  Delete every child row for
 *  this owner, then re-insert the current list with its ordinals. */
function valueCollectionSyncLines(
  owner: { name: string; fields: readonly FieldIR[] },
  ownerExpr: string,
  ownerIdExpr: string,
  indent: string,
  ctx: BoundedContextIR,
  isPart = false,
): string[] {
  return valueCollectionRows(owner, ownerExpr, ownerIdExpr, ctx, isPart).flatMap(
    ({ vc, list, items, rowFields }) => [
      "",
      `${indent}await tx.delete(schema.${vc.tableConst}).where(eq(schema.${vc.tableConst}.parentId, ${ownerIdExpr}));`,
      `${indent}const ${list} = ${items} ?? [];`,
      `${indent}for (const __batch of ${T.batches}(${list}.map((e, i) => ({ ${rowFields} })))) {`,
      `${indent}  await tx.insert(schema.${vc.tableConst}).values(__batch);`,
      `${indent}}`,
    ],
  );
}

/** Inner body of the save db.transaction callback at 6-space indent.
 *  Extracted so the trace-on variant can re-indent and wrap it with the
 *  outer try/catch + tx_* logs.  Also the seam where `child_synced`
 *  trace lines (--trace) are injected per child upsert. */
function saveTxBody(agg: EnrichedAggregateIR, ctx: BoundedContextIR, emitTrace: boolean): string[] {
  // Under TPH the upsert targets the shared base table; non-TPH aggregates
  // resolve to their own table (byte-identical output).
  const tableName = tsTableConst(tableOwnerName(agg, ctx.aggregates));
  // Diff-sync one containment level and RECURSE into each part's own nested
  // containments.  `ownerExpr`/`ownerIdExpr` are the domain object holding this
  // collection and its id — child rows are reconciled against the DB rows whose
  // direct-parent FK (the Drizzle `.parentId`, mapped to `<direct-parent>_id`)
  // equals it.  A SINGLE containment is treated as a 0-or-1 list (was dropped
  // entirely before).  The loop variable is named after the
  // part (`orderLine`, `orderLineRow`).
  let syncs = 0;
  const syncContain = (
    c: (typeof agg.contains)[number],
    ownerExpr: string,
    ownerIdExpr: string,
    indent: string,
    depth: number,
  ): string[] => {
    const part = agg.parts.find((p) => p.name === c.partName);
    if (!part) return [];
    const childTable = tsTableConst(part.name);
    const cap = N.type(c.name);
    // Two containments may hold the same part, so the names are numbered here
    // and settled by `spellLocals`.
    const nth = syncs++;
    const existingIds = `__existing${part.name}Ids__${nth}`;
    const currentIds = `__current${part.name}Ids__${nth}`;
    const removedIds = `__removed${part.name}Ids__${nth}`;
    const loopVar = `__${N.stem(part.name)}__${nth}`;
    // A collection is already an array; a single containment becomes a 0-or-1
    // list so the same diff-sync (insert new / update existing / delete removed)
    // applies uniformly.
    const itemsRef = c.collection
      ? `${ownerExpr}.${N.prop(c.name)}`
      : `(${ownerExpr}.${N.prop(c.name)} ? [${ownerExpr}.${N.prop(c.name)}] : [])`;
    const body = `${indent}  `;
    return [
      "",
      `${indent}const existing${cap} = await tx.select({ id: schema.${childTable}.id }).from(schema.${childTable}).where(eq(schema.${childTable}.parentId, ${ownerIdExpr}));`,
      `${indent}const ${existingIds} = new ${jsGlobal("Set")}(existing${cap}.map((r) => r.id));`,
      `${indent}const ${currentIds} = new ${jsGlobal("Set")}(${itemsRef}.map((e) => e.id as string));`,
      `${indent}const ${removedIds} = [...${existingIds}].filter((id) => !${currentIds}.has(id));`,
      `${indent}if (${removedIds}.length > 0) {`,
      `${indent}  await tx.delete(schema.${childTable}).where(and(eq(schema.${childTable}.parentId, ${ownerIdExpr}), inArray(schema.${childTable}.id, ${removedIds})));`,
      `${indent}}`,
      // Every child in one upsert per batch, then each child's own rows.
      `${indent}for (const __batch of ${T.batches}(${itemsRef}.map((${loopVar}) => (${entityProjection(part, loopVar, ctx, depth > 0 ? ownerIdExpr : undefined)})))) {`,
      `${body}await tx.insert(schema.${childTable}).values(__batch).onConflictDoUpdate({ target: schema.${childTable}.id, set: ${T.proposed}(schema.${childTable}, __batch[0]!) });`,
      `${indent}}`,
      ...perChild(part, { loopVar, existingIds, nth }, itemsRef, indent, depth),
    ];
  };
  // What is written child by child after the upsert: the trace line, the
  // child's value collections and its own containments.
  const perChild = (
    part: (typeof agg.parts)[number],
    { loopVar, existingIds, nth }: { loopVar: string; existingIds: string; nth: number },
    itemsRef: string,
    indent: string,
    depth: number,
  ): string[] => {
    const body = `${indent}  `;
    const action = `__${N.stem(part.name)}Action__${nth}`;
    const inner = [
      // Classified against the ids read before the upsert: insert or update
      // without a second round-trip.
      ...(emitTrace
        ? [
            `${body}const ${action} = ${existingIds}.has(${loopVar}.id as string) ? "update" : "insert";`,
            `${body}${renderHonoStoreLogCall("childSynced", `parent: "${agg.name}", part: "${part.name}", id: ${loopVar}.id as string, action: ${action}`)}`,
          ]
        : []),
      // This part's own value-object collections, keyed by this child's id.
      ...valueCollectionSyncLines(part, loopVar, `${loopVar}.id`, body, ctx, true),
      // Recurse: this part's OWN nested containments, keyed by this child's id.
      ...part.contains.flatMap((nested) =>
        syncContain(nested, loopVar, `${loopVar}.id`, body, depth + 1),
      ),
    ];
    return inner.length === 0
      ? []
      : [`${indent}for (const ${loopVar} of ${itemsRef}) {`, ...inner, `${indent}}`];
  };
  const containBlocks = agg.contains.flatMap((c) =>
    syncContain(c, "aggregate", "aggregate.id", "      ", 0),
  );
  // Diff-sync each reference collection's join table: delete pairs the
  // aggregate no longer holds, insert the new ones (idempotent via the
  // composite PK).  Set semantics — the wire contract for `Id<T>[]` is a
  // set (membership only, no order), so the join row carries no payload:
  // the composite PK is the whole row.  Deterministic read-back order is a
  // read-time projection (ORDER BY the target FK id), not a stored column.
  const assocBlocks = associationsOf(agg).flatMap((assoc) => {
    const joinConst = joinTableConstName(assoc);
    const ownerCol = joinColumnName(assoc.ownerFk);
    const targetCol = joinColumnName(assoc.targetFk);
    // `customerIds` and `customers` both read as customer ids.
    const stem = N.type(assoc.fieldName).replace(/Ids?$/, "");
    const [stored, existingIds, currentIds, removedIds, addedIds] = [
      `stored${stem}Rows`,
      `existing${stem}Ids`,
      `current${stem}Ids`,
      `removed${stem}Ids`,
      `added${stem}Ids`,
    ];
    return [
      "",
      `      const ${stored} = await tx.select({ id: schema.${joinConst}.${targetCol} }).from(schema.${joinConst}).where(eq(schema.${joinConst}.${ownerCol}, aggregate.id));`,
      `      const ${existingIds} = new ${jsGlobal("Set")}(${stored}.map((r) => r.id));`,
      `      const ${currentIds} = new ${jsGlobal("Set")}(aggregate.${assoc.fieldName}.map((id) => id as string));`,
      `      const ${removedIds} = [...${existingIds}].filter((id) => !${currentIds}.has(id));`,
      `      if (${removedIds}.length > 0) {`,
      `        await tx.delete(schema.${joinConst}).where(and(eq(schema.${joinConst}.${ownerCol}, aggregate.id), inArray(schema.${joinConst}.${targetCol}, ${removedIds})));`,
      `      }`,
      // Only the pairs the table does not hold: an unchanged set writes nothing.
      `      const ${addedIds} = [...${currentIds}].filter((id) => !${existingIds}.has(id));`,
      `      for (const __batch of ${T.batches}(${addedIds}.map((id) => ({ ${ownerCol}: aggregate.id as string, ${targetCol}: id })))) {`,
      `        await tx.insert(schema.${joinConst}).values(__batch).onConflictDoNothing({ target: [schema.${joinConst}.${ownerCol}, schema.${joinConst}.${targetCol}] });`,
      `      }`,
    ];
  });
  const valueCollectionBlocks = valueCollectionSyncLines(
    agg,
    "aggregate",
    "aggregate.id",
    "      ",
    ctx,
  );
  // Persist-time audit stamping (node-persist-time-auditing): an audited
  // aggregate's root upsert stamps createdAt/createdBy/updatedAt/updatedBy from
  // the ambient request principal at the save choke point — `stampInsert` on
  // the insert branch (all four), `stampUpdate` on the conflict branch (mutable
  // fields only, createdAt/createdBy preserved).  Domain + handler carry no
  // stamping.  A non-audited aggregate's upsert is byte-identical to before.
  const audited = aggregateIsAudited(agg);

  // TPH: the row this repository is allowed to REWRITE is not "the row with
  // this id" — it is "the row with this id AND this concrete's `kind`".  Every
  // read on the shared table already scopes that way; the writes did not, and
  // the polymorphic reader hands each concrete repo a base id cast to that
  // concrete's branded id, so `carRepo.save(x)` on a Truck's id took the
  // UPDATE branch and flipped that row's `kind` to "Car" while leaving the
  // truck's own columns populated (review-B D1).
  //
  // The EXISTENCE PROBE stays unscoped on purpose: it decides insert-vs-update,
  // and that is a PRIMARY-KEY question about the whole shared table — a
  // kind-scoped probe would answer "no row" for a foreign id and then INSERT a
  // duplicate id.  The guard belongs on the WRITE, so a foreign-subtype id
  // matches nothing, changes nothing, and raises the same ConcurrencyError the
  // lost-race path raises.  `null` for a non-TPH aggregate ⇒ byte-identical.
  const kindPred = drizzleKindPredicate(agg, ctx);

  // Optimistic concurrency (`versioned` capability, versioned-capability.ts):
  // the unconditional `insert...onConflictDoUpdate` upsert becomes a guarded
  // write.  No existing row → plain insert seeding `version: 1` (a fresh
  // aggregate can't conflict).  An existing row → an UPDATE conditioned on
  // the *expected* version — the caller's `expectedVersion` argument (the
  // route thread it from an `If-Match` header on the versioned `update` op;
  // see routes-builder) falling back to the just-loaded `aggregate.version`
  // (write-time CAS) when the caller doesn't pass one, so every mutate path
  // stays a coherent guarded write, not just `update`.  Zero rows affected
  // means another request won the race in between — `ConcurrencyError`,
  // mapped to 409 by the shared `onError` arm.
  // Save-time preconditions (the plan fact, `ir/plan/save-preconditions.ts`)
  // own the write of an aggregate that declares any: the UPDATE carries the
  // predicate in its WHERE, and a write that matches no row raises the declared
  // error.  Transitional: the name-gated `versioned` guard below steps aside on
  // such an aggregate.
  if (hasSavePreconditions(agg)) {
    return [
      `      const rootRow = ${rootProjection(agg, "aggregate", ctx)};`,
      ...savePreconditionGuardedWrite(agg, {
        tableName,
        indent: "      ",
        insertValues: audited ? stampInsertCall(agg, "rootRow") : "rootRow",
        updateSet: audited ? stampUpdateCall(agg, "rootRow") : "rootRow",
        kindPred,
      }),
      ...containBlocks,
      ...assocBlocks,
      ...valueCollectionBlocks,
    ];
  }
  if (rowVersionGuarded(agg)) {
    const baseEntries = rootEntries(agg, "aggregate", ctx, new Set([ROW_VERSION_FIELD]));
    const insertRow = projectionObject("aggregate", [
      ...baseEntries,
      { fieldName: ROW_VERSION_FIELD, expr: "1" },
    ]);
    const updateRow = projectionObject("aggregate", [
      ...baseEntries,
      { fieldName: ROW_VERSION_FIELD, expr: "expected + 1" },
    ]);
    const insertValues = audited ? stampInsertCall(agg, insertRow) : insertRow;
    const updateSet = audited ? stampUpdateCall(agg, updateRow) : updateRow;
    return [
      `      const expected = expectedVersion ?? aggregate.${ROW_VERSION_FIELD};`,
      `      const existingRow = await tx.select({ id: schema.${tableName}.id }).from(schema.${tableName}).where(eq(schema.${tableName}.id, aggregate.id));`,
      `      if (existingRow.length === 0 && !${T.isStored}(aggregate)) {`,
      `        await tx.insert(schema.${tableName}).values(${insertValues});`,
      savedVersionOnInsert("        "),
      `      } else {`,
      `        const updated = await tx.update(schema.${tableName}).set(${updateSet}).where(and(eq(schema.${tableName}.id, aggregate.id), eq(schema.${tableName}.${ROW_VERSION_FIELD}, expected)${kindPred ? `, ${kindPred}` : ""})).returning({ id: schema.${tableName}.id });`,
      `        if (updated.length === 0) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
      savedVersionOnUpdate("        "),
      `      }`,
      ...containBlocks,
      ...assocBlocks,
      ...valueCollectionBlocks,
    ];
  }

  const insertValues = audited ? stampInsertCall(agg, "rootRow") : "rootRow";
  const updateSet = audited ? stampUpdateCall(agg, "rootRow") : "rootRow";
  const byId = `eq(schema.${tableName}.id, aggregate.id)`;
  const updatedRow = kindPred ? `and(${byId}, ${kindPred})` : byId;
  return [
    `      const rootRow = ${rootProjection(agg, "aggregate", ctx)};`,
    `      if (${T.isStored}(aggregate)) {`,
    `        const updated = await tx.update(schema.${tableName}).set(${updateSet}).where(${updatedRow}).returning({ id: schema.${tableName}.id });`,
    rowGone("        ", "updated.length === 0", agg.name),
    `      } else {`,
    `        await tx.insert(schema.${tableName}).values(${insertValues}).onConflictDoUpdate({ target: schema.${tableName}.id, set: ${updateSet} });`,
    `      }`,
    ...containBlocks,
    ...assocBlocks,
    ...valueCollectionBlocks,
  ];
}

export function saveMethod(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  emitTrace = false,
  foreign: readonly ForeignProbe[] = [],
  /** An operation of `agg` raises events in another tenant
   *  (`aggregateCrossOrgEmits`): the save checks them and keeps their tenant. */
  crossOrg = false,
  /** What the save checks before anything else (`attachCheckLines`). */
  attach: readonly string[] = [],
  /** `agg` is the system's membership table: a new pending row is checked
   *  against the tenant's rows for its address. */
  membership?: MembershipRolePlan,
): string {
  if (agg.builtin && runtimeTableStore(agg.name)) return builtinSaveMethod(agg, ctx);
  // Inner body of the save transaction at 6-space indent.  Built into a
  // local array so the trace-on variant can wrap it with try/catch +
  // tx_* logs without duplicating the body.
  // Reference admission (ref-admission.ts) runs first, so a refused reference
  // rolls the transaction back before anything is written.
  const body = [
    ...(membership ? inviteGuardLines(membership) : []),
    ...refAdmissionLines(agg, ctx, foreign),
    ...saveTxBody(agg, ctx, emitTrace),
  ];
  // A versioned aggregate's save accepts the client's expected version
  // (threaded from the route's `If-Match` header) as an optional second
  // arg — optional so every other mutate route, which only ever loaded
  // and mutated `aggregate` itself, can keep calling `repo.save(aggregate)`
  // and still get a guarded write (the tx body falls back to
  // `aggregate.version`).  A non-versioned aggregate's signature is
  // byte-identical to before.
  const saveSig =
    rowVersionGuarded(agg) || hasSavePreconditions(agg)
      ? `  async save(aggregate: ${agg.name}${hasSavePreconditions(agg) ? expectedParam(agg) : ", expectedVersion?: number"}): Promise<void> {`
      : `  async save(aggregate: ${agg.name}): Promise<void> {`;
  // Transactional outbox (docs/channels.md):
  // the pending events are drained BEFORE the write transaction opens so the
  // dispatcher can record the DURABLE ones on the very `tx` handle the
  // aggregate rows are written with — the outbox row then commits (or rolls
  // back) atomically with the state change, closing the crash window between
  // "aggregate saved" and "event owed".  `recordDurable` hands back the events
  // that still need in-process delivery after commit; a dispatcher without the
  // hook (no durable channel wired) returns every event, so the ephemeral
  // at-most-once path is unchanged.
  const drainLines = [
    `    const pendingEvents = aggregate.pullEvents();`,
    `    let dispatchAfterCommit = pendingEvents;`,
  ];
  const recordLine = [
    ...(crossOrg ? [crossOrgSaveCheck("      ", "tx")] : []),
    `      dispatchAfterCommit = (await ${inRowTenant(agg, "this.events.recordDurable?.(pendingEvents, tx)")}) ?? pendingEvents;`,
  ];
  const versioned = rowVersionGuarded(agg);
  // `observe` (src/ir/plan/observers.ts): the row as stored before the write
  // is loaded first (null for a new row), the observers run after the write
  // and before the outbox record, and what they emit joins the pending events.
  const observe = saveObserveLines(agg);
  body.push(...observe.inTx);
  return lines(
    saveSig,
    ...attach,
    ...drainLines,
    ...observe.before,
    versioned && savedVersionDecl("    "),
    ...refPortLines(agg, ctx, foreign, "drizzle"),
    emitTrace
      ? [
          `    ${renderHonoStoreLogCall("txBegin", `aggregate: "${agg.name}", id: aggregate.id as string`)}`,
          `    try {`,
          `      await this.db.transaction(async (tx) => {`,
          ...body.map((l) => `  ${l}`),
          ...recordLine.map((l) => `  ${l}`),
          `      });`,
          `      ${renderHonoStoreLogCall("txCommit", `aggregate: "${agg.name}", id: aggregate.id as string`)}`,
          `    } catch (txErr) {`,
          `      ${renderHonoStoreLogCall("txRollback", `aggregate: "${agg.name}", id: aggregate.id as string, error: txErr instanceof Error ? txErr.message : String(txErr)`)}`,
          `      throw txErr;`,
          `    }`,
        ]
      : [`    await this.db.transaction(async (tx) => {`, ...body, ...recordLine, `    });`],
    versioned && applySavedVersion("    "),
    rowSaved("    "),
    `    ${renderHonoStoreLogCall("repositorySave", `aggregate: "${agg.name}", id: aggregate.id as string`)}`,
    "",
    `    for (const event of dispatchAfterCommit) {`,
    // Read the event's OWN `type` discriminator.  This was
    // `(event as object).constructor.name`, on the stated premise that it
    // "is the emitted DomainEvent subclass name".  It is not: `events.ts`
    // emits every event as an INTERFACE carrying a literal `type`
    // (`interface CrateReady { readonly type: "CrateReady"; … }`) and the
    // aggregates raise plain object literals — so `constructor.name` was
    // `"Object"` for EVERY event on EVERY node repository.  The dispatcher
    // switched correctly on `event.type` the whole time; only the log line
    // beside it lied.  No compile tier can catch this: the wrong value is
    // still a string.  It surfaced the first time a workflow subscriber was
    // driven at runtime.
    //
    // The cast survives for the corner case the old comment did get right:
    // an aggregate declaring no events makes `pullEvents()` return
    // `never[]`, so the loop variable is `never`.  Field name is
    // `event_type` (not `event`) so it doesn't collide with the envelope's
    // `event` key.
    `      ${renderHonoStoreLogCall("eventDispatched", `event_type: (event as { type: string }).type, aggregate: "${agg.name}", id: aggregate.id as string`)}`,
    `      await ${dispatchSavedEvent(agg, crossOrg)};`,
    `    }`,
    `  }`,
  );
}

/** The transaction a single-row `save()` (document, embedded) writes in: the
 *  row and the outbox record of its events commit or roll back together, and
 *  `dispatchAfterCommit` holds what is still owed in process afterwards. */
export function saveTransaction(
  agg: EnrichedAggregateIR,
  inTx: readonly (string | false | null | undefined)[],
): (string | false | null | undefined)[] {
  return [
    `    const pendingEvents = aggregate.pullEvents();`,
    `    let dispatchAfterCommit = pendingEvents;`,
    `    await this.db.transaction(async (tx) => {`,
    ...inTx,
    `      dispatchAfterCommit = (await ${inRowTenant(agg, "this.events.recordDurable?.(pendingEvents, tx)")}) ?? pendingEvents;`,
    `    });`,
  ];
}

/** The `observe onCreate` / `onUpdate` step of `save()`: the stored-row load
 *  before the transaction and the observer call after the write, at the save
 *  body's 6-space indent.  Empty when the aggregate observes neither. */
function saveObserveLines(agg: EnrichedAggregateIR): { before: string[]; inTx: string[] } {
  const onCreate = observesAt(agg, "create");
  const onUpdate = observesAt(agg, "update");
  if (!onCreate && !onUpdate) return { before: [], inTx: [] };
  const principal = `${T.requestContext}()?.currentUser as ${TT.User}`;
  const create = observerStep(
    agg,
    "create",
    "aggregate",
    PERSISTED_NAME,
    principal,
    "pendingEvents",
  );
  const update = observerStep(
    agg,
    "update",
    "aggregate",
    PERSISTED_NAME,
    principal,
    "pendingEvents",
  );
  const call =
    onCreate && onUpdate
      ? [`      if (persisted === null) ${create}`, `      else ${update}`]
      : onCreate
        ? [`      if (persisted === null) ${create}`]
        : [`      if (persisted !== null) ${update}`];
  return {
    before: [`    const persisted = await this.findById(aggregate.id);`],
    inTx: [...call, `      pendingEvents.push(...aggregate.pullEvents());`],
  };
}

/** The root row's projection entries — factored out of {@link rootProjection}
 *  so the `versioned` guarded write (above) can build INSERT/UPDATE variants
 *  that omit the synthetic `version` field and supply it explicitly per
 *  branch, while sharing every other field's projection logic verbatim. */
function rootEntries(
  agg: EnrichedAggregateIR,
  varExpr: string,
  ctx: BoundedContextIR,
  omit: ReadonlySet<string> = new Set(),
): { fieldName: string; expr: string }[] {
  // TPH: stamp the `kind` discriminator so the shared-table row records which
  // concrete it is (null for non-TPH aggregates → entry omitted).  The value is
  // the read-scope discriminator, so a row is stamped with exactly the `kind`
  // every read of it is scoped by.
  const kind = rowScopeDiscriminator(agg, ctx.aggregates);
  return [
    { fieldName: "id", expr: `${varExpr}.id as string` },
    ...(kind ? [{ fieldName: "kind", expr: JSON.stringify(kind) }] : []),
    // Reference collections live in join tables, not on the root row.
    ...agg.fields
      .filter(
        (f) => !isRefCollectionType(f.type) && !isValueCollectionType(f.type) && !omit.has(f.name),
      )
      .flatMap((f) => projectFieldEntries(f, varExpr, ctx)),
    ...provColumnEntries(agg.fields, varExpr),
  ];
}

function rootProjection(agg: EnrichedAggregateIR, varExpr: string, ctx: BoundedContextIR): string {
  return projectionObject(varExpr, rootEntries(agg, varExpr, ctx));
}

function entityProjection(
  part: EntityPartIR,
  varExpr: string,
  ctx: BoundedContextIR,
  /** FK value for the part row.  Defaults to the part's own `parentId` (a
   *  root-level part carries its correct root parent).  A NESTED part is stamped
   *  from TREE POSITION instead — the enclosing parent's id in scope — because a
   *  nested part's construction-time parentId isn't reliable (a `new Label`
   *  inside `new Shipment` has no shipment id yet). */
  parentIdExpr?: string,
): string {
  return projectionObject(varExpr, [
    { fieldName: "id", expr: `${varExpr}.id as string` },
    { fieldName: "parentId", expr: parentIdExpr ?? `${varExpr}.parentId as string` },
    // A value-object collection lives in its own child table, written after
    // the part row (see `valueCollectionSyncLines`).
    ...part.fields
      .filter((f) => !isValueCollectionType(f.type))
      .flatMap((f) => projectFieldEntries(f, varExpr, ctx)),
    ...provColumnEntries(part.fields, varExpr),
  ]);
}

export function provColumnEntries(
  fields: readonly FieldIR[],
  varExpr: string,
): { fieldName: string; expr: string }[] {
  return fields
    .filter((f) => f.provenanced)
    .map((f) => ({
      fieldName: tsProvSibling(f.name),
      expr: tsProvSibling(`${varExpr}.${f.name}`),
    }));
}

export function projectFieldEntries(
  f: FieldIR,
  varExpr: string,
  ctx: BoundedContextIR,
): { fieldName: string; expr: string }[] {
  return projectValueEntries(f.name, f.type, `${varExpr}.${N.prop(f.name)}`, ctx, f.optional);
}

function projectValueEntries(
  fieldName: string,
  t: TypeIR,
  valueExpr: string,
  ctx: BoundedContextIR,
  optional: boolean,
): { fieldName: string; expr: string }[] {
  if (t.kind === "optional") {
    return projectValueEntries(fieldName, t.inner, valueExpr, ctx, true);
  }
  if (t.kind === "primitive") {
    if (t.name === "decimal") {
      // An optional decimal is `number | null` on the domain object —
      // guarded, like the optional money below.
      const write = numericEncode(TS_NUMERIC, "decimal", "repo-write", valueExpr);
      return [
        {
          fieldName,
          expr: optional ? `${valueExpr} === null ? null : ${write}` : write,
        },
      ];
    }
    if (t.name === "money") {
      // Persist as a precise-decimal string at the column's scale, quantized
      // half-even here (the `repo-write` leaf) rather than by Postgres's cast.
      // An optional money is `Decimal | null`, so guard the deref (tsc-strict).
      const write = numericEncode(TS_NUMERIC, "money", "repo-write", valueExpr);
      return [{ fieldName, expr: optional ? `${valueExpr} === null ? null : ${write}` : write }];
    }
    return [{ fieldName, expr: valueExpr }];
  }
  if (t.kind === "id") {
    return [{ fieldName, expr: `${valueExpr} as string` }];
  }
  if (t.kind === "enum") {
    return [{ fieldName, expr: valueExpr }];
  }
  if (t.kind === "array") {
    // The write half of the scalar-collection round-trip (the read half is
    // `arrayElementHydrate` in repository-find-hydrate.ts): a `numeric().array()`
    // column takes STRINGS, so a `money[]` / `decimal[]` element is stringified
    // exactly as its scalar twin above.  Every other element type persists as
    // itself, so the emission is byte-identical for them.
    const el = t.element;
    const money = el.kind === "primitive" && el.name === "money";
    const dec = el.kind === "primitive" && el.name === "decimal";
    if (!money && !dec) return [{ fieldName, expr: valueExpr }];
    const mapped = `${valueExpr}.map((__v) => ${numericEncode(TS_NUMERIC, money ? "money" : "decimal", "repo-write", "__v")})`;
    return [{ fieldName, expr: optional ? `${valueExpr} === null ? null : ${mapped}` : mapped }];
  }
  if (t.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, t.name);
    if (!vo) return [{ fieldName, expr: valueExpr }];
    if (optional) {
      // An OPTIONAL value object may be null on the domain object, so the
      // parent deref has to be guarded — `aggregate.billing.street` throws when
      // `billing` is null — and when absent every flattened column persists as
      // null (they are all nullable in the schema).
      //
      // The guard goes ONCE, around the whole leaf expression, over a `!`-
      // asserted root — not around each hop.  Threading a per-hop ternary DOWN
      // as the next `valueExpr` re-evaluated it and then dereferenced the
      // RESULT, so a nested VO under an optional one emitted
      // `(o == null ? null : o.geo).lat` — TS2531, because TypeScript does not
      // narrow a repeated ternary — and the leaf arms that re-deref (`money`'s
      // `.toString()`, a scalar collection's `.map`) broke the same way one
      // level up.  Guarding once and asserting inside composes to any depth and
      // mirrors the read side's one null guard (`absenceProbe`).
      const guard = `${valueExpr} == null`;
      return vo.fields.flatMap((vf) =>
        // `optional` is NOT threaded down: this guard already covers the whole
        // group, and a subfield that is optional IN THE VO re-enters the
        // `t.kind === "optional"` arm on its own and gets its own inner guard.
        projectValueEntries(
          nestedKey(fieldName, vf.name),
          vf.type,
          `${valueExpr}!.${N.prop(vf.name)}`,
          ctx,
          false,
        ).map((e) => ({ fieldName: e.fieldName, expr: `(${guard} ? null : ${e.expr})` })),
      );
    }
    return vo.fields.flatMap((vf) =>
      projectValueEntries(
        nestedKey(fieldName, vf.name),
        vf.type,
        `${valueExpr}.${N.prop(vf.name)}`,
        ctx,
        false,
      ),
    );
  }
  return [{ fieldName, expr: valueExpr }];
}

export function projectionObject(
  _varExpr: string,
  entries: { fieldName: string; expr: string }[],
): string {
  return `{ ${entries.map((e) => `${e.fieldName}: ${e.expr}`).join(", ")} }`;
}

/** A built-in's `save`: it writes no fields.  It applies the runtime effect the
 *  operation asked for (`BuiltinOperation.effect`) to the one row it loaded,
 *  inside the built-in's write scope — so a row that stopped being this
 *  aggregate's (a dead letter another caller already retried) is left alone. */
function builtinSaveMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  const b = builtinDescriptor(agg.name);
  const own = `schema.${repoTableName(agg, ctx)}`;
  const runtime = `schema.${TS_RUNTIME.outboxTable}`;
  const scope = drizzleScopeCall(agg, ctx, { write: true });
  const where = `and(eq(${own}.id, aggregate.id as string)${scope ? `, ${scope}` : ""})`;
  const arms = b.operations.map((op, i) => {
    const head = `${i === 0 ? "    if" : " else if"} (effect === ${JSON.stringify(op.name)}) {`;
    const stmt =
      op.effect.kind === "delete"
        ? `      await this.db.delete(${runtime}).where(where);`
        : `      await this.db.update(${runtime}).set({ ${Object.entries(op.effect.set)
            .map(([col, v]) => `${camelizeSnake(col)}: ${v === null ? "null" : String(v)}`)
            .join(", ")} }).where(where);`;
    return [head, stmt, "    }"].join("\n");
  });
  return lines(
    `  async save(aggregate: ${agg.name}): Promise<void> {`,
    `    const effect = aggregate.pullRuntimeEffect();`,
    `    const where = ${where};`,
    arms.join(""),
    `    ${renderHonoStoreLogCall("repositorySave", `aggregate: "${agg.name}", id: aggregate.id as string`)}`,
    `  }`,
  );
}
