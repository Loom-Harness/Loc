// The outbox, its delivery table and the relay, on both persistence adapters.

import { OUTBOX_RELAY } from "../../../../generator/_channels/delivery-policy.js";
import { ref } from "../../../../generator/_imports/symbol.js";
import { jsGlobal, tsNamed } from "../../../../generator/_imports/ts.js";
import { LogEvents } from "../../../../generator/_obs/log-events.js";
import { MIKRO_OUTBOX_ROW_CLASS } from "../../../../generator/typescript/emit/mikroorm.js";
import { authModule, barrel } from "../../../../generator/typescript/layout.js";
import { renderModuleExpr } from "../../../../generator/typescript/render-module-expr.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import { systemHasCrossOrgEmits } from "../../../../ir/plan/cross-org-emit.js";
import {
  DELIVERY_ENVELOPE,
  type DeliveryRow,
  deliveryClaimByIdSql,
  deliveryPickSql,
  deployableStoredNames,
  frameDestination,
  type ListenerOrderKey,
  parkAmbiguousSql,
  parkedCountSql,
  parkUndestinedSql,
  renameStoredSql,
  type StoredName,
  tenantBoundDestinations,
} from "../../../../ir/plan/delivery.js";
import { orglessEventNames } from "../../../../ir/plan/event-org.js";
import { bodyIsolation } from "../../../../ir/plan/index.js";
import type { SystemTables } from "../../../../ir/plan/system-tables.js";
import type { BoundedContextIR, ExprIR, SystemIR, TypeIR } from "../../../../ir/types/loom-ir.js";
import { eventAsKey, eventIdent } from "../../../../ir/util/view-names.js";
import { walkExprDeep } from "../../../../ir/util/walk.js";
import {
  OUTBOX_PURGE_INTERVAL_SECONDS,
  OUTBOX_RETENTION_DEFAULT_DAYS,
  OUTBOX_RETENTION_ENV,
} from "../../../../util/channels.js";
import { pgIsolationLevel } from "../command-entry.js";
import { reviveTs } from "../json-revive.js";
import { OUTBOX, renderExprWithParams, settlingUnit } from "./shared.js";

/** `json` (a stored event) as the event `event`: its fields revived by type, its
 *  `type` tag kept.  A field with a default reads it where the event was stored
 *  before the field existed, as the event log's fold does; a row that lacks any
 *  other required field fails (`holding`). */
function reviveEventTs(event: string, json: string, contexts: readonly BoundedContextIR[]): string {
  const declared = contexts.flatMap((c) => c.events).find((e) => e.name === event)?.fields ?? [];
  const needed = declared.filter((f) => !f.optional && f.type.kind !== "optional" && !f.default);
  const stored = `holding(${JSON.stringify(event)}, ${json}, [${needed.map((f) => JSON.stringify(f.name)).join(", ")}])`;
  const o = `(${json} as Record<string, unknown>)`;
  const fields = declared.map((f) => {
    const at = `${o}[${JSON.stringify(f.name)}]`;
    const read = reviveTs(f.optional ? { kind: "optional", inner: f.type } : f.type, at, contexts);
    return `${f.name}: ${f.default ? `${at} === undefined ? ${renderModuleExpr(f.default)} : ${read}` : read}`;
  });
  // An event with no field names nothing the cast could overlap on, so its tag
  // is written out (TS2352 otherwise).
  const tag = declared.length === 0 ? [`type: ${JSON.stringify(event)}`] : [];
  return `({ ...${needed.length > 0 ? stored : o}${[...tag, ...fields].map((f) => `, ${f}`).join("")} } as ${TT.Events}.${eventIdent(event)})`;
}

/** The checks a stored event passes before a listener sees it.  A row of an
 *  older version of the app can hold an event in a shape no listener reads:
 *  its delivery fails, so it is retried, parks and shows among the dead
 *  letters. */
function storedEventChecks(declared: readonly string[]): string[] {
  return [
    `/** \`payload\` as stored, or an error naming the first of \`needed\` it lacks. */`,
    `function holding(type: string, payload: Record<string, unknown>, needed: readonly string[]): Record<string, unknown> {`,
    `  const lacks = needed.find((f) => payload[f] === undefined || payload[f] === null);`,
    `  if (lacks !== undefined) throw new Error(\`the stored \${type} has no '\${lacks}': it was written in an older shape\`);`,
    `  return payload;`,
    `}`,
    "",
    `const DECLARED_EVENT_TYPES: ReadonlySet<string> = new ${jsGlobal("Set")}([${declared.map((t) => JSON.stringify(t)).join(", ")}]);`,
    "",
  ];
}

/** The relay's knobs, defaulting to the shared relay policy. */
function relayOptionLines(): string[] {
  return [
    `  const intervalMs = opts.intervalMs ?? ${OUTBOX_RELAY.intervalMs};`,
    `  const maxAttempts = opts.maxAttempts ?? ${OUTBOX_RELAY.maxAttempts};`,
    `  const batchSize = opts.batchSize ?? ${OUTBOX_RELAY.batchSize};`,
  ];
}

/** A row whose publish found the broker unreachable is not at fault: the
 *  pass halts there without spending the row's attempt (the shared relay
 *  policy), and the pass's failure backs the relay off. */
const RELAY_HALT_ON_BROKER_DOWN = [
  `            if (err instanceof Error && err.name === "BrokerUnavailableError") {`,
  `              halted = err;`,
  `              break;`,
  `            }`,
].join("\n");

/** The event reached its broker and no queue took it: its delivery waits, spending no
 *  attempt, and the pass goes on. */
const UNROUTED = `err instanceof Error && err.name === "UnroutedEventError"`;

