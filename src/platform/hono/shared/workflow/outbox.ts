// `host/outbox.ts`: which rows a durable event writes, and the relay, on both adapters.

import { OUTBOX_RELAY } from "../../../../generator/_channels/delivery-policy.js";
import { ref } from "../../../../generator/_imports/symbol.js";
import { declareLocals, jsGlobal, refType, tsNamed } from "../../../../generator/_imports/ts.js";
import { LogEvents } from "../../../../generator/_obs/log-events.js";
import { holdsFractions } from "../../../../generator/typescript/folded-size.js";
import {
  authModule,
  NODE_FILES,
  NODE_MODULES,
  obsModule,
} from "../../../../generator/typescript/layout.js";
import { renderModuleExpr } from "../../../../generator/typescript/render-module-expr.js";
import { serializeField } from "../../../../generator/typescript/repository-document-builder.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import {
  DELIVERY_ENVELOPE,
  type DeliveryRow,
  frameDestination,
  type ListenerOrderKey,
  oneAtATimeDestinations,
  RECEIVED_KIND,
  type ReceivedChannel,
  tenantBoundDestinations,
} from "../../../../ir/plan/delivery.js";
import { orglessEventNames } from "../../../../ir/plan/event-org.js";
import { bodyIsolation } from "../../../../ir/plan/index.js";
import { eventsLoggedInFull } from "../../../../ir/plan/mask-points.js";
import type { BoundedContextIR, ExprIR, SystemIR, TypeIR } from "../../../../ir/types/loom-ir.js";
import { storedEventNames } from "../../../../ir/util/event-key.js";
import { eventAsKey, eventIdent } from "../../../../ir/util/view-names.js";
import { walkExprDeep } from "../../../../ir/util/walk.js";
import {
  OUTBOX_PURGE_INTERVAL_SECONDS,
  OUTBOX_RETENTION_DEFAULT_DAYS,
  OUTBOX_RETENTION_ENV,
} from "../../../../util/channels.js";
import { RUNTIME_ENV } from "../../../../util/runtime-wire-names.js";
import { RUNTIME_ROW_TENANT } from "../../../../util/tenant-names.js";
import { pgIsolationLevel } from "../command-entry.js";
import { reviveTs } from "../json-revive.js";
import { renderExprWithParams } from "./shared.js";

/** `json` (an event stored as `kept`) as the event `event`: its fields revived by type,
 *  its `type` the one this code knows it by.  A field with a default reads it where the event was stored
 *  before the field existed, as the event log's fold does; a row that lacks any
 *  other required field fails (`holding`). */
function reviveEventTs(
  event: string,
  kept: string,
  json: string,
  contexts: readonly BoundedContextIR[],
): string {
  const declared = contexts.flatMap((c) => c.events).find((e) => e.name === event)?.fields ?? [];
  const needed = declared.filter((f) => !f.optional && f.type.kind !== "optional" && !f.default);
  const stored = `holding(${JSON.stringify(kept)}, ${json}, [${needed.map((f) => JSON.stringify(f.name)).join(", ")}])`;
  const o = `(${json} as Record<string, unknown>)`;
  const fields = declared.map((f) => {
    const at = `${o}[${JSON.stringify(f.name)}]`;
    const read = reviveTs(f.optional ? { kind: "optional", inner: f.type } : f.type, at, contexts);
    return `${f.name}: ${f.default ? `${at} === undefined ? ${renderModuleExpr(f.default)} : ${read}` : read}`;
  });
  return `({ ...${needed.length > 0 ? stored : o}${[`type: ${JSON.stringify(event)}`, ...fields].map((f) => `, ${f}`).join("")} } as ${TT.Events}.${eventIdent(event)})`;
}

/** The checks a stored event passes before a listener sees it.  A row of an
 *  older version of the app can hold an event in a shape no listener reads:
 *  its delivery parks and shows among the dead letters. */
function storedEventChecks(): string[] {
  return [
    `/** \`payload\` as stored, or an error naming the first of \`needed\` it lacks. */`,
    `function holding(type: string, payload: Record<string, unknown>, needed: readonly string[]): Record<string, unknown> {`,
    `  const lacks = needed.find((f) => payload[f] === undefined || payload[f] === null);`,
    `  if (lacks !== undefined) throw new UnreadableEvent(\`the stored \${type} has no '\${lacks}': it was written in an older shape\`);`,
    `  return payload;`,
    `}`,
    "",
  ];
}

/** The deployment's own numbers, read from the environment: a missing, non-numeric or
 *  non-positive value is the default. */
