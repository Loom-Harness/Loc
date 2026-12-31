import {
  type StreamTenantMetadataField,
  streamTenancyFor,
} from "../../ir/enrich/stream-tenancy.js";
import { eventStreamReadAggregates } from "../../ir/plan/index.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EventIR,
  FindIR,
  RepositoryIR,
} from "../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import { tenantFieldName } from "../../ir/util/tenant-field.js";
import { declaredEvent, eventIdent } from "../../ir/util/view-names.js";
import { lines } from "../../util/code-builder.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { stampInsertCall } from "./emit/audit-stamp.js";
import {
  drizzleEventStreamMethod,
  eventStreamAsksCaller,
  recordsEvents,
} from "./event-stream-read.js";
import { foldedSizeCheck } from "./folded-size.js";
import { eventLogRunMethods } from "./in-memory-run.js";
import { markLoaded, removeMethod, saveOpening, storedRowType } from "./marked-rows.js";
import {
  inWork,
  OWN_CALLER,
  queryMember,
  raiseLine,
  WORK_USER,
  workMember,
} from "./open-repository.js";
import { pulledEvents } from "./raisable.js";
import { domainClass, renderModuleExpr, renderModuleType } from "./render-module-expr.js";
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
import { repositoryHeader } from "./repository-header.js";
import { implementedPorts } from "./repository-port-builder.js";
import { STAMP } from "./repository-save-builder.js";
import { admitStreamLines, type StreamProbes, stateRefHelpers } from "./state-ref-admission.js";
import { drizzleInTenant, tenantOfDelete } from "./stored-row.js";
import { bindCaller, streamFindRows, streamRowFilter } from "./stream-row-filter.js";
import { DB, T, TT } from "./ts-symbols.js";

/** Where `#query` goes once the class that may need it is rendered. */
const QUERY_SLOT = "  // #query";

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
// document repository uses; the aggregate's serializer reads the
// rehydrated domain instance's getters, so the wire contract matches the
// state-based and document paths.
// ---------------------------------------------------------------------------

