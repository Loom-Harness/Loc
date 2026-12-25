// -------------------------------------------------------------------------
// Event-sourced-shape repository (append-only event stream, folded
// state).  Split out of mikroorm.ts by packet 2.6 (wave-2) — mechanical
// move, no logic change.
// -------------------------------------------------------------------------

import { eventStreamReadAggregates, hasDurableEvents } from "../../../ir/plan/index.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EventIR,
  RepositoryIR,
} from "../../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { lines } from "../../../util/code-builder.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { ref } from "../../_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { eventStreamMasked, mikroEventStreamMethod } from "../event-stream-read.js";
import { eventLogRunMethods } from "../in-memory-run.js";
import { aggregateModule, authModule, barrel, NODE_MODULES, obsModule } from "../layout.js";
import { ownHandle } from "../own-handle.js";
import { synthProjectionFinds } from "../projection-finds.js";
import { renderTsType } from "../render-expr.js";
import {
  deserializeField,
  docFieldType,
  findPredicate,
  inMemoryPagedLocals,
  inMemoryPagedTailLines,
  PAGED_TAIL_PARAMS,
  pagedReturnType,
  serializeField,
} from "../repository-document-builder.js";
import { repoPortImportSlot, repoPortRef } from "../repository-port-builder.js";
import { toWireMaskedMethod, toWireMethod } from "../repository-wire-builder.js";
import { bindCaller, streamFindRows, streamRowFilter } from "../stream-row-filter.js";
import { refsTsSymbol, T, TT } from "../ts-symbols.js";
import { eventRowClassOf } from "./mikroorm-entities.js";
import { mikroBlobGetByIdLines } from "./mikroorm-filter.js";
import { rowRef, usesRawFragment } from "./mikroorm-shared.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// Event-sourced (`persistedAs: eventLog`) MikroORM repository (appliers,
// MikroORM edition).  The Hono domain fold (`_apply` / `_fromEvents`) + CQRS
// are persistence-agnostic and reused; this is the EntityManager version of
// the event store — read the `<agg>_events` stream ordered by version and fold
// via `_fromEvents`; append `pullEvents()` with gap-free versions; finds load
// every stream + fold in-memory.  Payloads round-trip through the document
// builder's field (de)serialisers.
// ---------------------------------------------------------------------------