function emitDeploymentNumbers(): string[] {
  return [
    `/** Days a dispatched outbox row is kept before the relay purge deletes it. */`,
    `function outboxRetentionDays(): number {`,
    `  const days = Number.parseInt(process.env.${OUTBOX_RETENTION_ENV} ?? "", 10);`,
    `  return Number.isFinite(days) && days > 0 ? days : ${OUTBOX_RETENTION_DEFAULT_DAYS};`,
    `}`,
    "",
    `/** Days a dead letter is kept, or undefined to keep it for ever.  It deletes, so a value`,
    ` *  that is no number of days stops the start. */`,
    `function deadLetterRetentionDays(): number | undefined {`,
    `  const days = process.env.${RUNTIME_ENV.deadLetterRetentionDays} ?? "";`,
    `  if (days === "") return undefined;`,
    `  if (!/^\\d+$/.test(days) || Number(days) < 1)`,
    `    throw new Error(\`${RUNTIME_ENV.deadLetterRetentionDays} is '\${days}': set a whole number of days, 1 or more, or leave it out\`);`,
    `  return Number(days);`,
    `}`,
    "",
    `/** The tries of a delivery before it parks. */`,
    `function outboxMaxAttempts(): number {`,
    `  const attempts = Number.parseInt(process.env.${RUNTIME_ENV.outboxMaxAttempts} ?? "", 10);`,
    `  return Number.isFinite(attempts) && attempts > 0 ? attempts : ${T.RELAY}.maxAttempts;`,
    `}`,
  ];
}

/** The log line of a failure that is no message's fault: it is tried again. */
const OUTBOX_RELAY_ERROR_LOG = `${T.baseLogger}.warn({ event: "outbox_relay_error", error: ${T.failureText}(err) });`;

/** `storedEvent(event)`: those of `durable` whose numbers a row holds in their declared
 *  size, as a column would.  Undefined when no durable event has one. */
function storedEventFn(
  durable: ReadonlySet<string>,
  contexts: readonly BoundedContextIR[],
): string[] | undefined {
  // One deployable holds one event type per name (`event-key.ts`), so no case repeats.
  const cases = contexts.flatMap((c) =>
    c.events.flatMap((e) => {
      if (!durable.has(e.name)) return [];
      const fields = e.fields
        .filter((f) => holdsFractions(f.type, c))
        .map((f) => {
          const type: TypeIR = f.optional ? { kind: "optional", inner: f.type } : f.type;
          return `${f.name}: ${serializeField(type, `event.${f.name}`, c)}`;
        });
      return fields.length === 0
        ? []
        : [`    case ${JSON.stringify(e.name)}: return { ...event, ${fields.join(", ")} };`];
    }),
  );
  if (cases.length === 0) return undefined;
  return [
    `/** \`event\` as its row keeps it: a number is stored in its declared size, and one that`,
    ` *  does not fit is refused while the write is open. */`,
    `function storedEvent(event: ${TT.Events}.DomainEvent): object {`,
    `  switch (event.type) {`,
    ...cases,
    `    default: return event;`,
    `  }`,
    `}`,
  ];
}

/** `host/outbox.ts` (docs/channels.md): what a durable event owes, and the relay that
 *  pays it.  A durable event is recorded with the write that raised it instead of being
 *  dispatched; the relay hands it to the in-process dispatcher at least once, so a
 *  consumer must tolerate a second delivery.
 *
 *  The rows are read and written by `platform/outbox.store.ts`; this says what a row
 *  holds, whom it is sent to and what a failure costs it.  A row is one event for one
 *  listener or channel, on either persistence adapter. */