export function buildEventSourcedRepositoryFile(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  _emitTrace = false,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  /** What the save checks before anything else (`attachCheckLines`). */
  attach: readonly string[] = [],
  /** The references its stored events hold, which the save checks. */
  refs: readonly StreamProbes[] = [],
): string {
  const idVar = `${TT.Ids}.${agg.name}Id`;
  // The single per-context event log (event-log-architecture.md); this
  // aggregate's stream is the subset tagged `stream_type = "<Agg>"`.
  const table = `${N.stem(ctx.name)}Events`;
  const streamType = agg.name;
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
  const headGuard: string[] = destroys
    ? [
        `          if (aggregate._streamVersion > 0) {`,
        `            const head = await tx.select({ version: ${T.schema}.${table}.version }).from(${T.schema}.${table}).where(${T.and}(${T.eq}(${T.schema}.${table}.streamType, "${streamType}"), ${T.eq}(${T.schema}.${table}.streamId, aggregate.id as string), ${T.eq}(${T.schema}.${table}.version, aggregate._streamVersion))).for("update");`,
        `            if (head.length === 0) throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
        `          }`,
      ]
    : [];
  const scoped = aggregateHasStreamScope(agg, ctx);
  // The restrictions that read the row's state, decided on the fold.
  const rowFilter = streamRowFilter(agg, ctx, "inst");
  const listFilter = streamRowFilter(agg, ctx, "x");
  const streamScope = drizzleStreamScopeCall(agg, ctx, undefined, OWN_CALLER);
  const metaOf = (row: string): string =>
    `{ ${(tenancy?.metadata ?? []).map((m) => `${m.field}: ${row}.${m.field}`).join(", ")} }`;
  const findMethods = (repo?.finds ?? []).map((find) =>
    eventSourcedFindMethod(
      agg,
      find,
      ctx,
      scoped ? drizzleStreamScopeCall(agg, ctx, find, OWN_CALLER) : undefined,
    ),
  );
  const runMethods = eventLogRunMethods(
    agg,
    ctx,
    (bypass) =>
      scoped ? streamLoadArg(agg, ctx, drizzleStreamScopeCall(agg, ctx, bypass, OWN_CALLER)) : "",
    WORK_USER,
  );
  // `Repo.events(id)` — one page of a row's stored events, when a handler of
  // the context reads this aggregate's stream.
  const readsStream = eventStreamReadAggregates(ctx).has(agg.name);
  const streamAsksCaller = readsStream && eventStreamAsksCaller(streamEvents, ctx);

  const folded = foldedSizeCheck(agg, ctx);
  const classStr = lines(
    `export class ${agg.name}Repository implements ${implementedPorts(agg.name)} {`,
    // Explicit field declarations + constructor assignments, not
    // parameter properties — see emit/value-objects.ts's renderValueObject.
    ...workMember(database),
    "",
    QUERY_SLOT,
    `  async findById(id: ${idVar}): Promise<${storedRowType(agg, ctx)} | null> {`,
    ...bindCaller(rowFilter, WORK_USER),
    `    const rows = await this.#query((__conn) => __conn`,
    `      .select()`,
    `      .from(${T.schema}.${table})`,
    `      .where(${T.and}(${T.eq}(${T.schema}.${table}.streamType, "${streamType}"), ${T.eq}(${T.schema}.${table}.streamId, id as string)${scoped ? `, ${streamScope}` : ""}))`,
    `      .orderBy(${T.schema}.${table}.version));`,
    `    ${renderHonoStoreLogCall("aggregateLoaded", `aggregate: "${agg.name}", id: id as string, found: rows.length > 0`)}`,
    `    if (rows.length === 0) return null;`,
    `    const inst = ${domainClass(agg)}._fromEvents(`,
    `      id,`,
    `      rows.map((r) => rowToEvent({ type: r.type, data: r.data })),`,
    `    );`,
    ...(tenancy ? [`    inst._adoptStreamTenant(${metaOf("rows[0]")});`] : []),
    `    return ${rowFilter ? `${rowFilter} ? (${markLoaded(agg, ctx, "inst")}) : null` : markLoaded(agg, ctx, "inst")};`,
    `  }`,
    "",
    // Command load — carries the write-scope check when the write scope is
    // narrower than the read scope (F2-ADP-5); a bare load otherwise.
    ...blobGetByIdLines(agg, ctx, idVar),
    "",
    `  async findManyByIds(ids: ${idVar}[]): Promise<${storedRowType(agg, ctx)}[]> {`,
    `    if (ids.length === 0) return [];`,
    `    const out: ${storedRowType(agg, ctx)}[] = [];`,
    `    for (const id of ids) {`,
    `      const found = await this.findById(id);`,
    `      if (found) out.push(found);`,
    `    }`,
    `    return out;`,
    `  }`,
    "",
    ...(destroys
      ? [
          `  async #delete(id: ${idVar}${tenantOfDelete(agg, ctx).param}): Promise<void> {`,
          `    const stream = ${T.and}(${T.eq}(${T.schema}.${table}.streamType, "${streamType}"), ${T.eq}(${T.schema}.${table}.streamId, id as string)${drizzleInTenant(
            agg,
            ctx,
            `${T.schema}.${table}`,
            "delete",
          )
            .map((c) => `, ${c}`)
            .join("")});`,
          // Two statements: the second reads afresh, so it also removes what an
          // append the lock waited for has added.
          ...inWork(DB, "    ", "", [
            `        await tx.select({ version: ${T.schema}.${table}.version }).from(${T.schema}.${table}).where(stream).for("update");`,
            `        await tx.delete(${T.schema}.${table}).where(stream);`,
          ]),
          `  }`,
          "",
        ]
      : []),
    // The unbounded list read: every stream of this aggregate, folded.
    `  async findAll(): Promise<${storedRowType(agg, ctx)}[]> {`,
    ...bindCaller(listFilter, WORK_USER),
    `    return ${listFilter ? `(await this._loadAll()).filter((x) => ${listFilter})` : "this._loadAll()"};`,
    `  }`,
    "",
    saveOpening(agg, ctx, "", false),
    ...attach,
    `    const pending = ${pulledEvents(agg, "aggregate")};`,
    `    if (pending.length > 0) {`,
    ...folded.call.map((l) => `      ${l}`),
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
          `        ? ${stampInsertCall(agg, metaOf("aggregate"), STAMP)}`,
          `        : ${metaOf("aggregate")};`,
          `      aggregate._adoptStreamTenant(meta);`,
        ]
      : []),
    `      const rows = pending.map((event) => ({`,
    `        streamType: "${streamType}",`,
    `        streamId: aggregate.id as string,`,
    `        version: ++version,`,
    `        type: ${streamTypeOf(streamEvents)},`,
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
    // Only the append can lose that race.  A listener of the events, which run once the
    // transaction has committed, may raise the same SQLSTATE for a row of its own.
    ...inWork(
      DB,
      "      ",
      "",
      [
        ...headGuard,
        ...admitStreamLines(agg, ctx, refs, {
          pending: "pending",
          load: `(await tx.select({ type: ${T.schema}.${table}.type, data: ${T.schema}.${table}.data }).from(${T.schema}.${table}).where(${T.and}(${T.eq}(${T.schema}.${table}.streamType, "${streamType}"), ${T.eq}(${T.schema}.${table}.streamId, aggregate.id as string)))).map(rowToEvent)`,
          pad: "          ",
        }),
        `          try {`,
        `            await tx.insert(${T.schema}.${table}).values(rows);`,
        `          } catch (err) {`,
        `            if (${T.sqlState}(err) === "23505") {`,
        `              throw new ${T.ConcurrencyError}("${agg.name}", aggregate.id as string);`,
        `            }`,
        `            throw err;`,
        `          }`,
      ],
      [
        `        ${raiseLine(agg, tenancy ? `aggregate.${tenantFieldName(agg)}` : undefined, "pending", "aggregate.id as string")}`,
      ],
    ),
    `      aggregate._streamVersion = version;`,
    `    }`,
    `    ${renderHonoStoreLogCall("repositorySave", `aggregate: "${agg.name}", id: aggregate.id as string`)}`,
    `  }`,
    "",
    ...(tenancy
      ? [
          // A find whose `ignoring` drops the tenancy restriction passes its
          // own scope — `null` when it drops all of it (an explicit
          // `undefined` would re-trigger the default).
          `  private async _loadAll(${scoped ? `scope: ReturnType<typeof ${drizzleStreamScopeRef(agg)}> | null = ${streamScope} ?? null` : ""}): Promise<${storedRowType(agg, ctx)}[]> {`,
          `    const rows = await this.#query((__conn) => __conn`,
          `      .select()`,
          `      .from(${T.schema}.${table})`,
          `      .where(${T.and}(${T.eq}(${T.schema}.${table}.streamType, "${streamType}")${scoped ? ", scope ?? undefined" : ""}))`,
          `      .orderBy(${T.schema}.${table}.streamId, ${T.schema}.${table}.version));`,
          `    const byStream = new Map<string, { meta: ${tenantMetaType(tenancy.metadata)}; events: ${TT.Events}.DomainEvent[] }>();`,
          `    for (const r of rows) {`,
          `      const stream = byStream.get(r.streamId) ?? { meta: ${metaOf("r")}, events: [] };`,
          `      stream.events.push(rowToEvent({ type: r.type, data: r.data }));`,
          `      byStream.set(r.streamId, stream);`,
          `    }`,
          `    return [...byStream.entries()].map(([id, stream]) => {`,
          `      const inst = ${domainClass(agg)}._fromEvents(${idVar}(id), stream.events);`,
          `      inst._adoptStreamTenant(stream.meta);`,
          `      return ${markLoaded(agg, ctx, "inst")};`,
          `    });`,
          `  }`,
        ]
      : [
          `  private async _loadAll(): Promise<${storedRowType(agg, ctx)}[]> {`,
          `    const rows = await this.#query((__conn) => __conn`,
          `      .select()`,
          `      .from(${T.schema}.${table})`,
          `      .where(${T.eq}(${T.schema}.${table}.streamType, "${streamType}"))`,
          `      .orderBy(${T.schema}.${table}.streamId, ${T.schema}.${table}.version));`,
          `    const byStream = new Map<string, ${TT.Events}.DomainEvent[]>();`,
          `    for (const r of rows) {`,
          `      const list = byStream.get(r.streamId) ?? [];`,
          `      list.push(rowToEvent({ type: r.type, data: r.data }));`,
          `      byStream.set(r.streamId, list);`,
          `    }`,
          `    return [...byStream.entries()].map(([id, evs]) => ${markLoaded(agg, ctx, `${domainClass(agg)}._fromEvents(${idVar}(id), evs)`)});`,
          `  }`,
        ]),
    "",
    removeMethod(agg, ctx),
    "",
    ...findMethods.flatMap((m) => [m, ""]),
    ...runMethods.flatMap((m) => [m, ""]),
    ...(readsStream
      ? [
          ...drizzleEventStreamMethod(agg.name, table, streamAsksCaller, recordsEvents(agg, ctx)),
          "",
        ]
      : []),
    `}`,
    "",
    ...folded.functions,
    // Stream (de)serialisers — module-level switch over the event types
    // this aggregate folds.  `eventToData` strips the `type` tag and
    // serialises domain values to JSON; `rowToEvent` rebuilds the tagged,
    // domain-typed event the appliers consume.
    eventToDataFn(streamEvents, ctx),
    "",
    rowToEventFn(streamEvents, ctx),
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
    ...stateRefHelpers(
      refs.flatMap((r) => r.probes),
      false,
    ),
    `type ${DB} = ${TT.NodePgDatabase}<typeof ${T.schema}>;`,
    "",
    bodyStr,
    "",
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
  if (scope === drizzleStreamScopeCall(agg, ctx, undefined, OWN_CALLER)) return "";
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
  const baseParams = find.params.map((p) => `${N.binding(p.name)}: ${renderModuleType(p.type)}`);
  const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(", ");
  const pred = findPredicate(agg, find, ctx);
  const { bind, all } = streamFindRows(agg, ctx, find, WORK_USER);
  const isArray = find.returnType.kind === "array";
  const isOptional = find.returnType.kind === "optional";
  const stored = storedRowType(agg, ctx);
  const ret = isArray ? `${stored}[]` : isOptional ? `${stored} | null` : stored;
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
      `  async ${find.name}(${pagedAll}): Promise<${pagedReturnType(storedRowType(agg, ctx))}> {`,
      ...bind,
      `    const all = ${load};`,
      `    const ${L.matched} = ${pred ? `${all}.filter(${pred})` : all};`,
      ...inMemoryPagedTailLines(agg, storedRowType(agg, ctx), L, find),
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

/** The stream row's \`type\` of the raised \`event\`: a stream is one context's, so it keeps the
 *  declared name where the deployable tells the event apart by its context. */
export const streamTypeOf = (events: readonly { readonly name: string }[]): string =>
  events.some((e) => declaredEvent(e.name) !== e.name)
    ? `event.type.slice(event.type.lastIndexOf(".") + 1)`
    : "event.type";

export function eventToDataFn(events: EventIR[], ctx: EnrichedBoundedContextIR): string {
  const arms = events.flatMap((e) => {
    const entries = e.fields.map(
      (f) => `${f.name}: ${serializeField(f.type, `ev.${f.name}`, ctx)}`,
    );
    return [`    case ${JSON.stringify(e.name)}:`, `      return { ${entries.join(", ")} };`];
  });
  return lines(
    `function eventToData(ev: ${TT.Events}.DomainEvent): Record<string, unknown> {`,
    `  switch (ev.type) {`,
    ...arms,
    `    default:`,
    `      return {};`,
    `  }`,
    `}`,
  );
}

export function rowToEventFn(
  events: EventIR[],
  ctx: EnrichedBoundedContextIR,
  name = "rowToEvent",
): string {
  const arms = events.flatMap((e) => {
    const entries = [
      `type: ${JSON.stringify(e.name)}`,
      ...e.fields.map((f) => {
        const read = deserializeField(f.type, `d.${f.name}`, ctx);
        // A payload logged before the field existed reads its default.
        return f.default
          ? `${f.name}: d.${f.name} === undefined ? ${renderModuleExpr(f.default, { thisName: "this" })} : ${read}`
          : `${f.name}: ${read}`;
      }),
    ];
    const dType = e.fields.map((f) => `${f.name}: ${docFieldType(f.type, ctx)}`).join("; ");
    return [
      `    case ${JSON.stringify(declaredEvent(e.name))}: {`,
      `      const d = data as { ${dType} };`,
      `      return { ${entries.join(", ")} } as ${TT.Events}.${eventIdent(e.name)};`,
      `    }`,
    ];
  });
  return lines(
    `function ${name}(row: { type: string; data: unknown }): ${TT.Events}.DomainEvent {`,
    `  const data = row.data;`,
    `  switch (row.type) {`,
    ...arms,
    `    default:`,
    `      throw new Error(\`unknown event type: \${row.type}\`);`,
    `  }`,
    `}`,
  );
}