/** The pass's end and the relay's schedule: a failed pass (database or
 *  broker unreachable) is logged, and the next one waits the policy's capped
 *  exponential backoff; a clean pass resets it. */
function relayPassTail(): string[] {
  return [
    `      return true;`,
    `    } catch (err) {`,
    `      ${OUTBOX_RELAY_ERROR_LOG}`,
    `      return false;`,
    `    } finally {`,
    `      draining = false;`,
    `    }`,
    `  };`,
    `  return ${T.startRelayLoop}(drain, intervalMs);`,
  ];
}

/** `outboxRetentionDays()` — the retention window read from the environment,
 *  falling back to the default on a missing, non-numeric or non-positive value. */
function emitOutboxRetention(): string[] {
  return [
    `/** Days a dispatched outbox row is kept before the relay purge deletes it. */`,
    `function outboxRetentionDays(): number {`,
    `  const days = Number.parseInt(process.env.${OUTBOX_RETENTION_ENV} ?? "", 10);`,
    `  return Number.isFinite(days) && days > 0 ? days : ${OUTBOX_RETENTION_DEFAULT_DAYS};`,
    `}`,
  ];
}

/** The relay's per-tick failure log: a DB error anywhere in a drain pass is
 *  logged and retried next interval, never an unhandled rejection. */
const OUTBOX_RELAY_ERROR_LOG = `${T.baseLogger}.warn({ event: "outbox_relay_error", error: err instanceof Error ? err.message : String(err) });`;

/** The drain pass's retention step: at most once per purge interval, delete
 *  the dispatched rows older than the retention window (`del` is the store's
 *  delete over `cutoff`).  A failed purge is logged and retried next interval
 *  — it never blocks delivery. */
function outboxPurgeStep(del: string): string[] {
  return [
    `      if (Date.now() - lastPurge >= ${OUTBOX_PURGE_INTERVAL_SECONDS * 1000}) {`,
    `        lastPurge = Date.now();`,
    `        const cutoff = new Date(lastPurge - retentionMs);`,
    `        try {`,
    `          await ${del};`,
    `        } catch (err) {`,
    `          ${OUTBOX_RELAY_ERROR_LOG}`,
    `        }`,
    `      }`,
  ];
}

/** Whether a durable event can hold a number that is not finite: a `decimal` or a
 *  `money`, on its own or in a list or value object. */
function durableEventsHoldFractions(
  durable: ReadonlySet<string>,
  contexts: readonly BoundedContextIR[],
): boolean {
  const valueObjects = contexts.flatMap((c) => c.valueObjects);
  const entered = new Set<string>();
  const inside = (t: TypeIR): TypeIR => {
    const held = "inner" in t ? t.inner : "element" in t ? t.element : undefined;
    return held ? inside(held) : t;
  };
  const holds = (type: TypeIR): boolean => {
    const t = inside(type);
    if (t.kind === "primitive") return t.name === "decimal" || t.name === "money";
    if (t.kind !== "valueobject" || entered.has(t.name)) return false;
    entered.add(t.name);
    return valueObjects.some((v) => v.name === t.name && v.fields.some((f) => holds(f.type)));
  };
  return contexts.some((c) =>
    c.events.some((e) => durable.has(e.name) && e.fields.some((f) => holds(f.type))),
  );
}

/** Transactional-outbox tier (docs/channels.md): events carried
 *  by a channel with `retention: log | work` are recorded in `_outbox`
 *  (same control-flow point the inline dispatch sat at) instead of being
 *  dispatched in-process; `startOutboxRelay` drains the pending rows
 *  (undispatched, not dead) through the in-process dispatcher — at-least-once,
 *  so consumers must tolerate redelivery.  A row whose attempts reach
 *  maxAttempts is stamped `deadAt` (it leaves the poll) and logs
 *  `event_dead_lettered` once; dispatched rows older than the retention window
 *  are purged every few minutes, dead ones never.
 *
 *  `usingMikro` swaps the store for the EntityManager + `LoomOutboxRow`
 *  EntitySchema (M-T6.23) — same table, same at-least-once contract,
 *  same `__eventId` marker threaded onto the redelivered event. */