export function renderOutbox(args: {
  /** The events recorded (`channelPlan(...).outboxEvents`). */
  readonly durable: ReadonlySet<string>;
  /** Every durable event raised here (`channelPlan(...).hostedDurable`).  One that owes
   *  no row is held to its declared sizes as a recorded one is, so whether somebody
   *  listens does not decide what its caller may send. */
  readonly raised: ReadonlySet<string>;
  /** The deployable signs callers in: a row keeps the origin of its event. */
  readonly carriesOrigin: boolean;
  /** The rows each event writes (`deliveryRows`). */
  readonly delivery: ReadonlyMap<string, readonly DeliveryRow[]>;
  readonly contexts: readonly BoundedContextIR[];
  readonly sys: SystemIR | undefined;
  /** The events the broker consumer writes listener rows for
   *  (`channelPlan(...).queuedFromBroker`). */
  readonly queued?: ReadonlySet<string>;
  /** The channels whose unknown envelopes wait here (`receivedChannels`). */
  readonly received?: readonly ReceivedChannel[];
}): string {
  const { durable, carriesOrigin, delivery, contexts, sys } = args;
  const queued = args.queued ?? new Set<string>();
  const received = args.received ?? [];
  // The outbox row payload: the event, plus the origin it was raised with under the
  // reserved key when the deployable carries auth (ruling D1).
  const raised = "raisedIn";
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
  const stored = storedEventFn(new Set([...durable, ...args.raised]), contexts);
  const unowed = [...args.raised].filter((ev) => !durable.has(ev));
  const checksUnowed = storedEventFn(new Set(unowed), contexts) !== undefined;
  const event = stored ? "storedEvent(event)" : "event";
  const types = [...durable].sort().map((t) => JSON.stringify(t));
  // A queued event this deployable does not raise durably is still revived.
  const revived = [...new Set([...durable, ...queued])];
  const out: string[] = ["// Auto-generated.  Do not edit by hand.", ""];
  // A drained row's payload is the event as JSON: its datetimes, money and
  // value objects come back as their wire form, so each durable event is
  // revived to its declared field types before a listener sees it.
  const keptAs = storedEventNames(contexts);
  if (stored) out.push(...stored);
  out.push(
    ...storedEventChecks(),
    `function reviveRelayed(type: string, payload: Record<string, unknown>): Record<string, unknown> {`,
    `  switch (type) {`,
    ...revived
      .sort()
      .map(
        (t) =>
          `    case ${JSON.stringify(keptAs(t))}: return ${reviveEventTs(t, keptAs(t), "payload", contexts)} as unknown as Record<string, unknown>;`,
      ),
    `    default:`,
    `      throw new UnreadableEvent(\`the stored event \${type} is no longer declared\`);`,
    `  }`,
    `}`,
    "",
    `/** The stored event does not decode, and never will. */`,
    `class UnreadableEvent extends Error {`,
    `  constructor(message: string, options?: { cause?: unknown }) {`,
    `    super(message, options);`,
    `    this.name = "UnreadableEvent";`,
    `    ${ref(tsNamed(obsModule("stated"), "state"))}(this);`,
    `  }`,
    `}`,
    "",
    `/** \`reviveRelayed\`, or an \`UnreadableEvent\`. */`,
    `function decoded(type: string, payload: Record<string, unknown>): Record<string, unknown> {`,
    `  try {`,
    `    return reviveRelayed(type, payload);`,
    `  } catch (err) {`,
    `    if (err instanceof UnreadableEvent) throw err;`,
    `    throw new UnreadableEvent(\`the stored \${type} has a value that does not read as its field's type\`, { cause: err });`,
    `  }`,
    `}`,
    "",
  );
  out.push(
    `/** The stored events with no field whose value a log line must not hold.  The log has a`,
    ` *  failure of theirs in its own words; of the others it has what the dead letter says. */`,
    `const LOGGED_IN_FULL: ReadonlySet<string> = new ${jsGlobal("Set")}(${JSON.stringify(
      eventsLoggedInFull(contexts)
        .filter((e) => revived.includes(e.name))
        .map((e) => keptAs(e.name)),
    )});`,
    `const DURABLE_EVENT_TYPES: ReadonlySet<string> = new ${jsGlobal("Set")}([${types.join(", ")}]);`,
  );
  out.push(``);
  out.push(...emitDeploymentNumbers());
  out.push(``);
  out.push(
    ...emitDeliveryTable(
      delivery,
      keptAs,
      carriesOrigin,
      event,
      originOf,
      queued,
      received.length > 0,
    ),
    ``,
  );
  if (received.length > 0) out.push(...emitReceived(received, carriesOrigin, queued.size > 0), ``);
  out.push(
    ...emitOutboxDispatcher(checksUnowed),
    ``,
    ...emitRelay(
      carriesOrigin,
      relayIsolations(delivery, contexts, sys),
      // The delivery plan's rows name their listeners, so the plan says which of
      // them a closed tenant may be handed.
      carriesOrigin && sys?.tenancy ? tenantBoundDestinations(delivery, contexts) : undefined,
      // Envelopes that waited go on in the order they came.
      new Map([
        ...oneAtATimeDestinations(delivery),
        ...received.flatMap((r) => r.takes.map(([, to]) => [to, [to]] as const)),
      ]),
      received.length === 0 ? undefined : queued.size > 0 ? "takeReceived" : "nothing",
    ),
  );
  return declareLocals(`${out.join("\n")}\n`, NODE_FILES.outbox);
}

/** The dispatcher that captures the durable events: the rows they owe are written in
 *  the transaction of the write that raised them, so they commit and roll back with it. */
