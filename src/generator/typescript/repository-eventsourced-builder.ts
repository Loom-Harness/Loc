import {
  type StreamTenantMetadataField,
  streamTenancyFor,
} from "../../ir/enrich/stream-tenancy.js";
import { eventStreamReadAggregates, hasDurableEvents } from "../../ir/plan/index.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EventIR,
  FindIR,
  RepositoryIR,
} from "../../ir/types/loom-ir.js";
import { aggregateUsesMoneyDeep, findUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { valueObjectPool } from "../../ir/util/reachable-types.js";
import { lines } from "../../util/code-builder.js";
import { blankTsLiterals } from "../../util/ts-scan.js";
import { tsImportSlot } from "../_imports/ts.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { stampImportLine, stampInsertCall } from "./emit/audit-stamp.js";
import { drizzleEventStreamMethod, eventStreamMasked } from "./event-stream-read.js";
import { eventLogRunMethods } from "./in-memory-run.js";
import { aggregateModule, authModule, barrel, NODE_MODULES, obsModule } from "./layout.js";
import { ownHandle } from "./own-handle.js";
import { renderTsExpr, renderTsType } from "./render-expr.js";
import {
  blobGetByIdLines,
  deserializeField,
  docFieldType,
  findPredicate,
  inMemoryPagedLocals,
  inMemoryPagedTailLines,
  PAGED_TAIL_PARAMS,
  pagedReturnType,
  serializeField,
} from "./repository-document-builder.js";
import {
  aggregateHasStreamScope,
  drizzleStreamScopeCall,
  drizzleStreamScopeRef,
} from "./repository-find-predicate.js";
import { collectEnums, collectValueObjects } from "./repository-imports-builder.js";
import { repoPortImportSlot, repoPortRef } from "./repository-port-builder.js";
import { toWireMaskedMethod, toWireMethod } from "./repository-wire-builder.js";
import { bindCaller, streamFindRows, streamRowFilter } from "./stream-row-filter.js";
import { DB, T, TT } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// Event-sourced (`persistedAs: eventLog`) repository for the Hono/Drizzle
// backend (appliers A2, fold-from-zero MVP).
//
// The aggregate's truth is its event stream — one append-only
// `<agg>_events` table keyed by `(stream_id, version)`.  There is no state
// table: state is reconstructed by folding the stream through the
// aggregate's appliers (`Agg._fromEvents(id, events)`).
//
//   - `findById` reads the stream in version order and folds it.
//   - `save` appends the aggregate's pending events (`pullEvents()`) with
//     gap-free versions continuing the stream, then dispatches them.
//   - `findAll` / repo finds load every stream, fold each, and filter
//     in-memory (MVP — no projection/read-model yet).
//
// Event payloads round-trip through the same field (de)serialisers the
// document repository uses; `toWire` is reused unchanged (it reads the
// rehydrated domain instance's getters, so the wire contract matches the
// state-based and document paths).
// ---------------------------------------------------------------------------

export function buildEventSourcedRepositoryFile(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  _emitTrace = false,
  /** The deployable delivers an event of this context through the outbox
   *  (`raisesDurableEvents`); absent → the context's own durable channels. */
  durableOverride?: boolean,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  /** What the save checks before anything else (`attachCheckLines`). */
  attach: readonly string[] = [],
): string {
  const idVar = `${TT.Ids}.${agg.name}Id`;
  // The single per-context event log (event-log-architecture.md); this
  // aggregate's stream is the subset tagged `stream_type = "<Agg>"`.
  const table = `${N.stem(ctx.name)}Events`;
  const streamType = agg.name;
  // `toWireMasked(root, currentUser: User | null)` NAMES `User` — the mask is
  // a second reason this file needs the import, as on the relational builder.
  const repoUsesUser = (repo?.finds ?? []).some(findUsesCurrentUser) || aggregateWireMasked(agg);

  // Every event type that can appear in this aggregate's stream — the
  // events its appliers fold.  Looked up in the context for field types.
  const streamEvents: EventIR[] = (agg.appliers ?? [])
    .map((ap) => ctx.events.find((e) => e.name === ap.event))
    .filter((e): e is EventIR => e != null);

  // Stream tenancy (`stream-tenancy.ts`): a `tenantOwned` stream carries its
  // tenant as stored-event metadata.  Every load is scoped by the read-scope
  // fact's tenancy restrictions, lowered over the log's metadata columns.
  // Every load is scoped by the generated `<agg>StreamScope` helper
  // (`db/read-scopes.ts`), rendered from the fact's tenancy restrictions.
  const tenancy = streamTenancyFor(agg, ctx.aggregates, { split: true });
  // `destroy` removes the stream, so an append from a handle folded before the
  // delete would bring back a tail of it.  It locks the version it was folded
  // to (the delete locks every row), and is refused when that row is gone.
  const destroys = !!canonicalDestroy(agg);
  const headGuard = (db: string): string[] =>
    destroys
      ? [
          `        if (aggregate._streamVersion > 0) {`,
          `          const head = await ${db}.select({ version: schema.${table}.version }).from(schema.${table}).where(and(eq(schema.${table}.streamType, "${streamType}"), eq(schema.${table}.streamId, aggregate.id as string), eq(schema.${table}.version, aggregate._streamVersion))).for("update");`,
          `          if (head.length === 0) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
          `        }`,
        ]
      : [];
  // With a durable channel in the context, the append and the outbox capture
  // share one transaction.  The capture runs in the STREAM's tenant frame, as
  // the dispatch does, so the outbox envelope carries the stream's tenant.
  const durable = durableOverride ?? hasDurableEvents(ctx);
  const recordCall = "this.events.recordDurable?.(pending, tx)";
  const captureCall = tenancy
    ? `((origin?.tenant ?? null) === aggregate.tenantId ? ${recordCall} : ${T.runInRowTenant}(aggregate.tenantId, async () => ${recordCall}))`
    : recordCall;
  const scoped = aggregateHasStreamScope(agg, ctx);
  // The restrictions that read the row's state, decided on the fold.
  const rowFilter = streamRowFilter(agg, ctx, "inst");
  const listFilter = streamRowFilter(agg, ctx, "x");
  const streamScope = drizzleStreamScopeCall(agg, ctx);
  const metaOf = (row: string): string =>
    `{ ${(tenancy?.metadata ?? []).map((m) => `${m.field}: ${row}.${m.field}`).join(", ")} }`;
  const findMethods = (repo?.finds ?? []).map((find) =>
    eventSourcedFindMethod(
      agg,
      find,
      ctx,
      scoped ? drizzleStreamScopeCall(agg, ctx, find) : undefined,
    ),
  );
  const runMethods = eventLogRunMethods(agg, ctx, (bypass) =>
    scoped ? streamLoadArg(agg, ctx, drizzleStreamScopeCall(agg, ctx, bypass)) : "",
  );
  // `Repo.events(id)` — one page of a row's stored events, when a handler of
  // the context reads this aggregate's stream.
  const readsStream = eventStreamReadAggregates(ctx).has(agg.name);
  const streamMasked = readsStream && eventStreamMasked(streamEvents);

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
    ...bindCaller(rowFilter),
    `    const rows = await this.db`,
    `      .select()`,
    `      .from(schema.${table})`,
    `      .where(and(eq(schema.${table}.streamType, "${streamType}"), eq(schema.${table}.streamId, id as string)${scoped ? `, ${streamScope}` : ""}))`,
    `      .orderBy(schema.${table}.version);`,
    `    ${renderHonoStoreLogCall("aggregateLoaded", `aggregate: "${agg.name}", id: id as string, found: rows.length > 0`)}`,
    `    if (rows.length === 0) return null;`,
    ...(tenancy
      ? [
          `    const inst = ${agg.name}._fromEvents(`,
          `      id,`,
          `      rows.map((r) => rowToEvent({ type: r.type, data: r.data })),`,
          `    );`,
          `    inst._adoptStreamTenant(${metaOf("rows[0]")});`,
          `    return ${rowFilter ? `${rowFilter} ? inst : null` : "inst"};`,
        ]
      : [
          `    ${rowFilter ? "const inst =" : "return"} ${agg.name}._fromEvents(`,
          `      id,`,
          `      rows.map((r) => rowToEvent({ type: r.type, data: r.data })),`,
          `    );`,
          ...(rowFilter ? [`    return ${rowFilter} ? inst : null;`] : []),
        ]),
    `  }`,
    "",
    // Command load — carries the write-scope check when the write scope is
    // narrower than the read scope (F2-ADP-5); a bare load otherwise.
    ...blobGetByIdLines(agg, idVar),
    "",
    `  async findManyByIds(ids: ${idVar}[]): Promise<${agg.name}[]> {`,
    `    if (ids.length === 0) return [];`,
    `    const out: ${agg.name}[] = [];`,
    `    for (const id of ids) {`,
    `      const found = await this.findById(id);`,
    `      if (found) out.push(found);`,
    `    }`,
    `    return out;`,
    `  }`,
    "",
    ...(destroys
      ? [
          `  async delete(id: ${idVar}): Promise<void> {`,
          `    const stream = and(eq(schema.${table}.streamType, "${streamType}"), eq(schema.${table}.streamId, id as string));`,
          // Two statements: the second reads afresh, so it also removes what an
          // append the lock waited for has added.
          `    await this.db.select({ version: schema.${table}.version }).from(schema.${table}).where(stream).for("update");`,
          `    await this.db.delete(schema.${table}).where(stream);`,
          `  }`,
          "",
        ]
      : []),
    // The unbounded list read: every stream of this aggregate, folded.
    `  async findAll(): Promise<${agg.name}[]> {`,
    ...bindCaller(listFilter),
    `    return ${listFilter ? `(await this._loadAll()).filter((x) => ${listFilter})` : "this._loadAll()"};`,
    `  }`,
    "",
    `  async save(aggregate: ${agg.name}): Promise<void> {`,
    ...attach,
    `    const pending = aggregate.pullEvents();`,
    ...(durable ? [`    let dispatchAfterCommit = pending;`] : []),
    ...(durable && tenancy ? [`    const origin = ${T.currentEventOrigin}();`] : []),
    `    if (pending.length > 0) {`,
    // Expected-version append (M-T6.98): continue from the version THIS handle
    // was folded to, not from a `max(version)` re-read here — a re-read lets a
    // handle loaded before another append commit a decision taken on its
    // stale fold.
    `      let version = aggregate._streamVersion;`,
    // A new stream is stamped with the principal's tenant (the capability's
    // `onCreate` stamp); every later append carries the loaded stream's tenant
    // forward — never the caller's.
    ...(tenancy
      ? [
          `      const meta = aggregate._streamVersion === 0`,
          `        ? ${stampInsertCall(agg, metaOf("aggregate"))}`,
          `        : ${metaOf("aggregate")};`,
          `      aggregate._adoptStreamTenant(meta);`,
        ]
      : []),
    `      const rows = pending.map((event) => ({`,
    `        streamType: "${streamType}",`,
    `        streamId: aggregate.id as string,`,
    `        version: ++version,`,
    `        type: event.type,`,
    `        data: eventToData(event),`,
    ...(tenancy ? [`        ...meta,`] : []),
    `      }));`,
    // The `(stream_id, version)` PK IS this stream's optimistic-concurrency
    // control: an append from a handle folded at a version some other append
    // has since moved past inserts a version that exists and loses with a
    // Postgres unique-violation (SQLSTATE 23505).  Map it to `ConcurrencyError` → 409 (the shared
    // `onError` arm), mirroring the `versioned` guarded write's stale-write
    // rejection.  The pg error's `.code` is read directly or off `.cause`:
    // drizzle wraps a failed query in a `DrizzleQueryError` whose `.cause` is
    // the driver error (the same two-place read the routes `onError` uses for
    // the `unique (...)` arm) — reading `.code` alone never matched, so a lost
    // append surfaced as a 500.
    `      try {`,
    ...(durable
      ? [
          // Transactional outbox: the stream rows and the durable events'
          // outbox rows commit in ONE transaction, so an appended event is
          // always also owed to the relay; only the rest dispatch after.
          `        await this.db.transaction(async (tx) => {`,
          ...headGuard("tx"),
          `          await tx.insert(schema.${table}).values(rows);`,
          `          dispatchAfterCommit = (await ${captureCall}) ?? pending;`,
          `        });`,
        ]
      : [...headGuard("this.db"), `        await this.db.insert(schema.${table}).values(rows);`]),
    `      } catch (err) {`,
    `        if (err && typeof err === "object" && ((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) === "23505") {`,
    `          throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
    `        }`,
    `        throw err;`,
    `      }`,
    `      aggregate._streamVersion = version;`,
    `    }`,
    `    ${renderHonoStoreLogCall("repositorySave", `aggregate: "${agg.name}", id: aggregate.id as string`)}`,
    ...(tenancy
      ? [
          // The events' origin is their STREAM's tenant (`eventTenantMetadataFor`):
          // the outbox capture and the CloudEvents envelope (`tenantid`) read
          // the ambient origin, so when the raising principal's tenant is not
          // the stream's the dispatch runs in the stream tenant's frame.  The
          // common case — same tenant — keeps the request's own frame.
          `    const dispatchAll = async (): Promise<void> => {`,
          `      for (const event of ${durable ? "dispatchAfterCommit" : "pending"}) {`,
          `        ${renderHonoStoreLogCall("eventDispatched", `event_type: event.type, aggregate: "${agg.name}", id: aggregate.id as string`)}`,
          `        await this.events.dispatch(event);`,
          `      }`,
          `    };`,
          ...(durable ? [] : [`    const origin = ${T.currentEventOrigin}();`]),
          `    if ((origin?.tenant ?? null) === aggregate.tenantId) {`,
          `      await dispatchAll();`,
          `    } else {`,
          `      await ${T.runInRowTenant}(aggregate.tenantId, dispatchAll);`,
          `    }`,
        ]
      : [
          `    for (const event of ${durable ? "dispatchAfterCommit" : "pending"}) {`,
          `      ${renderHonoStoreLogCall("eventDispatched", `event_type: event.type, aggregate: "${agg.name}", id: aggregate.id as string`)}`,
          `      await this.events.dispatch(event);`,
          `    }`,
        ]),
    `  }`,
    "",
    ...(tenancy
      ? [
          // A find whose `ignoring` drops the tenancy restriction passes its
          // own scope — `null` when it drops all of it (an explicit
          // `undefined` would re-trigger the default).
          `  private async _loadAll(${scoped ? `scope: ReturnType<typeof ${drizzleStreamScopeRef(agg)}> | null = ${streamScope} ?? null` : ""}): Promise<${agg.name}[]> {`,
          `    const rows = await this.db`,
          `      .select()`,
          `      .from(schema.${table})`,
          `      .where(and(eq(schema.${table}.streamType, "${streamType}")${scoped ? ", scope ?? undefined" : ""}))`,
          `      .orderBy(schema.${table}.streamId, schema.${table}.version);`,
          `    const byStream = new Map<string, { meta: ${tenantMetaType(tenancy.metadata)}; events: Events.DomainEvent[] }>();`,
          `    for (const r of rows) {`,
          `      const stream = byStream.get(r.streamId) ?? { meta: ${metaOf("r")}, events: [] };`,
          `      stream.events.push(rowToEvent({ type: r.type, data: r.data }));`,
          `      byStream.set(r.streamId, stream);`,
          `    }`,
          `    return [...byStream.entries()].map(([id, stream]) => {`,
          `      const inst = ${agg.name}._fromEvents(${idVar}(id), stream.events);`,
          `      inst._adoptStreamTenant(stream.meta);`,
          `      return inst;`,
          `    });`,
          `  }`,
        ]
      : [
          `  private async _loadAll(): Promise<${agg.name}[]> {`,
          `    const rows = await this.db`,
          `      .select()`,
          `      .from(schema.${table})`,
          `      .where(eq(schema.${table}.streamType, "${streamType}"))`,
          `      .orderBy(schema.${table}.streamId, schema.${table}.version);`,
          `    const byStream = new Map<string, Events.DomainEvent[]>();`,
          `    for (const r of rows) {`,
          `      const list = byStream.get(r.streamId) ?? [];`,
          `      list.push(rowToEvent({ type: r.type, data: r.data }));`,
          `      byStream.set(r.streamId, list);`,
          `    }`,
          `    return [...byStream.entries()].map(([id, evs]) => ${agg.name}._fromEvents(${idVar}(id), evs));`,
          `  }`,
        ]),
    "",
    ...findMethods.flatMap((m) => [m, ""]),
    ...runMethods.flatMap((m) => [m, ""]),
    ...(readsStream ? [...drizzleEventStreamMethod(agg.name, table, streamMasked), ""] : []),
    toWireMethod(agg, ctx),
    "",
    // `mask unless` response redaction — the routes call
    // `repo.toWireMasked(row, __maskUser)` for every masked aggregate,
    // event-sourced ones included: the mask applies to the FOLDED state's wire
    // projection, not to the stream (pairwise F2).
    ...(aggregateWireMasked(agg) ? [toWireMaskedMethod(agg, ctx.payloads), ""] : []),
    `}`,
    "",
    // Stream (de)serialisers — module-level switch over the event types
    // this aggregate folds.  `eventToData` strips the `type` tag and
    // serialises domain values to JSON; `rowToEvent` rebuilds the tagged,
    // domain-typed event the appliers consume.
    eventToDataFn(streamEvents, ctx),
    "",
    rowToEventFn(streamEvents, ctx),
  );

  // Import narrowing — mirror buildRepositoryFile / the document builder so
  // the header stays free of dead names (generated-code Biome gate).
  const bodyScan = blankTsLiterals(bodyStr);
  // The stream (de)serialisers spell the event fields' types too, so those
  // types count as references alongside the aggregate's own fields.
  const eventFieldTypes = streamEvents.flatMap((e) => e.fields.map((f) => f.type));
  const voOrEnumImports = [
    ...collectValueObjects(agg, ctx, eventFieldTypes),
    ...collectEnums(agg, ctx, eventFieldTypes),
  ];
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
  // `toWire` types its containment callbacks with the part classes.
  const domainImports = [agg.name, ...(agg.parts ?? []).map((p) => p.name)].join(", ");

  return lines(
    "// Auto-generated.  Do not edit by hand.",
    aggregateUsesMoneyDeep(agg, valueObjectPool(ctx)) && `import Decimal from "decimal.js";`,
    // Domain-side repository PORT this concrete implements (audit S7).
    repoPortImportSlot(),
    `import type { NodePgDatabase } from "drizzle-orm/node-postgres";`,
    `import { and, eq } from "drizzle-orm";`,
    tenancy && stampImportLine(agg, { update: false }),
    `import * as schema from "${barrel("schema")}";`,
    (repoUsesUser || streamMasked) && tsImportSlot(authModule("user-types")),
    `import { ${domainImports} } from "${aggregateModule(agg.name)}";`,
    voOrEnumImportLine,
    `import * as Ids from "${barrel("ids")}";`,
    `import type * as Events from "${barrel("events")}";`,
    // A principal-referencing WRITE scope binds the ambient accessor in the
    // `getById` command load — key the import off the emitted body (F2-ADP-5).
    authImportLine(bodyScan),
    tsImportSlot(NODE_MODULES.errors, { order: ["AggregateNotFoundError", "ConcurrencyError"] }),
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    `import { requestLog } from "${obsModule("als")}";`,
    "",
    `type ${DB} = ${TT.NodePgDatabase}<typeof schema>;`,
    "",
    bodyStr,
    "",
  );
}

/** The ambient principal accessor of a write scope / stream scope, imported
 *  when the emitted body calls it. */
function authImportLine(bodyScan: string): string | false {
  return (
    /\brequireCurrentUser\(/.test(bodyScan) &&
    `import { requireCurrentUser } from "${authModule("middleware")}";`
  );
}

// --- finds (in-memory over the folded streams) ----------------------------

function tenantMetaType(metadata: readonly StreamTenantMetadataField[]): string {
  return `{ ${metadata.map((m) => `${m.field}: string | null`).join("; ")} }`;
}

/** What a read passes `_loadAll` for the stream scope `scope`: nothing for the
 *  unbypassed scope (the parameter default), `null` when `ignoring` drops
 *  every restriction. */
function streamLoadArg(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  scope: string,
): string {
  if (scope === drizzleStreamScopeCall(agg, ctx)) return "";
  return scope === "undefined" ? "null" : scope;
}

function eventSourcedFindMethod(
  agg: EnrichedAggregateIR,
  find: FindIR,
  ctx: EnrichedBoundedContextIR,
  /** The find's stream-scope call when the stream is scoped. */
  scope?: string,
): string {
  const load = `await this._loadAll(${scope === undefined ? "" : streamLoadArg(agg, ctx, scope)})`;
  const usesUser = findUsesCurrentUser(find);
  const baseParams = find.params.map((p) => `${N.binding(p.name)}: ${renderTsType(p.type)}`);
  const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(", ");
  const pred = findPredicate(agg, find, ctx);
  const { bind, all } = streamFindRows(agg, ctx, find);
  const isArray = find.returnType.kind === "array";
  const isOptional = find.returnType.kind === "optional";
  const ret = isArray ? `${agg.name}[]` : isOptional ? `${agg.name} | null` : agg.name;
  const selector = isArray
    ? pred
      ? `${all}.filter(${pred})`
      : all
    : isOptional
      ? `${all}.find(${pred ?? "() => true"}) ?? null`
      : `${all}.find(${pred ?? "() => true"})!`;
  const rowsExpr = isArray ? "result.length" : "result == null ? 0 : 1";
  // `find … paged` — the route is built for the paged contract, so the
  // repository has to answer it (F2-CB-C1).  No queryable columns on a stream,
  // so the page is taken in-memory over the folded list, exactly as the
  // document shape (and java's event store) does.
  if (pagedReturn(find.returnType)) {
    const pagedParams = [...baseParams, ...PAGED_TAIL_PARAMS];
    const pagedAll = (usesUser ? [...pagedParams, `currentUser: ${TT.User}`] : pagedParams).join(
      ", ",
    );
    const L = inMemoryPagedLocals(find.params);
    return lines(
      `  async ${find.name}(${pagedAll}): Promise<${pagedReturnType(agg.name)}> {`,
      ...bind,
      `    const all = ${load};`,
      `    const ${L.matched} = ${pred ? `${all}.filter(${pred})` : all};`,
      ...inMemoryPagedTailLines(agg, L, find),
      `  }`,
    );
  }
  return lines(
    `  async ${find.name}(${params}): Promise<${ret}> {`,
    ...bind,
    `    const all = ${load};`,
    `    const result = ${selector};`,
    `    ${renderHonoStoreLogCall("findExecuted", `aggregate: "${agg.name}", find: "${find.name}", rows: ${rowsExpr}`)}`,
    `    return result;`,
    `  }`,
  );
}

// --- stream (de)serialisers -----------------------------------------------

export function eventToDataFn(events: EventIR[], ctx: EnrichedBoundedContextIR): string {
  const arms = events.flatMap((e) => {
    const entries = e.fields.map(
      (f) => `${f.name}: ${serializeField(f.type, `ev.${f.name}`, ctx)}`,
    );
    return [`    case ${JSON.stringify(e.name)}:`, `      return { ${entries.join(", ")} };`];
  });
  return lines(
    `function eventToData(ev: Events.DomainEvent): Record<string, unknown> {`,
    `  switch (ev.type) {`,
    ...arms,
    `    default:`,
    `      return {};`,
    `  }`,
    `}`,
  );
}

export function rowToEventFn(events: EventIR[], ctx: EnrichedBoundedContextIR): string {
  const arms = events.flatMap((e) => {
    const entries = [
      `type: ${JSON.stringify(e.name)}`,
      ...e.fields.map((f) => {
        const read = deserializeField(f.type, `d.${f.name}`, ctx);
        // A payload logged before the field existed reads its default.
        return f.default
          ? `${f.name}: d.${f.name} === undefined ? ${renderTsExpr(f.default, { thisName: "this" })} : ${read}`
          : `${f.name}: ${read}`;
      }),
    ];
    const dType = e.fields.map((f) => `${f.name}: ${docFieldType(f.type, ctx)}`).join("; ");
    return [
      `    case ${JSON.stringify(e.name)}: {`,
      `      const d = data as { ${dType} };`,
      `      return { ${entries.join(", ")} } as Events.${e.name};`,
      `    }`,
    ];
  });
  return lines(
    `function rowToEvent(row: { type: string; data: unknown }): Events.DomainEvent {`,
    `  const data = row.data;`,
    `  switch (row.type) {`,
    ...arms,
    `    default:`,
    `      throw new Error(\`unknown event type: \${row.type}\`);`,
    `  }`,
    `}`,
  );
}
