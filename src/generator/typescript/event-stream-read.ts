// The event-stream read on the node backend — `Repo.events(id)` answered by an
// event-sourced repository (`src/util/event-stream.ts`).
//
// The repository reads one page of one row's stream: it resolves the row
// through its own `findById` first (the entity read, carrying the stream's
// tenancy scope), so an absent or out-of-scope row answers `null` and the route
// its 404; then it counts the row's stored events and selects one page of them
// in SQL, ordered by `version`.  Each stored row becomes one flat wire element:
// `type` (the event's name), the event's fields in their wire form, then
// `occurredAt` and `version` from the log row.  A stored row whose type the
// aggregate no longer folds fails the read the way the fold fails
// (`rowToEvent` throws).
//
// The page leaves through the aggregate's serializer module
// (`<aggregate>.events.wire.ts`), so the repository answers a `Wire` value: the
// masks are applied, and a route can hand it to `answer()` as it is.
//
// Emitted only for an aggregate whose stream a handler of the context reads
// (`eventStreamReadAggregates`), so every other repository is unchanged.

import { recordedStream } from "../../ir/plan/disclosures.js";
import { fieldsLinkFile } from "../../ir/plan/file-links.js";
import { eventStreamReadAggregates } from "../../ir/plan/index.js";
import { eventPayloadMasks } from "../../ir/plan/mask-points.js";
import { hasReadObservers } from "../../ir/plan/read-observers.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EventIR,
} from "../../ir/types/loom-ir.js";
import { declaredEvent } from "../../ir/util/view-names.js";
import { forApiRead } from "../../ir/util/wire-access.js";
import { lines } from "../../util/code-builder.js";
import { EVENT_STREAM_META_FIELDS } from "../../util/event-stream.js";
import { ref } from "../_imports/symbol.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { readOnlyRow } from "./gates-builder.js";
import { barrel, eventStreamWireModule, NODE_MODULES } from "./layout.js";
import { servedArg, servedEventLines, servedParam } from "./read-record.js";
import { renderModuleExpr } from "./render-module-expr.js";
import { canonicalIsoExpr, wireProjectionValue } from "./repository-wire-builder.js";
import { T, TT } from "./ts-symbols.js";

/** True when a stream element depends on the caller: an event the stream folds
 *  carries a `mask unless` field (`eventPayloadMasks`), which answers `null` where
 *  its predicate fails, or links a file. */
export function eventStreamAsksCaller(
  events: readonly EventIR[],
  ctx: EnrichedBoundedContextIR,
): boolean {
  return (
    eventPayloadMasks({ events }).length > 0 ||
    events.some((e) => fieldsLinkFile(forApiRead(e.fields), ctx))
  );
}

/** The repository method a paged event-stream route calls. */
export const EVENT_STREAM_METHOD = "readEventStream";

/** `accountEventWire`, `accountEventPageWire` and `AccountEventPage`. */
const elementWireName = (agg: string): string => `${DOMAIN_NAMES.ts.stem(agg)}EventWire`;
const pageWireName = (agg: string): string => `${DOMAIN_NAMES.ts.stem(agg)}EventPageWire`;
const pageTypeName = (agg: string): string => `${agg}EventPage`;

const kit = (name: "wire" | "wirePage"): string => ref(tsNamed(NODE_MODULES.wire, name));

/** Whether a page of `agg`'s stored events is recorded as a read of the row. */
export const recordsEvents = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): boolean =>
  hasReadObservers(ctx) && recordedStream(agg, ctx) !== undefined;

/** `<aggregate>.events.wire.ts`: the serializer of an aggregate whose event
 *  stream a handler of `ctx` reads, or null for any other aggregate. */
export function buildEventStreamWireFile(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string | null {
  if (!eventStreamReadAggregates(ctx).has(agg.name)) return null;
  const events = (agg.appliers ?? []).flatMap((a) => ctx.events.filter((e) => e.name === a.event));
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "",
    renderEventStreamWire(agg.name, events, ctx, recordsEvents(agg, ctx) ? agg : undefined),
  );
}

/** The module's functions.  The first maps one stored event to its wire
 *  element: one arm per folded event, the flat element of the tagged-union wire
 *  plus the log row's two members (`EVENT_STREAM_META_FIELDS`, in their order),
 *  masked for the caller.  The second maps one page of them, and its result is
 *  the type the repository answers.  The text holds import markers for
 *  `finalizeTsModule`. */