function emitOutboxDispatcher(checksUnowed: boolean): string[] {
  return [
    `export function createOutboxDispatcher(inner: ${TT.DomainEventDispatcher}): ${TT.DomainEventDispatcher} {`,
    `  return {`,
    `    async dispatch(event: ${TT.Events}.DomainEvent, origin: unknown): Promise<void> {`,
    `      if (DURABLE_EVENT_TYPES.has(event.type))`,
    "        throw new Error(`${event.type} is recorded with the write that raises it, not dispatched`);",
    `      await inner.dispatch(event, origin);`,
    `    },`,
    `    async recordDurable(events: readonly ${TT.Events}.DomainEvent[], tx: unknown, origin: unknown): Promise<${TT.Events}.DomainEvent[]> {`,
    `      await ${store("recordOutbox")}(tx as ${TT.Db}, events.filter((e) => DURABLE_EVENT_TYPES.has(e.type)).flatMap((event) => deliveryRowsOf(event, origin)));`,
    `      ${checksUnowed ? "const dispatched =" : "return"} events.filter((e) => !DURABLE_EVENT_TYPES.has(e.type));`,
    ...(checksUnowed
      ? [
          `      // No row to write, but a number that does not fit is refused all the same.`,
          `      dispatched.forEach(storedEvent);`,
          `      return dispatched;`,
        ]
      : []),
    `    },`,
    `  };`,
    `}`,
  ];
}

/** The capture half of the delivery plan: per durable event type, the rows
 *  `deliveryRows` (`src/ir/plan/delivery.ts`) says its commit writes — one
 *  per listener or channel, with the listener's order key read off the event
 *  — and the destination whose row also streams the browser frame.  Every row
 *  of one raise shares one message id: the inbox claim key. */
function emitDeliveryTable(
  delivery: ReadonlyMap<string, readonly DeliveryRow[]>,
  /** `storedEventNames`. */
  keptAs: (event: string) => string,
  carriesOrigin: boolean,
  /** The event as the outbox stores it. */
  stored: string,
  /** The expression reading a captured event's origin. */
  originOf: string,
  queued: ReadonlySet<string> = new Set(),
  /** `messageIdOf` is read beside the consumed events too (`emitReceived`). */
  receives = false,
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
  if (consumedRows.length > 0 || receives) out.push(...messageIdOf());
  out.push(`/** The rows each durable event writes, one per listener or channel. */`);
  table("DELIVERY_TARGETS", raisedRows);
  if (consumedRows.length > 0) {
    out.push(`/** The listener rows the consumer writes for an event off a durable channel. */`);
    table("CONSUMED_TARGETS", consumedRows);
  }
  out.push(``);
  out.push(`/** The name each event is stored by, which says its context, always: it is the same`);
  out.push(` *  whatever other events this app has, so a stored row never changes its meaning. */`);
  out.push(`const STORED_AS: Readonly<Record<string, string>> = {`);
  for (const event of [...delivery.keys()].sort((a, b) => a.localeCompare(b)))
    out.push(`  ${eventAsKey(event)}: ${JSON.stringify(keptAs(event))},`);
  out.push(`};`);
  out.push(``);
  out.push(`/** The destination whose row also streams the browser frame. */`);
  out.push(`const FRAME_DESTINATION: Readonly<Record<string, string>> = {`);
  for (const [event, rows] of raisedRows) {
    const frame = frameDestination(rows);
    if (frame !== undefined) out.push(`  ${eventAsKey(keptAs(event))}: ${JSON.stringify(frame)},`);
  }
  out.push(`};`);
  out.push(``);
  // Without a sign-in no row names an origin.
  const given = carriesOrigin ? "given" : "_given";
  out.push(
    consumedRows.length > 0
      ? `function deliveryRowsOf(event: ${TT.Events}.DomainEvent, ${given}: unknown, targets = DELIVERY_TARGETS, messageId: string = ${T.randomUUID}()) {`
      : `function deliveryRowsOf(event: ${TT.Events}.DomainEvent, ${given}: unknown) {`,
  );
  if (consumedRows.length === 0) out.push(`  const messageId = ${T.randomUUID}();`);
  out.push(`  const type = STORED_AS[event.type]!;`);
  if (carriesOrigin) {
    out.push(`  const raisedIn = given as ${TT.EventOrigin} | null;`);
    out.push(`  const origin = ${originOf};`);
    out.push(`  const payload = { ...${stored}, type, ${DELIVERY_ENVELOPE.originKey}: origin };`);
  } else {
    out.push(`  const payload = { ...${stored}, type };`);
  }
  out.push(
    `  return (${consumedRows.length > 0 ? "targets" : "DELIVERY_TARGETS"}[event.type] ?? []).map((t) => {`,
  );
  out.push(`    const key = t.key?.(event);`);
  out.push(`    return {`);
  out.push(`      type,`);
  out.push(`      payload,`);
  out.push(`      messageId,`);
  out.push(`      kind: t.kind,`);
  out.push(`      destination: t.destination,`);
  out.push(`      orderKey: key === undefined || key === null ? null : String(key),`);
  if (carriesOrigin) {
    out.push(`      ${RUNTIME_ROW_TENANT}: origin?.tenant ?? null,`);
    out.push(`      origin,`);
  }
  out.push(`    };`);
  out.push(`  });`);
  out.push(`}`);
  if (consumedRows.length > 0) {
    out.push(
      ``,
      `/** A durably carried event off the broker: one row per local listener, under`,
      ` *  the envelope's message id the inbox claims, so each listener is retried and parked`,
      ` *  as a local one is.  False for an event with nothing to queue. */`,
      `export async function queueConsumedDelivery(db: ${TT.Db}, event: ${TT.Events}.DomainEvent, envelope: { readonly id: string; readonly source: string }, origin: unknown): Promise<boolean> {`,
      `  const rows = deliveryRowsOf(event, origin, CONSUMED_TARGETS, messageIdOf(envelope));`,
      `  if (rows.length === 0) return false;`,
      `  await ${store("recordOutbox")}(db, rows);`,
      `  return true;`,
      `}`,
    );
  }
  return out;
}