export function emitOutboxMachinery(
  tables: SystemTables,
  durable: ReadonlySet<string>,
  usingMikro = false,
  carriesOrigin = false,
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  contexts: readonly BoundedContextIR[] = [],
  sys?: SystemIR,
  settles = false,
  /** The events the broker consumer writes listener rows for. */
  queued: ReadonlySet<string> = new Set(),
): string[] {
  const settling = settleStored(
    deployableStoredNames(delivery, durable, usingMikro, contexts),
    tables,
    usingMikro
      ? (sql) => {
          const run = `em.getConnection().execute(${sql})`;
          return { run, rows: `await ${run}` };
        }
      : (sql) => {
          const run = `db.execute(${T.sql}.raw(${sql}))`;
          return { run, rows: `(await ${run}).rows` };
        },
  );
  // The outbox row payload: the event, plus its origin under the reserved
  // key when the deployable carries auth (ruling D1).  An event raised across
  // tenants keeps the origin it was raised with (`crossOrgEmits`).
  const crossOrg = carriesOrigin && sys !== undefined && systemHasCrossOrgEmits(sys);
  const raised = crossOrg
    ? `${ref(tsNamed(authModule("middleware"), "raisedOrigin"))}(event)`
    : `${T.currentEventOrigin}()`;
  // A tenant-less event carries no tenant: its relayed reaction runs tenant-less.
  const orgless =
    carriesOrigin && sys !== undefined
      ? orglessEventNames(
          sys,
          contexts.flatMap((c) => c.events),
        )
      : new Set<string>();
  const shared = [...durable].filter((t) => orgless.has(t)).sort();
  const originOf =
    shared.length === 0
      ? raised
      : `(${JSON.stringify(shared)}.includes(event.type) ? ${ref(tsNamed(authModule("middleware"), "orglessOrigin"))}(${raised}) : ${raised})`;
  // Checked while the write is open, so the caller of an event that cannot be
  // stored is refused.
  const event = durableEventsHoldFractions(durable, contexts) ? `${T.storable}(event)` : "event";
  const captured = carriesOrigin
    ? `{ ...${event}, ${DELIVERY_ENVELOPE.originKey}: ${originOf} }`
    : event;
  // The relay's delivery of one drained row: the origin is split back off the
  // payload and the dispatch runs inside its system principal's frame.
  const redeliver = (indent: string): string[] =>
    carriesOrigin
      ? [
          `${indent}const { ${DELIVERY_ENVELOPE.originKey}: origin, ...payload } = row.payload as Record<string, unknown> & {`,
          `${indent}  ${DELIVERY_ENVELOPE.originKey}?: ${TT.EventOrigin} | null;`,
          `${indent}};`,
          `${indent}await ${T.runAsEventOrigin}(origin, () =>`,
          `${indent}  inner.dispatch({ ...reviveRelayed(row.type, payload), ${DELIVERY_ENVELOPE.eventIdKey}: row.id } as unknown as ${TT.Events}.DomainEvent),`,
          `${indent});`,
        ]
      : [
          `${indent}await inner.dispatch({ ...reviveRelayed(row.type, row.payload as Record<string, unknown>), ${DELIVERY_ENVELOPE.eventIdKey}: row.id } as unknown as ${TT.Events}.DomainEvent);`,
        ];
  const types = [...durable].sort().map((t) => JSON.stringify(t));
  // A queued event this deployable does not raise durably is still revived.
  const revived = [...new Set([...durable, ...queued])];
  const out: string[] = [];
  // A drained row's payload is the event as JSON: its datetimes, money and
  // value objects come back as their wire form, so each durable event is
  // revived to its declared field types before a listener sees it.
  const declared = [...new Set(contexts.flatMap((c) => c.events.map((e) => e.name)))].sort();
  out.push(
    ...storedEventChecks([...new Set([...declared, ...durable])].sort()),
    `function reviveRelayed(type: string, payload: Record<string, unknown>): Record<string, unknown> {`,
    `  switch (type) {`,
    ...revived
      .sort()
      .map(
        (t) =>
          `    case ${JSON.stringify(t)}: return ${reviveEventTs(t, "payload", contexts)} as unknown as Record<string, unknown>;`,
      ),
    `    default:`,
    `      if (!DECLARED_EVENT_TYPES.has(type)) throw new Error(\`the stored event \${type} is no longer declared\`);`,
    `      return payload;`,
    `  }`,
    `}`,
    "",
  );
  out.push(
    `export const DURABLE_EVENT_TYPES: ReadonlySet<string> = new ${jsGlobal("Set")}([${types.join(", ")}]);`,
  );
  out.push(``);
  out.push(...emitOutboxRetention());
  out.push(``);
  if (usingMikro) {
    out.push(...emitMikroOutboxMachinery(captured, redeliver, settles, settling));
    return out;
  }
  out.push(...emitDeliveryTable(delivery, carriesOrigin, event, originOf, queued));
  out.push(``);
  out.push(`export function createOutboxDispatcher(`);
  out.push(`  db: ${TT.NodePgDatabase}<typeof ${TT.schema}>,`);
  out.push(`  inner: ${TT.DomainEventDispatcher},`);
  out.push(`): ${TT.DomainEventDispatcher} {`);
  out.push(`  return {`);
  out.push(`    async dispatch(event: ${TT.Events}.DomainEvent): Promise<void> {`);
  out.push(`      if (DURABLE_EVENT_TYPES.has(event.type)) {`);
  out.push(`        const rows = deliveryRowsOf(event);`);
  out.push(`        if (rows.length > 0) await db.insert(${T.schema}.${OUTBOX}).values(rows);`);
  out.push(`        return; // the relay delivers`);
  out.push(`      }`);
  out.push(`      await inner.dispatch(event);`);
  out.push(`    },`);
  // The TRANSACTIONAL capture seam: the repository calls this from inside its
  // save transaction with that transaction's handle, so the delivery rows
  // commit with the aggregate rows and roll back with them.  The `dispatch`
  // arm above is the non-transactional fallback.
  out.push(
    `    async recordDurable(events: readonly ${TT.Events}.DomainEvent[], tx: unknown): Promise<${TT.Events}.DomainEvent[]> {`,
  );
  out.push(
    `      const rows = events.filter((e) => DURABLE_EVENT_TYPES.has(e.type)).flatMap((e) => deliveryRowsOf(e));`,
  );
  out.push(`      if (rows.length > 0) {`);
  out.push(`        const txDb = tx as ${TT.NodePgDatabase}<typeof ${TT.schema}>;`);
  out.push(`        await txDb.insert(${T.schema}.${OUTBOX}).values(rows);`);
  out.push(`      }`);
  out.push(`      return events.filter((e) => !DURABLE_EVENT_TYPES.has(e.type));`);
  out.push(`    },`);
  out.push(`  };`);
  out.push(`}`);
  out.push(``);
  out.push(
    ...emitDeliveryRelay(
      tables,
      carriesOrigin,
      relayIsolations(delivery, contexts, sys),
      settles,
      carriesOrigin && !!sys?.tenancy,
      // The delivery plan's rows name their listeners, so the plan says which of
      // them a closed tenant may be handed.
      tenantBoundDestinations(delivery, contexts),
      settling,
    ),
  );
  return out;
}