export function renderEventStreamWire(
  agg: string,
  events: EventIR[],
  ctx: EnrichedBoundedContextIR,
  /** The aggregate, where its reads are recorded. */
  recorded?: EnrichedAggregateIR,
): string {
  const domainEvent = refType(tsNamed(barrel("events"), "DomainEvent"));
  const meta = EVENT_STREAM_META_FIELDS.map((m) =>
    m.type === "datetime" ? `${m.name}: ${canonicalIsoExpr(m.name)}` : m.name,
  ).join(", ");
  const masks = new Map(
    eventPayloadMasks({ events }).map((m) => [
      m.event,
      new Map(m.fields.map((f) => [f.name, f.pred])),
    ]),
  );
  const caller = eventStreamAsksCaller(events, ctx) ? `, currentUser: ${TT.User} | null` : "";
  const row = recorded ? `, row: ${readOnlyRow(recorded, ctx)}${servedParam()}` : "";
  const arms = events.flatMap((e) => {
    const passes = (name: string): string | undefined => {
      const mask = masks.get(e.name)?.get(name);
      if (!mask) return undefined;
      const pred = renderModuleExpr(mask, { thisName: "this", principalExpr: "currentUser" });
      return `currentUser !== null && (${pred})`;
    };
    const shown = forApiRead(e.fields);
    const fields = shown.map((f) => {
      const value = wireProjectionValue(`ev.${f.name}`, f.type, ctx, f.optional, "currentUser");
      const sees = passes(f.name);
      return sees === undefined ? `${f.name}: ${value}` : `${f.name}: ${sees} ? ${value} : null`;
    });
    const served = recorded
      ? servedEventLines(
          recorded,
          ctx,
          e,
          shown.map((f) => f.name),
          { event: "ev", row: "row", passes },
        )
      : [];
    return [
      `    case ${JSON.stringify(e.name)}:`,
      ...served.map((l) => `    ${l}`),
      `      return ${kit("wire")}({ ${[`type: ${JSON.stringify(declaredEvent(e.name))}`, ...fields, meta].join(", ")} });`,
    ];
  });
  return lines(
    `export function ${elementWireName(agg)}(ev: ${domainEvent}, occurredAt: Date, version: number${caller}${row}) {`,
    `  switch (ev.type) {`,
    ...arms,
    `    default:`,
    `      throw new Error(\`unknown event type: \${(ev as { type: string }).type}\`);`,
    `  }`,
    `}`,
    "",
    "/** One page of the stream, each event with its log row's two members. */",
    `export function ${pageWireName(agg)}(`,
    `  page: { readonly items: readonly { readonly event: ${domainEvent}; readonly occurredAt: Date; readonly version: number }[]; readonly page: number; readonly pageSize: number; readonly total: number; readonly totalPages: number }${caller}${row},`,
    `) {`,
    `  return ${kit("wirePage")}(page, (r) => ${elementWireName(agg)}(r.event, r.occurredAt, r.version${caller ? ", currentUser" : ""}${recorded ? `, row${servedArg}` : ""}));`,
    `}`,
    `export type ${pageTypeName(agg)} = ReturnType<typeof ${pageWireName(agg)}>;`,
    "",
  );
}

/** The method's return type and its last two statements, for both adapters. */
const pageType = (agg: string): string =>
  refType(tsNamed(eventStreamWireModule(agg), pageTypeName(agg)));
function answerPageLines(agg: string, asksCaller: boolean, recorded = false): string[] {
  const serialize = ref(tsNamed(eventStreamWireModule(agg), pageWireName(agg)));
  return [
    `    const items = rows.map((r) => ({ event: rowToEvent({ type: r.type, data: r.data }), occurredAt: r.occurredAt, version: r.version }));`,
    `    return ${serialize}({ items, page, pageSize, total, totalPages }${asksCaller ? ", currentUser" : ""}${recorded ? `, row${servedArg}` : ""});`,
  ];
}

/** The drizzle repository's `readEventStream(id, page, pageSize)`. */
export function drizzleEventStreamMethod(
  aggName: string,
  table: string,
  asksCaller: boolean,
  recorded: boolean,
): string[] {
  const where = `${T.and}(${T.eq}(${T.schema}.${table}.streamType, ${JSON.stringify(aggName)}), ${T.eq}(${T.schema}.${table}.streamId, id as string))`;
  return [
    `  async ${EVENT_STREAM_METHOD}(id: ${TT.Ids}.${aggName}Id, page: number, pageSize: number${recorded ? servedParam() : ""}): Promise<${pageType(aggName)} | null> {`,
    ...(recorded
      ? [`    const row = await this.findById(id);`, `    if (!row) return null;`]
      : [`    if (!(await this.findById(id))) return null;`]),
    `    const total = await this.#query((__conn) => __conn.$count(${T.schema}.${table}, ${where}));`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    const rows = await this.#query((__conn) => __conn.select().from(${T.schema}.${table}).where(${where}).orderBy(${T.schema}.${table}.version).limit(pageSize).offset((page - 1) * pageSize));`,
    ...(asksCaller
      ? [`    const currentUser: ${TT.User} | null = this.#work.caller.user ?? null;`]
      : []),
    ...answerPageLines(aggName, asksCaller, recorded),
    `  }`,
  ];
}

/** The MikroORM repository's `readEventStream(id, page, pageSize)`. */
export function mikroEventStreamMethod(
  aggName: string,
  eventRow: string,
  asksCaller: boolean,
): string[] {
  const where = `{ streamType: ${JSON.stringify(aggName)}, streamId: id as string }`;
  return [
    `  async ${EVENT_STREAM_METHOD}(id: ${TT.Ids}.${aggName}Id, page: number, pageSize: number): Promise<${pageType(aggName)} | null> {`,
    `    if (!(await this.findById(id))) return null;`,
    `    const total = await this.#query((em) => em.count(${eventRow}, ${where}));`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    const rows = await this.#query((em) => em.find(${eventRow}, ${where}, { orderBy: { version: "ASC" }, limit: pageSize, offset: (page - 1) * pageSize }));`,
    ...(asksCaller
      ? [`    const currentUser: ${TT.User} | null = this.#work.caller.user ?? null;`]
      : []),
    ...answerPageLines(aggName, asksCaller),
    `  }`,
  ];
}