/** The most of an unknown type that is kept: no event has so long a name. */
const LONGEST_TYPE = 200;

/** An envelope of a type this version does not carry: how it is kept, and what the version
 *  that carries it makes of it. */
function emitReceived(
  received: readonly ReceivedChannel[],
  carriesOrigin: boolean,
  /** Some listener here hears a durably carried event. */
  hears: boolean,
): string[] {
  const envelope = refType(tsNamed(NODE_MODULES.channels, "EventEnvelope"));
  const work = `${refType(tsNamed(NODE_MODULES.work, "Work"))}<${TT.SystemScope}>`;
  return [
    `/** Where an envelope waits whose type this version does not carry, by its channel, and`,
    ` *  the context whose events that channel carries. */`,
    `const RECEIVED_AT: Readonly<Record<string, { readonly destination: string; readonly context: string }>> = {`,
    ...received.map(
      (r) =>
        `  ${JSON.stringify(r.address)}: { destination: ${JSON.stringify(r.destination)}, context: ${JSON.stringify(r.context)} },`,
    ),
    `};`,
    ``,
    `/** The destinations of those envelopes, and the types of the ones that parked and are`,
    ` *  logged: one line each, since an old version may see thousands. */`,
    `const WAITING: ReadonlySet<string> = new ${jsGlobal("Set")}(Object.values(RECEIVED_AT).map((at) => at.destination));`,
    `const loggedUnknown = new ${jsGlobal("Set")}<string>();`,
    ``,
    `/** Keeps \`envelope\` as it came off the channel \`address\`, for a version of this app`,
    ` *  that carries its type there: beside this one during a deploy, or after it. */`,
    `export async function keepEnvelope(db: ${TT.Db}, address: string, envelope: ${envelope}${carriesOrigin ? ", origin: unknown" : ""}): Promise<void> {`,
    `  if (typeof envelope.type !== "string") throw new Error("an envelope without a type");`,
    `  const at = RECEIVED_AT[address];`,
    `  if (at === undefined) throw new Error(\`no outbox keeps what comes off \${address}\`);`,
    `  const said = envelope.type.slice(0, ${LONGEST_TYPE});`,
    `  const type = said.includes(".") ? said : \`\${at.context}.\${said}\`;`,
    `  await ${store("recordOutbox")}(db, [`,
    `    {`,
    `      type,`,
    `      payload: { type, ${DELIVERY_ENVELOPE.receivedKey}: { address, envelope }${carriesOrigin ? `, ${DELIVERY_ENVELOPE.originKey}: origin` : ""} },`,
    `      messageId: messageIdOf(envelope),`,
    `      kind: ${JSON.stringify(RECEIVED_KIND)},`,
    `      destination: at.destination,`,
    `      orderKey: null,`,
    ...(carriesOrigin
      ? [
          `      ${RUNTIME_ROW_TENANT}: (origin as ${TT.EventOrigin} | null)?.tenant ?? null,`,
          `      origin,`,
        ]
      : []),
    `    },`,
    `  ]);`,
    `}`,
    ``,
    ...(hears
      ? [
          `/** A kept envelope, now that this version carries its type: one row per listener, as if`,
          ` *  it had just come off the broker.  None where nothing here hears it. */`,
          `async function takeReceived(work: ${work}, messageId: string, { address, envelope }: { address: string; envelope: ${envelope} }${carriesOrigin ? ", origin: unknown" : ""}): Promise<void> {`,
          `  let event: ${TT.Events}.DomainEvent | null;`,
          `  try {`,
          `    event = ${ref(tsNamed(NODE_MODULES.channels, "eventOffChannel"))}(address, envelope);`,
          `  } catch (err) {`,
          `    throw new UnreadableEvent(\`the \${envelope.type} that came off \${address} does not read\`, { cause: err });`,
          `  }`,
          `  if (event === null) return;`,
          `  const rows = deliveryRowsOf(event, ${carriesOrigin ? "origin" : "null"}, CONSUMED_TARGETS, messageId);`,
          `  await work.run((db) => ${store("recordOutbox")}(db, rows));`,
          `}`,
        ]
      : []),
  ];
}