export function renderMikroEventSourcedRepository(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  /** The deployable delivers an event of this context through the outbox
   *  (`raisesDurableEvents`); absent → the context's own durable channels. */
  durableOverride?: boolean,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  /** What the save checks before anything else (`attachCheckLines`). */
  attach: readonly string[] = [],
): string {
  const eventRow = rowRef(eventRowClassOf(ctx.name));
  // With a durable channel in the context, the append and the outbox capture
  // share one transaction.
  const durable = durableOverride ?? hasDurableEvents(ctx);
  // This aggregate's slice of the shared per-context event log — discriminated
  // by `stream_type = "<Agg>"` (mirrors the Drizzle ES repo).
  const streamType = agg.name;
  // The drizzle store's twin: `destroy` removes the stream, and an append from a
  // handle folded before the delete is refused.
  const destroys = !!canonicalDestroy(agg);
  const headGuard = (em: string): string[] =>
    destroys
      ? [
          "          if (aggregate._streamVersion > 0) {",
          `            const head = await ${em}.find(${eventRow}, { streamType: "${streamType}", streamId, version: aggregate._streamVersion }, { lockMode: ${ref(tsNamed("@mikro-orm/core", "LockMode"))}.PESSIMISTIC_WRITE });`,
          `            if (head.length === 0) throw new ${T.ConcurrencyError}("${agg.name}", streamId);`,
          "          }",
        ]
      : [];
  const streamEvents: EventIR[] = (agg.appliers ?? [])
    .map((ap) => ctx.events.find((e) => e.name === ap.event))
    .filter((e): e is EventIR => e != null);

  // The restrictions that read the row's state, decided on the fold.
  const rowFilter = streamRowFilter(agg, ctx, "inst");
  const listFilter = streamRowFilter(agg, ctx, "x");

  const eventToDataArms = streamEvents.flatMap((e) => {
    const entries = e.fields.map(
      (f) => `${f.name}: ${serializeField(f.type, `ev.${f.name}`, ctx)}`,
    );
    return [`    case ${JSON.stringify(e.name)}:`, `      return { ${entries.join(", ")} };`];
  });
  const rowToEventArms = streamEvents.flatMap((e) => {
    const entries = [
      `type: ${JSON.stringify(e.name)}`,
      ...e.fields.map((f) => `${f.name}: ${deserializeField(f.type, `d.${f.name}`, ctx)}`),
    ];
    const dType = e.fields.map((f) => `${f.name}: ${docFieldType(f.type, ctx)}`).join("; ");
    return [
      `    case ${JSON.stringify(e.name)}: {`,
      `      const d = data as { ${dType} };`,
      `      return { ${entries.join(", ")} } as Events.${e.name};`,
      "    }",
    ];
  });

  const findMethods = [...(repo?.finds ?? []), ...synthProjectionFinds(agg.name, ctx)].map(
    (find) => {
      const usesUser = findUsesCurrentUser(find);
      const baseParams = find.params.map((p) => `${N.binding(p.name)}: ${renderTsType(p.type)}`);
      const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(
        ", ",
      );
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
      // `find … paged` over a stream — same in-memory page as the document blob
      // above and as the drizzle event-sourced repository (F2-CB-C1).
      if (pagedReturn(find.returnType)) {
        const pagedParams = [...baseParams, ...PAGED_TAIL_PARAMS];
        const pagedAll = (
          usesUser ? [...pagedParams, `currentUser: ${TT.User}`] : pagedParams
        ).join(", ");
        const L = inMemoryPagedLocals(find.params);
        return lines(
          `  async ${find.name}(${pagedAll}): Promise<${pagedReturnType(agg.name)}> {`,
          ...bind,
          "    const all = await this._loadAll();",
          `    const ${L.matched} = ${pred ? `${all}.filter(${pred})` : all};`,
          ...inMemoryPagedTailLines(agg, L, find),
          "  }",
        );
      }
      return lines(
        `  async ${find.name}(${params}): Promise<${ret}> {`,
        ...bind,
        "    const all = await this._loadAll();",
        `    return ${selector};`,
        "  }",
      );
    },
  );

  // A find that threads `currentUser`, OR a `mask unless` field — whose
  // `toWireMasked(root, currentUser: User | null)` names `User` in its
  // signature — needs the `User` import.  The `aggregateWireMasked` half was
  // missing on every MikroORM repository variant while all four emitted
  // `toWireMaskedMethod`, so `mask unless` under `persistence: mikroorm`
  // produced TS2304 "Cannot find name 'User'" (M-T9.29, finding F3).  The
  // relational drizzle builder has always spelled the rule this way —
  // `typescript/repository-builder.ts`.
  const repoUsesUser = (repo?.finds ?? []).some(findUsesCurrentUser) || aggregateWireMasked(agg);

  // `Repo.events(id)` — one page of a row's stored events, when a handler of
  // the context reads this aggregate's stream.
  const readsStream = eventStreamReadAggregates(ctx).has(agg.name);
  const streamMasked = readsStream && eventStreamMasked(streamEvents);
  const body = lines(
    `export class ${agg.name}Repository implements ${repoPortRef(agg.name)} {`,
    // Explicit field declarations + constructor assignments, not
    // parameter properties — see emit/value-objects.ts's renderValueObject.
    `  private readonly em: ${TT.EntityManager};`,
    `  private readonly events: ${TT.DomainEventDispatcher};`,
    "  constructor(",
    `    em: ${TT.EntityManager},`,
    `    events: ${TT.DomainEventDispatcher},`,
    "  ) {",
    `    this.em = ${ownHandle(database, "em")};`,
    "    this.events = events;",
    "  }",
    "",
    `  async findById(id: ${TT.Ids}.${agg.name}Id): Promise<${agg.name} | null> {`,
    ...bindCaller(rowFilter),
    "    const em = this.em.fork({ keepTransactionContext: true });",
    `    const rows = await em.find(${eventRow}, { streamType: "${streamType}", streamId: id as string }, { orderBy: { version: "ASC" } });`,
    "    if (rows.length === 0) return null;",
    `    ${rowFilter ? "const inst =" : "return"} ${agg.name}._fromEvents(`,
    "      id,",
    "      rows.map((r) => rowToEvent({ type: r.type, data: r.data })),",
    "    );",
    ...(rowFilter ? [`    return ${rowFilter} ? inst : null;`] : []),
    "  }",
    "",
    ...mikroBlobGetByIdLines(agg, `${TT.Ids}.${agg.name}Id`),
    "",
    `  async findManyByIds(ids: ${TT.Ids}.${agg.name}Id[]): Promise<${agg.name}[]> {`,
    "    if (ids.length === 0) return [];",
    `    const out: ${agg.name}[] = [];`,
    "    for (const id of ids) {",
    "      const found = await this.findById(id);",
    "      if (found) out.push(found);",
    "    }",
    "    return out;",
    "  }",
    "",
    // The unbounded list read: every stream of this aggregate, folded.
    `  async findAll(): Promise<${agg.name}[]> {`,
    ...bindCaller(listFilter),
    `    return ${listFilter ? `(await this._loadAll()).filter((x) => ${listFilter})` : "this._loadAll()"};`,
    "  }",
    "",
    `  async save(aggregate: ${agg.name}): Promise<void> {`,
    ...attach,
    "    const em = this.em.fork({ keepTransactionContext: true });",
    "    const pending = aggregate.pullEvents();",
    ...(durable ? ["    let dispatchAfterCommit = pending;"] : []),
    "    if (pending.length > 0) {",
    "      const streamId = aggregate.id as string;",
    // Expected-version append (M-T6.98) — continue from the version THIS
    // handle was folded to (the drizzle store's twin, see
    // repository-eventsourced-builder.ts).
    "      let version = aggregate._streamVersion;",
    ...(durable || destroys ? [`      const rows: ${eventRow}[] = [];`] : []),
    "      for (const event of pending) {",
    "        version++;",
    `        const r = new ${eventRow}();`,
    `        r.streamType = "${streamType}";`,
    "        r.streamId = streamId;",
    "        r.version = version;",
    "        r.type = event.type;",
    "        r.data = eventToData(event);",
    "        r.occurredAt = new Date();",
    durable || destroys ? "        rows.push(r);" : "        em.persist(r);",
    "      }",
    // A stale handle's append re-inserts a version that exists: the
    // `(stream_type, stream_id, version)` key rejects it (SQLSTATE 23505, which
    // MikroORM's DriverException copies onto `.code`) — the RS-40 409.
    "      try {",
    ...(destroys && !durable
      ? [
          "        await em.transactional(async (tx) => {",
          ...headGuard("tx"),
          "          for (const r of rows) tx.persist(r);",
          "        });",
        ]
      : []),
    ...(durable
      ? [
          // Transactional outbox: the stream rows and the durable events'
          // outbox rows commit in ONE transaction; only the rest dispatch
          // after it.
          "        await em.transactional(async (tx) => {",
          ...headGuard("tx"),
          "          for (const r of rows) tx.persist(r);",
          "          await tx.flush();",
          "          dispatchAfterCommit = (await this.events.recordDurable?.(pending, tx)) ?? pending;",
          "        });",
        ]
      : destroys
        ? []
        : ["        await em.flush();"]),
    "      } catch (err) {",
    '        if (err && typeof err === "object" && ((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) === "23505") {',
    `          throw new ${T.ConcurrencyError}("${agg.name}", streamId);`,
    "        }",
    "        throw err;",
    "      }",
    "      aggregate._streamVersion = version;",
    "    }",
    '    requestLog().debug({ event: "repository_save", aggregate: ' +
      JSON.stringify(agg.name) +
      ", id: aggregate.id as string });",
    `    for (const event of ${durable ? "dispatchAfterCommit" : "pending"}) {`,
    '      requestLog().info({ event: "event_dispatched", event_type: event.type, aggregate: ' +
      JSON.stringify(agg.name) +
      ", id: aggregate.id as string });",
    "      await this.events.dispatch(event);",
    "    }",
    "  }",
    "",
    ...(destroys
      ? [
          `  async delete(id: ${TT.Ids}.${agg.name}Id): Promise<void> {`,
          "    const em = this.em.fork({ keepTransactionContext: true });",
          `    const stream = { streamType: "${streamType}", streamId: id as string };`,
          "    await em.transactional(async (tx) => {",
          // Two statements: the delete reads afresh, so it also removes what an
          // append the lock waited for has added.
          `      await tx.find(${eventRow}, stream, { lockMode: ${ref(tsNamed("@mikro-orm/core", "LockMode"))}.PESSIMISTIC_WRITE });`,
          `      await tx.nativeDelete(${eventRow}, stream);`,
          "    });",
          "  }",
          "",
        ]
      : []),
    `  private async _loadAll(): Promise<${agg.name}[]> {`,
    "    const em = this.em.fork({ keepTransactionContext: true });",
    `    const rows = await em.find(${eventRow}, { streamType: "${streamType}" }, { orderBy: { streamId: "ASC", version: "ASC" } });`,
    "    const byStream = new Map<string, Events.DomainEvent[]>();",
    "    for (const r of rows) {",
    "      const list = byStream.get(r.streamId) ?? [];",
    "      list.push(rowToEvent({ type: r.type, data: r.data }));",
    "      byStream.set(r.streamId, list);",
    "    }",
    `    return [...byStream.entries()].map(([id, evs]) => ${agg.name}._fromEvents(${T.Ids}.${agg.name}Id(id), evs));`,
    "  }",
    ...findMethods.flatMap((m) => ["", m]),
    ...eventLogRunMethods(agg, ctx).flatMap((m) => ["", m]),
    ...(readsStream ? ["", ...mikroEventStreamMethod(agg.name, eventRow, streamMasked)] : []),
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
    "}",
    "",
    "function eventToData(ev: Events.DomainEvent): Record<string, unknown> {",
    "  switch (ev.type) {",
    ...eventToDataArms,
    "    default:",
    "      return {};",
    "  }",
    "}",
    "",
    "function rowToEvent(row: { type: string; data: unknown }): Events.DomainEvent {",
    "  const data = row.data;",
    "  switch (row.type) {",
    ...rowToEventArms,
    "    default:",
    "      throw new Error(`unknown event type: ${row.type}`);",
    "  }",
    "}",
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
      // Domain-side repository PORT this concrete implements (audit S7).
      repoPortImportSlot(),
      usesPrincipal && `import { requireCurrentUser } from "${authModule("middleware")}";`,
      usesRaw && `import { raw } from "@mikro-orm/core";`,
      tsImportSlot("@mikro-orm/core"),
      tsImportSlot(barrel("entities")),
      // The aggregate root + any contained entity parts (folded in-memory from
      // the stream) — `toWire` projects the part shapes, so their classes must
      // be in scope even though the ES store never touches a child table.
      `import { ${[agg.name, ...(agg.parts ?? []).map((p) => p.name)].join(", ")} } from "${aggregateModule(agg.name)}";`,
      voImportLine,
      `import * as Ids from "${barrel("ids")}";`,
      `import type * as Events from "${barrel("events")}";`,
      tsImportSlot(NODE_MODULES.errors, { order: ["AggregateNotFoundError", "ConcurrencyError"] }),
      `import type { DomainEventDispatcher } from "${barrel("events")}";`,
      (repoUsesUser || streamMasked) && tsImportSlot(authModule("user-types")),
      `import { requestLog } from "${obsModule("als")}";`,
      "",
      body,
      "",
    ) + "\n"
  );
}
