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
// Emitted only for an aggregate whose stream a handler of the context reads
// (`eventStreamReadAggregates`), so every other repository is unchanged.

import { eventPayloadMasks } from "../../ir/plan/mask-points.js";
import type { EnrichedBoundedContextIR, EventIR } from "../../ir/types/loom-ir.js";
import { forApiRead } from "../../ir/util/wire-access.js";
import { lines } from "../../util/code-builder.js";
import { EVENT_STREAM_META_FIELDS } from "../../util/event-stream.js";
import { ref } from "../_imports/symbol.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { barrel, NODE_MODULES } from "./layout.js";
import { renderTsExpr } from "./render-expr.js";
import { canonicalIsoExpr, wireProjectionValue } from "./repository-wire-builder.js";
import { TT } from "./ts-symbols.js";

/** True when a stream element redacts: an event the stream folds carries a
 *  `mask unless` field (`eventPayloadMasks`).  The element then reads the
 *  caller, and a field whose predicate fails for it answers `null`. */
export function eventStreamMasked(events: readonly EventIR[]): boolean {
  return eventPayloadMasks({ events }).length > 0;
}

/** The caller a masked stream read redacts for: none outside a request. */
const CALLER_LINE = `    let currentUser: ${TT.User} | null = null; try { currentUser = requireCurrentUser(); } catch { currentUser = null; }`;

/** The repository method a paged event-stream route calls. */
export const EVENT_STREAM_METHOD = "readEventStream";

/** The module-scope function mapping one stored event to its wire element. */
const ELEMENT_FN = "eventStreamElement";

/** The page envelope the method answers. */
const PAGE_TYPE =
  "{ items: Record<string, unknown>[]; page: number; pageSize: number; total: number; totalPages: number }";

/** `eventStreamElement(ev, occurredAt, version)` — one arm per folded event:
 *  the flat wire element of the tagged-union wire plus the log row's two
 *  members (`EVENT_STREAM_META_FIELDS`, in their order). */
export function eventStreamElementFn(events: EventIR[], ctx: EnrichedBoundedContextIR): string[] {
  return elementFunction(events, ctx, {
    head: `function ${ELEMENT_FN}`,
    event: "Events.DomainEvent",
    returns: ": Record<string, unknown>",
    result: (element) => element,
  });
}

/** `accountEventWire`. */
const eventStreamWireName = (agg: string): string => `${DOMAIN_NAMES.ts.stem(agg)}EventWire`;

/** The same function as an exported serializer, for a serializer module
 *  (`<aggregate>.events.wire.ts`): it masks for its caller already, and marks
 *  the element as such, so a page of them can be answered.  Its result keeps
 *  each event's own members.  The text holds import markers for
 *  `finalizeTsModule`. */
export function renderEventStreamWire(
  agg: string,
  events: EventIR[],
  ctx: EnrichedBoundedContextIR,
): string {
  return lines(
    ...elementFunction(events, ctx, {
      head: `export function ${eventStreamWireName(agg)}`,
      event: refType(tsNamed(barrel("events"), "DomainEvent")),
      returns: "",
      result: (element) => `${ref(tsNamed(NODE_MODULES.wire, "wire"))}(${element})`,
    }),
  );
}

function elementFunction(
  events: EventIR[],
  ctx: EnrichedBoundedContextIR,
  form: {
    readonly head: string;
    readonly event: string;
    readonly returns: string;
    readonly result: (element: string) => string;
  },
): string[] {
  const meta = EVENT_STREAM_META_FIELDS.map((m) =>
    m.type === "datetime" ? `${m.name}: ${canonicalIsoExpr(m.name)}` : m.name,
  ).join(", ");
  const masked = eventStreamMasked(events);
  const arms = events.flatMap((e) => {
    const fields = forApiRead(e.fields).map((f) => {
      const value = wireProjectionValue(`ev.${f.name}`, f.type, ctx, f.optional);
      if (!f.maskUnless) return `${f.name}: ${value}`;
      const pred = renderTsExpr(f.maskUnless, { thisName: "this", principalExpr: "currentUser" });
      return `${f.name}: currentUser !== null && (${pred}) ? ${value} : null`;
    });
    return [
      `    case ${JSON.stringify(e.name)}:`,
      `      return ${form.result(`{ ${[`type: ${JSON.stringify(e.name)}`, ...fields, meta].join(", ")} }`)};`,
    ];
  });
  return [
    `${form.head}(ev: ${form.event}, occurredAt: Date, version: number${masked ? `, currentUser: ${TT.User} | null` : ""})${form.returns} {`,
    `  switch (ev.type) {`,
    ...arms,
    `    default:`,
    `      throw new Error(\`unknown event type: \${(ev as { type: string }).type}\`);`,
    `  }`,
    `}`,
  ];
}

/** The drizzle repository's `readEventStream(id, page, pageSize)`. */
export function drizzleEventStreamMethod(
  aggName: string,
  table: string,
  masked: boolean,
): string[] {
  const where = `and(eq(schema.${table}.streamType, ${JSON.stringify(aggName)}), eq(schema.${table}.streamId, id as string))`;
  return [
    `  async ${EVENT_STREAM_METHOD}(id: Ids.${aggName}Id, page: number, pageSize: number): Promise<${PAGE_TYPE} | null> {`,
    `    if (!(await this.findById(id))) return null;`,
    `    const total = await this.db.$count(schema.${table}, ${where});`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    const rows = await this.db.select().from(schema.${table}).where(${where}).orderBy(schema.${table}.version).limit(pageSize).offset((page - 1) * pageSize);`,
    ...(masked ? [CALLER_LINE] : []),
    `    const items = rows.map((r) => ${ELEMENT_FN}(rowToEvent({ type: r.type, data: r.data }), r.occurredAt, r.version${masked ? ", currentUser" : ""}));`,
    `    return { items, page, pageSize, total, totalPages };`,
    `  }`,
  ];
}

/** The MikroORM repository's `readEventStream(id, page, pageSize)`. */
export function mikroEventStreamMethod(
  aggName: string,
  eventRow: string,
  masked: boolean,
): string[] {
  const where = `{ streamType: ${JSON.stringify(aggName)}, streamId: id as string }`;
  return [
    `  async ${EVENT_STREAM_METHOD}(id: Ids.${aggName}Id, page: number, pageSize: number): Promise<${PAGE_TYPE} | null> {`,
    `    if (!(await this.findById(id))) return null;`,
    "    const em = this.em.fork({ keepTransactionContext: true });",
    `    const total = await em.count(${eventRow}, ${where});`,
    `    const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;`,
    `    const rows = await em.find(${eventRow}, ${where}, { orderBy: { version: "ASC" }, limit: pageSize, offset: (page - 1) * pageSize });`,
    ...(masked ? [CALLER_LINE] : []),
    `    const items = rows.map((r) => ${ELEMENT_FN}(rowToEvent({ type: r.type, data: r.data }), r.occurredAt, r.version${masked ? ", currentUser" : ""}));`,
    `    return { items, page, pageSize, total, totalPages };`,
    `  }`,
  ];
}