/** `messageIdOf(envelope)`: what a row of a consumed event keeps as its message id, a
 *  uuid.  CloudEvents lets a sender choose any text, unique among its own events, so
 *  another id becomes the uuid its text and its sender always give: a redelivery is
 *  recognised, and two senders' `1` are two events. */
function messageIdOf(): string[] {
  return [
    `/** The envelope's id where that is a uuid, else the one its sender and id always give.`,
    ` *  Without an id nothing can recognise a second delivery, so it is a new event. */`,
    `function messageIdOf({ id, source }: { readonly id: string; readonly source: string }): string {`,
    `  if (!id) return ${T.randomUUID}();`,
    `  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return id;`,
    `  const hex = ${ref(tsNamed("node:crypto", "createHash"))}("sha256").update(JSON.stringify([source, id])).digest("hex");`,
    // Version 8: an id of the sender's own making.
    "  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;",
    `}`,
    ``,
  ];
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
export function relayIsolations(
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

const store = (name: string): string => ref(tsNamed(NODE_MODULES.outboxStore, name));

/** The relay: what `platform/outbox.store.ts` delivers, at this app's policy.
 *
 *  A message goes to the one listener or channel it names, in the
 *  transaction that marks it done, so a listener's effects, its inbox claim and the
 *  done mark commit together; `chain` builds the in-process dispatcher over the `work`
 *  of that transaction.
 *
 *  A failure takes the effects back, spends an attempt and backs the message off; at
 *  `maxAttempts` it parks (`dead_at`), which holds back the later ones of its key for
 *  that destination only.  One its own rule refuses, or whose event does not decode, would
 *  be refused again, and so would one to a closed tenant: it parks at once.  An unreachable broker is no fault of the message:
 *  it spends no attempt, and its destination rests. */
function emitRelay(
  carriesOrigin: boolean,
  isolations: ReadonlyMap<string, string>,
  /** Under a tenancy, where a delivery can be refused entry to a tenant: the
   *  destinations a closed tenant may be handed (`tenantBoundDestinations`). */
  tenantBound: ReadonlyMap<string, string> | undefined,
  /** `oneAtATimeDestinations`. */
  oneAtATime: ReadonlyMap<string, readonly string[]>,
  /** What a row that holds an envelope as it came is delivered by (`emitReceived`), where
   *  the app keeps one: "nothing" when no listener here hears any. */
  received: "takeReceived" | "nothing" | undefined,
): string[] {
  const stamps = tenantBound !== undefined && tenantBound.size > 0;
  const work = `${refType(tsNamed(NODE_MODULES.work, "Work"))}<${TT.SystemScope}>`;
  const pinned = [...isolations].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  const marks = [
    `${DELIVERY_ENVELOPE.eventIdKey}: message.messageId`,
    `${DELIVERY_ENVELOPE.destinationKey}: message.destination`,
    `${DELIVERY_ENVELOPE.frameKey}: FRAME_DESTINATION[message.type] === message.destination`,
  ].join(", ");
  const dispatched = (payload: string, origin: string): string =>
    `chain(work).dispatch({ ...decoded(message.type, ${payload}), ${marks} } as unknown as ${TT.Events}.DomainEvent, ${origin})`;
  return [
    ...(pinned.length > 0
      ? [
          `/** The isolation level the workflow of a listener destination pins. */`,
          `const DESTINATION_ISOLATION: Record<string, ${refType(tsNamed(NODE_MODULES.outboxStore, "OutboxIsolation"))}> = {`,
          ...pinned.map(([dest, level]) => `  ${JSON.stringify(dest)}: ${JSON.stringify(level)},`),
          `};`,
          ``,
        ]
      : []),
    ...(stamps
      ? [
          `/** The listeners whose whole reaction works in one tenant, by the event field`,
          ` *  that names it. */`,
          `const TENANT_BOUND: ReadonlyMap<string, string> = new ${jsGlobal("Map")}(${JSON.stringify([...tenantBound].sort())});`,
          ``,
        ]
      : []),
    ...(oneAtATime.size > 0
      ? [
          `/** The channels and folds: their messages go out one at a time.  The folds of one`,
          ` *  projection wait for each other. */`,
          `const ONE_AT_A_TIME: ReadonlyMap<string, readonly string[]> = new ${jsGlobal("Map")}(${JSON.stringify([...oneAtATime].sort(([a], [b]) => (a < b ? -1 : 1)))});`,
          ``,
        ]
      : []),
    `export function startOutboxRelay(`,
    `  connections: ${refType(tsNamed(NODE_MODULES.work, "Connections"))},`,
    `  chain: (work: ${work}) => ${TT.DomainEventDispatcher},`,
    `  /** \`database\`: the one whose outbox it drains, in an app with several. */`,
    `  opts: { intervalMs?: number; maxAttempts?: number; retryMs?: number; undeliveredMs?: number; purgeMs?: number; lanes?: number; database?: string } = {},`,
    `): () => void {`,
    `  const maxAttempts = opts.maxAttempts ?? outboxMaxAttempts();`,
    `  const retentionMs = outboxRetentionDays() * 86_400_000;`,
    `  const lettersKept = deadLetterRetentionDays();`,
    `  let lastPurge = Date.now();`,
    `  const outbox = <R>(body: (outbox: ReturnType<typeof ${store("openOutbox")}>) => Promise<R>): Promise<R> =>`,
    `    ${ref(tsNamed(NODE_MODULES.work, "withWork"))}(connections, ${ref(tsNamed(NODE_MODULES.store, "systemScope"))}("outbox relay"), ${T.deliveryOf}(${T.NoopDomainEventDispatcher}), (work) =>`,
    `      body(${store("openOutbox")}(opts.database === undefined ? work : work.on(opts.database))),`,
    `    );`,
    `  const relay: Omit<${refType(tsNamed(NODE_MODULES.outboxStore, "OutboxRelay"))}, "picked"> = {`,
    `    async send(message, work) {`,
    ...(received === "nothing"
      ? [
          `      // An envelope this version carries now, and nothing here hears.`,
          `      if (message.payload.${DELIVERY_ENVELOPE.receivedKey} !== undefined) return;`,
        ]
      : []),
    ...(carriesOrigin
      ? [
          `      const { ${DELIVERY_ENVELOPE.originKey}: origin, ...payload } = message.payload as Record<string, unknown> & {`,
          `        ${DELIVERY_ENVELOPE.originKey}?: ${TT.EventOrigin} | null;`,
          `      };`,
          `      await ${T.runInOwnContext}(origin?.causedBy ?? null, () =>`,
          ...(received === "takeReceived"
            ? [
                `        payload.${DELIVERY_ENVELOPE.receivedKey} === undefined ? ${dispatched("payload", "origin ?? null")} : takeReceived(work, message.messageId, payload.${DELIVERY_ENVELOPE.receivedKey} as Parameters<typeof takeReceived>[2], origin),`,
              ]
            : [`        ${dispatched("payload", "origin ?? null")},`]),
          `      );`,
        ]
      : [
          ...(received === "takeReceived"
            ? [
                `      const kept = message.payload.${DELIVERY_ENVELOPE.receivedKey};`,
                `      if (kept !== undefined) return takeReceived(work, message.messageId, kept as Parameters<typeof takeReceived>[2]);`,
              ]
            : []),
          `      await ${dispatched("message.payload", "null")};`,
        ]),
    `    },`,
    `    failed(message, err) {`,
    `      if (err instanceof Error && err.name === "BrokerUnavailableError") return undefined;`,
    `      const logged = LOGGED_IN_FULL.has(message.type);`,
    `      const error = ${T.letterText}(err, message.payload, logged, ${T.KNOWN_TEXTS});`,
    `      const said = logged ? ${T.failureText}(err) : error;`,
    `      const places = ${T.placesOf}(err);`,
    // The event reached its broker and no queue took it: the message waits.
    `      if (err instanceof Error && err.name === "UnroutedEventError") {`,
    `        ${OUTBOX_RELAY_ERROR_LOG}`,
    `        return { attempts: message.attempts, error, said, places: [], retryAt: new Date(Date.now() + ${OUTBOX_RELAY.unroutedRetryMs}) };`,
    `      }`,
    `      const attempts = message.attempts + 1;`,
    `      const forGood = err instanceof ${T.DomainError} || err instanceof ${T.InvariantError} || err instanceof UnreadableEvent${tenantBound === undefined ? "" : ' || (err as { refusedState?: string } | null)?.refusedState === "closed"'};`,
    `      const retryAt = forGood || attempts >= maxAttempts ? null : new Date(Date.now() + ${T.retryDelayMs}(attempts, opts.retryMs));`,
    ...(tenantBound === undefined
      ? [`      return { attempts, error, said, places, retryAt };`]
      : [
          `      const refused = err as { refusedTenant?: string; refusedState?: string } | null;`,
          `      const refusedTenant = refused?.refusedTenant;`,
          `      if (refusedTenant === undefined) return { attempts, error, said, places, retryAt };`,
          // A tenant-less delivery that is one closed tenant's alone parks as that
          // tenant's dead letter; one that has a tenant keeps it.  Never for a tenant
          // with no registry row, or a listener that does more than work in one tenant:
          // the raiser of the event would choose who reads it.
          ...(stamps
            ? [
                `      const bound = TENANT_BOUND.get(message.destination);`,
                `      const own = bound !== undefined && refusedTenant === String(message.payload[bound]) && refused?.refusedState === "closed";`,
              ]
            : []),
          `      const named = message.tenant === null && logged ? \`\${error} (tenant \${JSON.stringify(refusedTenant)})\` : error;`,
          `      return { attempts, error: named, said, places, retryAt, refusedTenant${stamps ? ", parksUnder: own ? refusedTenant : undefined" : ""} };`,
        ]),
    `    },`,
    `    parked(message, { attempts, said, places${tenantBound === undefined ? "" : ", refusedTenant"} }) {`,
    `      ${T.baseLogger}.warn({ event: "event_dead_lettered", id: message.id, type: message.type, destination: message.destination, attempts, error: said, at: places });`,
    ...(tenantBound === undefined
      ? []
      : [
          `      if (refusedTenant !== undefined) ${T.baseLogger}.${LogEvents.deliveryTenantBlocked.level}({ event: "${LogEvents.deliveryTenantBlocked.event}", tenant_context: refusedTenant, delivery_id: message.id, event_type: message.type });`,
        ]),
    `    },`,
    ...(pinned.length > 0
      ? [`    isolation: (destination) => DESTINATION_ISOLATION[destination],`]
      : []),
    `  };`,
    // The retention step: at most once per purge interval, and a failed one is logged and
    // retried at the next, never in the way of a delivery.
    `  const purge = async (): Promise<void> => {`,
    `    if (Date.now() - lastPurge < (opts.purgeMs ?? ${OUTBOX_PURGE_INTERVAL_SECONDS * 1000})) return;`,
    `    lastPurge = Date.now();`,
    `    try {`,
    `      await outbox((outbox) => outbox.prune(new Date(lastPurge - retentionMs)));`,
    `      if (lettersKept !== undefined) {`,
    `        const expired = await outbox((outbox) => outbox.expireLetters(new Date(lastPurge - lettersKept * 86_400_000)));`,
    `        const count = expired.reduce((sum, letters) => sum + letters.count, 0);`,
    `        if (count > 0) ${T.baseLogger}.${LogEvents.deadLettersExpired.level}({ event: "${LogEvents.deadLettersExpired.event}", count, events: Object.fromEntries(expired.map((letters) => [letters.type, letters.count])) });`,
    `      }`,
    `    } catch (err) {`,
    `      ${OUTBOX_RELAY_ERROR_LOG}`,
    `    }`,
    `  };`,
    // While the relay runs, its parked rows are counted on each scrape.
    `  const untrackParked = ${T.trackParkedDeliveries}(() => outbox((outbox) => outbox.parkedCounts()));`,
    `  const stop = ${T.startRelay}({`,
    `    lanes: opts.lanes ?? ${T.lanesFor}(${T.poolSize}()),`,
    `    intervalMs: opts.intervalMs ?? ${T.RELAY}.intervalMs,`,
    `    atOnce: ${oneAtATime.size > 0 ? `(destination) => ONE_AT_A_TIME.has(destination) ? 1 : ${T.RELAY}.lanesPerDestination` : `() => ${T.RELAY}.lanesPerDestination`},`,
    `    along: (destination) => ${oneAtATime.size > 0 ? "ONE_AT_A_TIME.get(destination) ?? " : ""}[destination],`,
    `    deliver: (busy, picked) => outbox((outbox) => outbox.deliver(busy, { ...relay, picked: (message) => picked(message.destination) })),`,
    `    async tidy() {`,
    `      await purge();`,
    `      const undelivered = await outbox((outbox) => outbox.parkUndeliverable(opts.undeliveredMs ?? ${T.RELAY}.undeliveredMs));`,
    ...(received === undefined
      ? [
          `      for (const message of undelivered) ${T.baseLogger}.warn({ event: "event_dead_lettered", ...message });`,
        ]
      : [
          `      for (const message of undelivered) {`,
          `        const unknown = message.destination !== null && WAITING.has(message.destination);`,
          `        if (unknown && loggedUnknown.has(message.type)) continue;`,
          `        if (unknown) loggedUnknown.add(message.type);`,
          `        ${T.baseLogger}.warn({ event: "event_dead_lettered", ...message });`,
          `      }`,
        ]),
    `    },`,
    `    failed(err) {`,
    `      ${OUTBOX_RELAY_ERROR_LOG}`,
    `    },`,
    `  });`,
    `  return () => {`,
    `    untrackParked();`,
    `    stop();`,
    `  };`,
    `}`,
  ];
}