/** The capture half of the delivery plan: per durable event type, the rows
 *  `deliveryRows` (`src/ir/plan/delivery.ts`) says its commit writes — one
 *  per listener or channel, with the listener's order key read off the event
 *  — and the destination whose row also streams the browser frame.  Every row
 *  of one raise shares one message id: the inbox claim key. */
function emitDeliveryTable(
  delivery: ReadonlyMap<string, readonly DeliveryRow[]>,
  carriesOrigin: boolean,
  /** The event as the outbox stores it. */
  stored: string,
  /** The expression reading a captured event's origin. */
  originOf = `${T.currentEventOrigin}()`,
  queued: ReadonlySet<string> = new Set(),
): string[] {
  // A raise writes no listener row for a queued event: its listeners' rows are
  // written when it comes back off the broker.
  const raisedRows = [...delivery]
    .map(
      ([event, rows]) =>
        [event, queued.has(event) ? rows.filter((r) => r.kind === "channel") : rows] as const,
    )
    .sort(([a], [b]) => a.localeCompare(b));
  const consumedRows = [...delivery]
    .filter(([event]) => queued.has(event))
    .map(([event, rows]) => [event, rows.filter((r) => r.kind === "listener")] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  const out: string[] = [];
  out.push(`type DeliveryTarget = {`);
  out.push(`  kind: "listener" | "channel";`);
  out.push(`  destination: string;`);
  out.push(`  key?: (event: ${TT.Events}.DomainEvent) => unknown;`);
  out.push(`};`);
  out.push(``);
  const table = (name: string, all: typeof raisedRows) => {
    out.push(`const ${name}: Readonly<Record<string, readonly DeliveryTarget[]>> = {`);
    for (const [event, rows] of all) {
      if (rows.length === 0) continue;
      out.push(`  ${eventAsKey(event)}: [`);
      for (const r of rows) {
        const key = r.orderKey ? `, key: ${renderDeliveryKey(r.orderKey, event)}` : "";
        out.push(
          `    { kind: ${JSON.stringify(r.kind)}, destination: ${JSON.stringify(r.destination)}${key} },`,
        );
      }
      out.push(`  ],`);
    }
    out.push(`};`);
  };
  out.push(`/** The rows each durable event writes, one per listener or channel. */`);
  table("DELIVERY_TARGETS", raisedRows);
  if (consumedRows.length > 0) {
    out.push(`/** The listener rows the consumer writes for an event off a durable channel. */`);
    table("CONSUMED_TARGETS", consumedRows);
  }
  out.push(``);
  out.push(`/** The destination whose row also streams the browser frame. */`);
  out.push(`const FRAME_DESTINATION: Readonly<Record<string, string>> = {`);
  for (const [event, rows] of raisedRows) {
    const frame = frameDestination(rows);
    if (frame !== undefined) out.push(`  ${eventAsKey(event)}: ${JSON.stringify(frame)},`);
  }
  out.push(`};`);
  out.push(``);
  out.push(
    consumedRows.length > 0
      ? `function deliveryRowsOf(event: ${TT.Events}.DomainEvent, targets = DELIVERY_TARGETS, messageId: string = ${T.randomUUID}()) {`
      : `function deliveryRowsOf(event: ${TT.Events}.DomainEvent) {`,
  );
  if (consumedRows.length === 0) out.push(`  const messageId = ${T.randomUUID}();`);
  if (carriesOrigin) {
    out.push(`  const origin = ${originOf};`);
    out.push(`  const payload = { ...${stored}, ${DELIVERY_ENVELOPE.originKey}: origin };`);
  } else {
    out.push(`  const payload = ${stored};`);
  }
  out.push(
    `  return (${consumedRows.length > 0 ? "targets" : "DELIVERY_TARGETS"}[event.type] ?? []).map((t) => {`,
  );
  out.push(`    const key = t.key?.(event);`);
  out.push(`    return {`);
  out.push(`      type: event.type,`);
  out.push(`      payload,`);
  out.push(`      messageId,`);
  out.push(`      kind: t.kind,`);
  out.push(`      destination: t.destination,`);
  out.push(`      orderKey: key === undefined || key === null ? null : String(key),`);
  if (carriesOrigin) {
    out.push(`      tenant: origin?.tenant ?? null,`);
    out.push(`      origin,`);
  }
  out.push(`    };`);
  out.push(`  });`);
  out.push(`}`);
  if (consumedRows.length > 0) {
    out.push(
      ``,
      `/** A durably carried event off the broker: one row per local listener, under`,
      ` *  the envelope id the inbox claims, so each listener is retried and parked as`,
      ` *  a local one is.  False for an event with nothing to queue. */`,
      `export async function queueConsumedDelivery(db: ${TT.NodePgDatabase}<typeof ${TT.schema}>, event: ${TT.Events}.DomainEvent, messageId: string): Promise<boolean> {`,
      `  const rows = deliveryRowsOf(event, CONSUMED_TARGETS, messageId);`,
      `  if (rows.length === 0) return false;`,
      `  await db.insert(${T.schema}.${OUTBOX}).values(rows);`,
      `  return true;`,
      `}`,
    );
  }
  return out;
}

/** A listener's order key as a function of the raised event. */
function renderDeliveryKey(key: ListenerOrderKey, event: string): string {
  const param = key.kind === "field" ? key.param : "e";
  const body =
    key.kind === "field" ? `${param}.${key.field}` : renderExprWithParams(key.expr, new Map());
  const bound = key.kind === "expr" ? exprParamNames(key.expr) : [param];
  return `(__e) => { ${bound.map((b) => `const ${b} = __e as ${TT.Events}.${eventIdent(event)};`).join(" ")} return ${body}; }`;
}

/** The parameter names an order-key expression reads (the listener's event
 *  binding), each bound to the raised event. */
function exprParamNames(e: ExprIR): string[] {
  const names = new Set<string>();
  walkExprDeep(e, (x) => {
    if (x.kind === "ref" && x.refKind === "param") names.add(x.name);
  });
  return [...names];
}

/** The isolation level each listener destination's workflow pins, as the pg
 *  spelling, read through the same `bodyIsolation` the inline reactor opens
 *  its transaction with; destinations on the connection default are absent. */
function relayIsolations(
  delivery: ReadonlyMap<string, readonly DeliveryRow[]>,
  contexts: readonly BoundedContextIR[],
  sys: SystemIR | undefined,
): Map<string, string> {
  const levels = new Map<string, string>();
  for (const rows of delivery.values()) {
    for (const row of rows) {
      const name = row.kind === "listener" ? row.subscription?.workflow : undefined;
      if (!name) continue;
      const ctx = contexts.find((c) => c.workflows.some((w) => w.name === name));
      const wf = ctx?.workflows.find((w) => w.name === name);
      if (!ctx || !wf) continue;
      const level = bodyIsolation({ kind: "reaction", wf }, ctx, sys).level;
      if (level) levels.set(row.destination, pgIsolationLevel(level));
    }
  }
  return levels;
}

/** The statements for rows stored under another name of their event, as constants of
 *  the module and as steps of a relay's pass. */
interface Settling {
  readonly consts: readonly string[];
  readonly steps: readonly string[];
}

function settleStored(
  stored: readonly StoredName[],
  tables: SystemTables,
  /** Runs a statement, given as an expression, and answers its rows. */
  run: (statement: string) => { readonly run: string; readonly rows: string },
): Settling {
  const rename = renameStoredSql(stored, tables);
  const park = parkAmbiguousSql(stored, tables);
  return {
    consts: [
      ...(rename === undefined
        ? []
        : [
            `/** An event is stored as \`<Context>.<Event>\` while another here has its name. */`,
            `const RENAME_STORED = ${JSON.stringify(rename)};`,
          ]),
      ...(park.length === 0
        ? []
        : [
            `/** Rows whose name two events have now. */`,
            `const PARK_AMBIGUOUS = ${JSON.stringify(park)};`,
          ]),
    ],
    steps: [
      ...(rename === undefined ? [] : [`      await ${run("RENAME_STORED").run};`]),
      ...(park.length === 0
        ? []
        : [
            `      for (const park of PARK_AMBIGUOUS) {`,
            `        for (const row of ${run("park").rows}) ${T.baseLogger}.warn({ event: "event_dead_lettered", ...row });`,
            `      }`,
          ]),
    ],
  };
}

/** The relay: one row per transaction, claimed with the plan's per-key pick
 *  (`deliveryPickSql`), delivered inside a savepoint to the one listener or
 *  channel the row names, and marked done in the same transaction — so a
 *  listener's effects, its inbox claim and the done mark commit together.  A
 *  failure rolls the savepoint back, spends an attempt and backs the row off;
 *  at `maxAttempts` the row parks (`dead_at`), holding back later rows of its
 *  key for that destination only.  A row with no destination (written before
 *  the delivery columns) parks at once.  `chain` builds the in-process
 *  dispatcher over the transaction handle the row is delivered in.
 *
 *  A listener whose workflow pins an isolation level cannot run in the pick's
 *  transaction (a level is fixed when a transaction begins), so that pick ends
 *  without delivering and the one row is re-claimed by id in a transaction
 *  opened at the level, where it is delivered and settled the same way. */
function emitDeliveryRelay(
  tables: SystemTables,
  carriesOrigin: boolean,
  isolations: ReadonlyMap<string, string>,
  settles: boolean,
  /** Under a tenancy: a delivery can be refused entry to a tenant. */
  entersTenants: boolean,
  /** The destinations a closed tenant may be handed (`tenantBoundDestinations`). */
  tenantBound: ReadonlyMap<string, string>,
  /** The statements for the rows stored under another name of their event. */
  settling: Settling,
): string[] {
  const out: string[] = [];
  out.push(`type OutboxClaim = {`);
  out.push(`  id: string;`);
  out.push(`  type: string;`);
  out.push(`  payload: Record<string, unknown>;`);
  out.push(`  message_id: string;`);
  out.push(`  destination: string;`);
  out.push(`  attempts: number;`);
  out.push(`};`);
  out.push(``);
  out.push(`const PICK_DELIVERY = ${JSON.stringify(deliveryPickSql("1", tables))};`);
  out.push(`const PARK_UNDESTINED = ${JSON.stringify(parkUndestinedSql(tables))};`);
  out.push(...settling.consts);
  const pinned = [...isolations].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  if (pinned.length > 0) {
    out.push(
      `const [CLAIM_HEAD, CLAIM_TAIL] = ${JSON.stringify(deliveryClaimByIdSql(tables))}.split("$1");`,
    );
    out.push(`/** The isolation level the workflow of a listener destination pins. */`);
    out.push(
      `const DESTINATION_ISOLATION: Record<string, "read uncommitted" | "read committed" | "repeatable read" | "serializable"> = {`,
    );
    for (const [dest, level] of pinned)
      out.push(`  ${JSON.stringify(dest)}: ${JSON.stringify(level)},`);
    out.push(`};`);
  }
  if (entersTenants && tenantBound.size > 0) {
    out.push(
      `/** The listeners whose whole reaction works in one tenant, by the event field`,
      ` *  that names it. */`,
      `const TENANT_BOUND: ReadonlyMap<string, string> = new ${jsGlobal("Map")}(${JSON.stringify([...tenantBound].sort())});`,
    );
  }
  out.push(``);
  out.push(`export function startOutboxRelay(`);
  out.push(`  db: ${TT.NodePgDatabase}<typeof ${TT.schema}>,`);
  out.push(
    `  chain: ${TT.DomainEventDispatcher} | ((handle: ${TT.NodePgDatabase}<typeof ${TT.schema}>) => ${TT.DomainEventDispatcher}),`,
  );
  out.push(`  opts: { intervalMs?: number; maxAttempts?: number; batchSize?: number } = {},`);
  out.push(`): () => void {`);
  out.push(...relayOptionLines());
  out.push(`  const retentionMs = outboxRetentionDays() * 86_400_000;`);
  out.push(`  let lastPurge = Date.now();`);
  out.push(`  let draining = false;`);
  out.push(`  const chainOver = typeof chain === "function" ? chain : () => chain;`);
  out.push(`  type Handle = ${TT.NodePgDatabase}<typeof ${TT.schema}>;`);
  out.push(
    `  /** Delivers one claimed row inside the given transaction and settles it; resolves to the`,
  );
  out.push(`   *  broker outage that halts the pass, if any. */`);
  out.push(`  const deliver = async (tx: Handle, row: OutboxClaim): Promise<unknown> => {`);
  out.push(`    try {`);
  out.push(`      await tx.transaction(async (sp) => {`);
  const fields = [
    `${DELIVERY_ENVELOPE.eventIdKey}: row.message_id`,
    `${DELIVERY_ENVELOPE.destinationKey}: row.destination`,
    `${DELIVERY_ENVELOPE.frameKey}: FRAME_DESTINATION[row.type] === row.destination`,
  ].join(", ");
  if (carriesOrigin) {
    out.push(
      `        const { ${DELIVERY_ENVELOPE.originKey}: origin, ...payload } = row.payload as Record<string, unknown> & {`,
    );
    out.push(`          ${DELIVERY_ENVELOPE.originKey}?: ${TT.EventOrigin} | null;`);
    out.push(`        };`);
    out.push(`        await ${T.runAsEventOrigin}(origin, () =>`);
    out.push(
      `          chainOver(sp as unknown as Handle).dispatch({ ...reviveRelayed(row.type, payload), ${fields} } as unknown as ${TT.Events}.DomainEvent),`,
    );
    out.push(`        );`);
  } else {
    out.push(
      `        await chainOver(sp as unknown as Handle).dispatch({ ...reviveRelayed(row.type, row.payload as Record<string, unknown>), ${fields} } as unknown as ${TT.Events}.DomainEvent);`,
    );
  }
  out.push(`      });`);
  out.push(
    `      await tx.update(${T.schema}.${OUTBOX}).set({ dispatchedAt: new Date() }).where(${T.eq}(${T.schema}.${OUTBOX}.id, row.id));`,
  );
  out.push(`    } catch (err) {`);
  out.push(`      if (err instanceof Error && err.name === "BrokerUnavailableError") return err;`);
  out.push(`      if (${UNROUTED}) {`);
  out.push(`        ${OUTBOX_RELAY_ERROR_LOG}`);
  out.push(
    `        await tx.update(${T.schema}.${OUTBOX}).set({ nextAttemptAt: new Date(Date.now() + ${OUTBOX_RELAY.unroutedRetryMs}), lastError: err.message }).where(${T.eq}(${T.schema}.${OUTBOX}.id, row.id));`,
  );
  out.push(`        return undefined;`);
  out.push(`      }`);
  out.push(`      const attempts = row.attempts + 1;`);
  out.push(`      const dead = attempts >= maxAttempts;`);
  out.push(`      const retryDelayMs = ${T.backoffMs}(intervalMs, attempts);`);
  out.push(`      const error = err instanceof Error ? err.message : String(err);`);
  // A tenant-less delivery that is one closed tenant's alone parks as that
  // tenant's dead letter; one that has a tenant keeps it.  Never for a tenant
  // with no registry row, or a listener that does more than work in one tenant:
  // the raiser of the event would choose who reads it.
  const stamps = entersTenants && tenantBound.size > 0;
  if (entersTenants) {
    out.push(
      `      const refused = err as { refusedTenant?: string; refusedState?: string } | null;`,
      `      const named = refused?.refusedTenant === undefined ? error : ${T.sql}\`case when \${${T.schema}.${OUTBOX}.tenant} is null then \${error + " (tenant " + JSON.stringify(refused.refusedTenant) + ")"} else \${error} end\`;`,
    );
  }
  if (stamps) {
    out.push(
      `      const bound = TENANT_BOUND.get(row.destination);`,
      `      const own = bound !== undefined && refused?.refusedTenant === String(row.payload[bound]);`,
      `      const parkedUnder = dead && own && refused?.refusedState === "closed" ? { tenant: ${T.sql}\`coalesce(\${${T.schema}.${OUTBOX}.tenant}, \${refused.refusedTenant})\` } : {};`,
    );
  }
  out.push(
    `      await tx.update(${T.schema}.${OUTBOX}).set({ attempts, deadAt: dead ? new Date() : null, nextAttemptAt: dead ? null : new Date(Date.now() + retryDelayMs), lastError: ${entersTenants ? "named" : "error"}${stamps ? ", ...parkedUnder" : ""} }).where(${T.eq}(${T.schema}.${OUTBOX}.id, row.id));`,
  );
  out.push(`      if (dead) {`);
  out.push(
    `        ${T.baseLogger}.warn({ event: "event_dead_lettered", id: row.id, type: row.type, destination: row.destination, attempts, error });`,
  );
  if (entersTenants) {
    const e = LogEvents.deliveryTenantBlocked;
    out.push(
      `        if (refused?.refusedTenant !== undefined) ${T.baseLogger}.${e.level}({ event: "${e.event}", tenant_context: refused.refusedTenant, delivery_id: row.id, event_type: row.type });`,
    );
  }
  out.push(`      }`);
  out.push(`    }`);
  out.push(`    return undefined;`);
  out.push(`  };`);
  out.push(`  const drain = async (): Promise<boolean> => {`);
  out.push(`    if (draining) return true;`);
  out.push(`    draining = true;`);
  out.push(`    try {`);
  out.push(
    ...outboxPurgeStep(
      `db.delete(${T.schema}.${OUTBOX}).where(${T.lt}(${T.schema}.${OUTBOX}.dispatchedAt, cutoff))`,
    ),
  );
  out.push(`      await db.execute(${T.sql}.raw(PARK_UNDESTINED));`);
  out.push(...settling.steps);
  out.push(`      for (let taken = 0; taken < batchSize; taken++) {`);
  out.push(`        let halted: unknown;`);
  out.push(`        let more = true;`);
  if (pinned.length > 0)
    out.push(
      `        let pinnedRow: { id: string; level: (typeof DESTINATION_ISOLATION)[string] } | undefined;`,
    );
  // A write that survives a rollback waits for the whole delivery.
  const [settle, settled] = settlingUnit(settles);
  out.push(`        await ${settle}db.transaction(async (tx) => {`);
  out.push(`          const picked = await tx.execute(${T.sql}.raw(PICK_DELIVERY));`);
  out.push(`          const row = picked.rows[0] as OutboxClaim | undefined;`);
  out.push(`          if (row === undefined) {`);
  out.push(`            more = false;`);
  out.push(`            return;`);
  out.push(`          }`);
  if (pinned.length > 0) {
    out.push(`          const level = DESTINATION_ISOLATION[row.destination];`);
    out.push(`          if (level !== undefined) {`);
    out.push(`            pinnedRow = { id: row.id, level };`);
    out.push(`            return;`);
    out.push(`          }`);
  }
  out.push(`          halted = await deliver(tx as unknown as Handle, row);`);
  out.push(`        })${settled};`);
  if (pinned.length > 0) {
    out.push(`        if (pinnedRow) {`);
    out.push(`          const { id, level } = pinnedRow;`);
    out.push(`          await ${settle}db.transaction(async (tx) => {`);
    out.push(
      `            const claimed = await tx.execute(${T.sql}.join([${T.sql}.raw(CLAIM_HEAD), ${T.sql}.param(id), ${T.sql}.raw(CLAIM_TAIL)], ${T.sql}.raw("")));`,
    );
    out.push(`            const row = claimed.rows[0] as OutboxClaim | undefined;`);
    out.push(
      `            if (row !== undefined) halted = await deliver(tx as unknown as Handle, row);`,
    );
    out.push(`          }, { isolationLevel: level })${settled};`);
    out.push(`        }`);
  }
  out.push(`        if (halted) throw halted;`);
  out.push(`        if (!more) break;`);
  out.push(`      }`);
  // While the relay runs, its parked rows are counted on each scrape.
  const tail = relayPassTail();
  tail.pop();
  out.push(
    ...tail,
    `  const untrackParked = ${T.trackParkedDeliveries}(async () => {`,
    `    const parked = await db.execute(${T.sql}.raw(${JSON.stringify(parkedCountSql(tables))}));`,
    `    return parked.rows as unknown as { listener: string; count: number }[];`,
    `  });`,
    `  const stop = ${T.startRelayLoop}(drain, intervalMs);`,
    `  return () => {`,
    `    untrackParked();`,
    `    stop();`,
    `  };`,
  );
  out.push(`}`);
  return out;
}

/** The `persistence: mikroorm` half of the outbox tier (M-T6.23).
 *
 *  Same two exports, same signatures modulo the `db` handle (EntityManager),
 *  same wire contract — only the store differs:
 *    - capture: `em.nativeInsert(LoomOutboxRow, …)` on a fork that KEEPS the
 *      ambient transaction context, so the row commits with the aggregate save
 *      when the route opened one (the drizzle path gets this by inserting on
 *      the same `db` handle).  The id / occurredAt / attempts are filled here
 *      because the mikro-owned schema carries no column defaults.
 *    - drain: `em.find` on the same undispatched-and-not-exhausted predicate,
 *      `occurredAt` ascending, `nativeUpdate` to mark dispatched / bump the
 *      attempt counter.  A FRESH fork per drain — the relay outlives every
 *      request, so a reused EntityManager's identity map would grow unbounded. */
function emitMikroOutboxMachinery(
  captured: string,
  redeliver: (indent: string) => string[],
  settles: boolean,
  /** The statements for the rows stored under another name of their event. */
  settling: Settling,
): string[] {
  const ROW = ref(tsNamed(barrel("entities"), MIKRO_OUTBOX_ROW_CLASS));
  const [settle, settled] = settlingUnit(settles);
  return [
    `export function createOutboxDispatcher(`,
    `  db: ${TT.EntityManager},`,
    `  inner: ${TT.DomainEventDispatcher},`,
    `): ${TT.DomainEventDispatcher} {`,
    `  return {`,
    `    async dispatch(event: ${TT.Events}.DomainEvent): Promise<void> {`,
    `      if (DURABLE_EVENT_TYPES.has(event.type)) {`,
    `        await db.fork({ keepTransactionContext: true }).insert(${ROW}, {`,
    `          id: ${T.randomUUID}(),`,
    `          occurredAt: new Date(),`,
    `          type: event.type,`,
    `          payload: ${captured},`,
    `          dispatchedAt: null,`,
    `          attempts: 0,`,
    `          deadAt: null,`,
    `        });`,
    `        return; // the relay delivers`,
    `      }`,
    `      await inner.dispatch(event);`,
    `    },`,
    // The TRANSACTIONAL capture seam — the mikro twin of the drizzle
    // `recordDurable` above.  The `dispatch` arm's `keepTransactionContext`
    // fork only JOINS an AMBIENT transaction, and an ordinary mutation route
    // opens none (only the audited / provenanced routes do), so the outbox row
    // committed on its own: a crash between the aggregate's commit and that
    // insert dropped a durable event with no trace, while the drizzle sibling
    // has always written the row on the save transaction's own handle.  `tx` is
    // the forked EntityManager `em.transactional(...)` hands its callback, so
    // the insert lands in the same transaction as the aggregate rows.
    `    async recordDurable(events: readonly ${TT.Events}.DomainEvent[], tx: unknown): Promise<${TT.Events}.DomainEvent[]> {`,
    `      const durable = events.filter((e) => DURABLE_EVENT_TYPES.has(e.type));`,
    `      const txEm = tx as ${TT.EntityManager};`,
    `      for (const event of durable) {`,
    `        await txEm.insert(${ROW}, {`,
    `          id: ${T.randomUUID}(),`,
    `          occurredAt: new Date(),`,
    `          type: event.type,`,
    `          payload: ${captured},`,
    `          dispatchedAt: null,`,
    `          attempts: 0,`,
    `          deadAt: null,`,
    `        });`,
    `      }`,
    `      return events.filter((e) => !DURABLE_EVENT_TYPES.has(e.type));`,
    `    },`,
    `  };`,
    `}`,
    ``,
    ...settling.consts,
    ...(settling.consts.length > 0 ? [""] : []),
    `export function startOutboxRelay(`,
    `  db: ${TT.EntityManager},`,
    `  inner: ${TT.DomainEventDispatcher},`,
    `  opts: { intervalMs?: number; maxAttempts?: number; batchSize?: number } = {},`,
    `): () => void {`,
    ...relayOptionLines(),
    `  const retentionMs = outboxRetentionDays() * 86_400_000;`,
    `  let lastPurge = Date.now();`,
    `  let draining = false;`,
    `  /** The event types whose broker has no queue for them, and when each is tried again. */`,
    `  const unrouted = new ${jsGlobal("Map")}<string, number>();`,
    `  const drain = async (): Promise<boolean> => {`,
    `    if (draining) return true;`,
    `    draining = true;`,
    `    try {`,
    `      const em = db.fork();`,
    ...outboxPurgeStep(`em.nativeDelete(${ROW}, { dispatchedAt: { $lt: cutoff } })`),
    ...settling.steps,
    // The pass claims its batch (FOR UPDATE SKIP LOCKED) inside one
    // transaction, exactly like the drizzle relay above.
    `      let halted: unknown;`,
    `      await ${settle}em.transactional(async (tx) => {`,
    `        let waiting: string[];`,
    `        let rows: ${ROW}[];`,
    `        do {`,
    `          waiting = [...unrouted].filter(([, until]) => until > Date.now()).map(([type]) => type);`,
    `          rows = await tx.find(`,
    `            ${ROW},`,
    `            { dispatchedAt: null, deadAt: null, type: { $nin: waiting } },`,
    `            { orderBy: { occurredAt: "asc" }, limit: batchSize, lockMode: ${T.LockMode}.PESSIMISTIC_PARTIAL_WRITE },`,
    `          );`,
    `          for (const row of rows) {`,
    `            if ((unrouted.get(row.type) ?? 0) > Date.now()) continue;`,
    `            try {`,
    // The outbox row id rides on the dispatched event as its event id, so
    // every consumer's inbox claim no-ops on redelivery — identical to the
    // drizzle relay above.
    ...redeliver("              "),
    `              await tx.nativeUpdate(${ROW}, { id: row.id }, { dispatchedAt: new Date() });`,
    `            } catch (err) {`,
    RELAY_HALT_ON_BROKER_DOWN.replaceAll(/^/gm, "  "),
    `              if (${UNROUTED}) {`,
    `                ${OUTBOX_RELAY_ERROR_LOG}`,
    `                unrouted.set(row.type, Date.now() + ${OUTBOX_RELAY.unroutedRetryMs});`,
    `                continue;`,
    `              }`,
    `              const attempts = row.attempts + 1;`,
    `              const dead = attempts >= maxAttempts;`,
    `              const error = err instanceof Error ? err.message : String(err);`,
    `              await tx.nativeUpdate(${ROW}, { id: row.id }, { attempts, deadAt: dead ? new Date() : null, lastError: error });`,
    `              if (dead) {`,
    `                ${T.baseLogger}.warn({ event: "event_dead_lettered", id: row.id, type: row.type, attempts, error });`,
    `              }`,
    `            }`,
    `          }`,
    `          // Events that wait do not use up the batch of the others.`,
    `        } while (halted === undefined && rows.length === batchSize && rows.some((r) => !waiting.includes(r.type) && unrouted.has(r.type)));`,
    `      })${settled};`,
    `      if (halted) throw halted;`,
    ...relayPassTail(),
    `}`,
  ];
}
