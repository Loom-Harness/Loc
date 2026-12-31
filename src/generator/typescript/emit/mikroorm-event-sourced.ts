// -------------------------------------------------------------------------
// Event-sourced-shape repository (append-only event stream, folded
// state).  Split out of mikroorm.ts by packet 2.6 (wave-2) — mechanical
// move, no logic change.
// -------------------------------------------------------------------------

import { eventStreamReadAggregates } from "../../../ir/plan/index.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EventIR,
  RepositoryIR,
} from "../../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import { declaredEvent, eventIdent } from "../../../ir/util/view-names.js";
import { lines } from "../../../util/code-builder.js";
import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { eventStreamAsksCaller, mikroEventStreamMethod } from "../event-stream-read.js";
import { foldedSizeCheck } from "../folded-size.js";
import { eventLogRunMethods } from "../in-memory-run.js";
import { markLoaded, removeMethod, saveOpening, storedRowType } from "../marked-rows.js";
import { synthProjectionFinds } from "../projection-finds.js";
import { domainClass, renderModuleType } from "../render-module-expr.js";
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
import { streamTypeOf } from "../repository-eventsourced-builder.js";
import { repositoryHeader } from "../repository-header.js";
import { implementedPorts } from "../repository-port-builder.js";
import { admitStreamLines, type StreamProbes, stateRefHelpers } from "../state-ref-admission.js";
import { mikroInTenant, tenantOfDelete } from "../stored-row.js";
import { bindCaller, streamFindRows, streamRowFilter } from "../stream-row-filter.js";
import { T, TT } from "../ts-symbols.js";
import { eventRowClassOf } from "./mikroorm-entities.js";
import { mikroBlobGetByIdLines } from "./mikroorm-filter.js";
import { rowRef } from "./mikroorm-shared.js";
import {
  indented,
  mikroWorkMembers,
  pendingEventsLine,
  saveTransactionLines,
  WORK_USER,
} from "./mikroorm-work.js";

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
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  /** What the save checks before anything else (`attachCheckLines`). */
  attach: readonly string[] = [],
  /** The references its stored events hold, which the save checks. */
  refs: readonly StreamProbes[] = [],
): string {
  const eventRow = rowRef(eventRowClassOf(ctx.name));
  // This aggregate's slice of the shared per-context event log — discriminated
  // by `stream_type = "<Agg>"` (mirrors the Drizzle ES repo).
  const streamType = agg.name;
  // The drizzle store's twin: `destroy` removes the stream, and an append from a
  // handle folded before the delete is refused.
  const destroys = !!canonicalDestroy(agg);
  const headGuard: string[] = destroys
    ? [
        "    if (aggregate._streamVersion > 0) {",
        `      const head = await em.find(${eventRow}, { streamType: "${streamType}", streamId, version: aggregate._streamVersion }, { lockMode: ${ref(tsNamed("@mikro-orm/core", "LockMode"))}.PESSIMISTIC_WRITE });`,
        `      if (head.length === 0) throw new ${T.ConcurrencyError}("${agg.name}", streamId);`,
        "    }",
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
      `    case ${JSON.stringify(declaredEvent(e.name))}: {`,
      `      const d = data as { ${dType} };`,
      `      return { ${entries.join(", ")} } as ${TT.Events}.${eventIdent(e.name)};`,
      "    }",
    ];
  });

  const findMethods = [...(repo?.finds ?? []), ...synthProjectionFinds(agg.name, ctx)].map(
    (find) => {
      const usesUser = findUsesCurrentUser(find);
      const baseParams = find.params.map(
        (p) => `${N.binding(p.name)}: ${renderModuleType(p.type)}`,
      );
      const params = (usesUser ? [...baseParams, `currentUser: ${TT.User}`] : baseParams).join(
        ", ",
      );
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
      // `find … paged` over a stream — same in-memory page as the document blob
      // above and as the drizzle event-sourced repository (F2-CB-C1).
      if (pagedReturn(find.returnType)) {
        const pagedParams = [...baseParams, ...PAGED_TAIL_PARAMS];
        const pagedAll = (
          usesUser ? [...pagedParams, `currentUser: ${TT.User}`] : pagedParams
        ).join(", ");
        const L = inMemoryPagedLocals(find.params);
        return lines(
          `  async ${find.name}(${pagedAll}): Promise<${pagedReturnType(storedRowType(agg, ctx))}> {`,
          ...bind,
          "    const all = await this._loadAll();",
          `    const ${L.matched} = ${pred ? `${all}.filter(${pred})` : all};`,
          ...inMemoryPagedTailLines(agg, storedRowType(agg, ctx), L, find),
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

  // `Repo.events(id)` — one page of a row's stored events, when a handler of
  // the context reads this aggregate's stream.
  const readsStream = eventStreamReadAggregates(ctx).has(agg.name);
  const streamAsksCaller = readsStream && eventStreamAsksCaller(streamEvents, ctx);
  const folded = foldedSizeCheck(agg, ctx);
  const body = lines(
    `export class ${agg.name}Repository implements ${implementedPorts(agg.name)} {`,
    ...mikroWorkMembers(database),
    "",
    `  async findById(id: ${TT.Ids}.${agg.name}Id): Promise<${storedRowType(agg, ctx)} | null> {`,
    ...bindCaller(rowFilter, WORK_USER),
    `    const rows = await this.#query((em) => em.find(${eventRow}, { streamType: "${streamType}", streamId: id as string }, { orderBy: { version: "ASC" } }));`,
    "    if (rows.length === 0) return null;",
    `    const inst = ${domainClass(agg)}._fromEvents(`,
    "      id,",
    "      rows.map((r) => rowToEvent({ type: r.type, data: r.data })),",
    "    );",
    `    return ${rowFilter ? `${rowFilter} ? (${markLoaded(agg, ctx, "inst")}) : null` : markLoaded(agg, ctx, "inst")};`,
    "  }",
    "",
    ...mikroBlobGetByIdLines(agg, ctx, `${TT.Ids}.${agg.name}Id`),
    "",
    `  async findManyByIds(ids: ${TT.Ids}.${agg.name}Id[]): Promise<${storedRowType(agg, ctx)}[]> {`,
    "    if (ids.length === 0) return [];",
    `    const out: ${storedRowType(agg, ctx)}[] = [];`,
    "    for (const id of ids) {",
    "      const found = await this.findById(id);",
    "      if (found) out.push(found);",
    "    }",
    "    return out;",
    "  }",
    "",
    // The unbounded list read: every stream of this aggregate, folded.
    `  async findAll(): Promise<${storedRowType(agg, ctx)}[]> {`,
    ...bindCaller(listFilter, WORK_USER),
    `    return ${listFilter ? `(await this._loadAll()).filter((x) => ${listFilter})` : "this._loadAll()"};`,
    "  }",
    "",
    saveOpening(agg, ctx, "", false),
    ...attach,
    pendingEventsLine(agg),
    "    if (pendingEvents.length > 0) {",
    ...folded.call.map((l) => `      ${l}`),
    "      const streamId = aggregate.id as string;",
    // Expected-version append (M-T6.98) — continue from the version THIS
    // handle was folded to (the drizzle store's twin, see
    // repository-eventsourced-builder.ts).
    "      let version = aggregate._streamVersion;",
    ...indented(
      saveTransactionLines(agg, [
        ...headGuard,
        ...admitStreamLines(agg, ctx, refs, {
          pending: "pendingEvents",
          load: `(await em.find(${eventRow}, { streamType: "${streamType}", streamId })).map(rowToEvent)`,
          pad: "    ",
        }),
        "    for (const event of pendingEvents) {",
        "      version++;",
        `      const r = new ${eventRow}();`,
        `      r.streamType = "${streamType}";`,
        "      r.streamId = streamId;",
        "      r.version = version;",
        `      r.type = ${streamTypeOf(streamEvents)};`,
        "      r.data = eventToData(event);",
        "      r.occurredAt = new Date();",
        "      em.persist(r);",
        "    }",
        // A stale handle's append re-inserts a version that exists: the
        // `(stream_type, stream_id, version)` key rejects it (SQLSTATE 23505, which
        // MikroORM's DriverException copies onto `.code`) — the RS-40 409.  Caught
        // around the append alone: a listener's own refusal is not this one.
        "    try {",
        "      await em.flush();",
        "    } catch (err) {",
        `      if (${T.sqlState}(err) === "23505") {`,
        `        throw new ${T.ConcurrencyError}("${agg.name}", streamId);`,
        "      }",
        "      throw err;",
        "    }",
      ]),
    ),
    "      aggregate._streamVersion = version;",
    "    }",
    `    ${T.requestLog}().debug({ event: "repository_save", aggregate: ` +
      JSON.stringify(agg.name) +
      ", id: aggregate.id as string });",
    "  }",
    "",
    ...(destroys
      ? [
          `  async #delete(id: ${TT.Ids}.${agg.name}Id${tenantOfDelete(agg, ctx).param}): Promise<void> {`,
          `    const stream = { streamType: "${streamType}", ${["streamId: id as string", ...mikroInTenant(agg, ctx, "delete")].join(", ")} };`,
          "    await this.#work.join((work) =>",
          "      this.#query(async (em) => {",
          // Two statements: the delete reads afresh, so it also removes what an
          // append the lock waited for has added.
          `        await em.find(${eventRow}, stream, { lockMode: ${ref(tsNamed("@mikro-orm/core", "LockMode"))}.PESSIMISTIC_WRITE });`,
          `        await em.nativeDelete(${eventRow}, stream);`,
          "      }, work),",
          "    );",
          "  }",
          "",
        ]
      : []),
    `  private async _loadAll(): Promise<${storedRowType(agg, ctx)}[]> {`,
    `    const rows = await this.#query((em) => em.find(${eventRow}, { streamType: "${streamType}" }, { orderBy: { streamId: "ASC", version: "ASC" } }));`,
    `    const byStream = new Map<string, ${TT.Events}.DomainEvent[]>();`,
    "    for (const r of rows) {",
    "      const list = byStream.get(r.streamId) ?? [];",
    "      list.push(rowToEvent({ type: r.type, data: r.data }));",
    "      byStream.set(r.streamId, list);",
    "    }",
    `    return [...byStream.entries()].map(([id, evs]) => ${markLoaded(agg, ctx, `${domainClass(agg)}._fromEvents(${T.Ids}.${agg.name}Id(id), evs)`)});`,
    "  }",
    "",
    removeMethod(agg, ctx),
    ...findMethods.flatMap((m) => ["", m]),
    ...eventLogRunMethods(agg, ctx, () => "", WORK_USER).flatMap((m) => ["", m]),
    ...(readsStream ? ["", ...mikroEventStreamMethod(agg.name, eventRow, streamAsksCaller)] : []),
    "}",
    "",
    ...folded.functions,
    `function eventToData(ev: ${TT.Events}.DomainEvent): Record<string, unknown> {`,
    "  switch (ev.type) {",
    ...eventToDataArms,
    "    default:",
    "      return {};",
    "  }",
    "}",
    "",
    `function rowToEvent(row: { type: string; data: unknown }): ${TT.Events}.DomainEvent {`,
    "  const data = row.data;",
    "  switch (row.type) {",
    ...rowToEventArms,
    "    default:",
    "      throw new Error(`unknown event type: ${row.type}`);",
    "  }",
    "}",
  );

  const helpers = stateRefHelpers(
    refs.flatMap((r) => r.probes),
    true,
  );
  return lines(...repositoryHeader(agg), "", ...helpers, body, "") + "\n";
}
