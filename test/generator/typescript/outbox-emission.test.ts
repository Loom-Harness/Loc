// Transactional-outbox tier (docs/channels.md): a channel with
// `retention: log | work` makes its carried events durable — createApp's
// default dispatcher records them in `_outbox` (instead of dispatching
// inline) and boot.ts starts a polling relay that drains undispatched rows
// through the in-process dispatcher (at-least-once; dead-letter after N
// attempts via the `event_dead_lettered` catalog event).  An `ephemeral`
// channel keeps the at-most-once inline path byte-identically.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectEmitted } from "../../_helpers/emitted.js";
import { generateBackendFromFile } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..", "..");

async function generate(file: string): Promise<Map<string, string>> {
  return generateBackendFromFile(file, "node");
}

describe("transactional outbox emission (retention: log)", () => {
  it("emits the _outbox table, the outbox dispatcher, and the relay", async () => {
    const files = await generate("test/fixtures/outbox-sample.ddd");
    const schema = nodeFile(files, "db/schema.ts") ?? "";
    expect(schema).toContain('export const outbox = fulfillmentSchema.table("__outbox", {');
    expect(schema).toContain('dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),');

    const wf = files.get("host/workflows.ts") ?? "";
    expect(wf).toContain(
      'export const DURABLE_EVENT_TYPES: ReadonlySet<string> = new Set(["OrderPlaced", "ShipmentRequested"]);',
    );
    expect(wf).toContain("export function createOutboxDispatcher(");
    expect(wf).toContain("if (rows.length > 0) await db.insert(schema.outbox).values(rows);");
    expect(wf).toContain("export function startOutboxRelay(");
    // The relay's schedule is kit source, copied verbatim into the project.
    expect(files.get("platform/outbox/relay-loop.ts")).toBe(
      fs.readFileSync(path.join(root, "kit/node/platform/outbox/relay-loop.ts"), "utf8"),
    );
    expect(wf).toContain("return startRelayLoop(drain, intervalMs);");
    expect(wf).toContain("where d.dispatched_at is null and d.dead_at is null");
    expect(wf).toContain('event: "event_dead_lettered"');
    // A poll failure is logged and retried next tick, never an unhandled
    // rejection from the interval callback.
    expect(wf).toMatch(
      /\n {4}\} catch \(err\) \{\n {6}baseLogger\.warn\(\{ event: "outbox_relay_error"[^\n]*\n {6}return false;\n {4}\} finally \{\n {6}draining = false;/,
    );
  });

  it("createApp defaults to the outbox-wrapped dispatcher; index starts/stops the relay", async () => {
    const files = await generate("test/fixtures/outbox-sample.ddd");
    const idx = files.get("host/app.ts") ?? "";
    // The fixture's channel is `delivery: broadcast`, so the in-process leg
    // rides through the realtime tee (durable events reach SSE via the relay).
    expect(idx).toContain(
      "events: DomainEventDispatcher = createOutboxDispatcher(db, realtimeTee(createInProcessDispatcher(db, { isolateReactorFailures: true, raise: (self) => createOutboxDispatcher(db, realtimeTee(self)) }))),",
    );
    const boot = files.get("host/boot.ts") ?? "";
    // Absence: nothing on this boot reads a shared dispatcher instance.
    expect(boot).not.toContain("const inProcessEvents");
    expect(boot).toContain(
      "const stopOutboxRelay = startOutboxRelay(db, (handle) => realtimeTee(createInProcessDispatcher(handle, { raise: raisedOn(handle) })));",
    );
    expect(boot).toContain("stopOutboxRelay();");
  });

  it("an ephemeral channel's in-process listeners are still delivered through the outbox", async () => {
    // Listeners are durable by default on node: the fixture's saga reactors
    // consume events no broker carries, so the channel's `ephemeral` retention
    // does not keep them at most once.
    const files = await generate("test/fixtures/dispatch-sample.ddd");
    expect(nodeFile(files, "db/schema.ts") ?? "").toContain("_outbox");
    expect(files.get("host/workflows.ts") ?? "").toContain("createOutboxDispatcher");
    expect(files.get("host/app.ts") ?? "").toContain(
      "events: DomainEventDispatcher = createOutboxDispatcher(db, realtimeTee(createInProcessDispatcher(db, { isolateReactorFailures: true, raise: (self) => createOutboxDispatcher(db, realtimeTee(self)) }))),",
    );
    expect(files.get("host/boot.ts") ?? "").toContain("startOutboxRelay");
  });

  it("an event no listener consumes keeps the inline path (no outbox)", async () => {
    const files = await generate("examples/sales.ddd");
    expect(nodeFile(files, "db/schema.ts") ?? "").not.toContain("_outbox");
    expect(files.get("host/boot.ts") ?? "").not.toContain("startOutboxRelay");
  });
});

import { dotnetFile, dotnetHas } from "../../_helpers/dotnet-layout.js";
// ─── .NET slice (T3.8 slice 2) ──────────────────────────────────────────────
import { generateBackendFiles } from "../../_helpers/generate.js";

describe("transactional outbox emission — .NET (retention: log)", () => {
  async function dotnetFiles(file: string): Promise<Map<string, string>> {
    return generateBackendFiles(
      withPlurals(fs.readFileSync(path.join(root, file), "utf8")),
      "dotnet",
    );
  }

  it("emits the OutboxMessage entity, dispatcher, relay, DbSet, and registrations", async () => {
    const files = await dotnetFiles("test/fixtures/outbox-sample.ddd");
    expect(dotnetFile(files, "Infrastructure/Persistence/OutboxMessage.cs")).toContain(
      'builder.ToTable("_outbox");',
    );
    const disp = dotnetFile(files, "Infrastructure/Events/OutboxDomainEventDispatcher.cs") ?? "";
    expect(disp).toContain(
      'private static readonly HashSet<string> DurableEventTypes = new() { "OrderPlaced", "ShipmentRequested" };',
    );
    expect(disp).toContain("_db.LoomOutbox.Add(new OutboxMessage");
    const relay = dotnetFile(files, "Infrastructure/Events/OutboxRelayService.cs") ?? "";
    expect(relay).toContain("public sealed class OutboxRelayService : BackgroundService");
    expect(relay).toContain(
      '"OrderPlaced" => (IDomainEvent?)JsonSerializer.Deserialize<OrderPlaced>(payload),',
    );
    expect(relay).toContain('"event_dead_lettered"');
    expect(dotnetFile(files, "Infrastructure/Persistence/AppDbContext.cs")).toContain(
      "DbSet<OutboxMessage> LoomOutbox",
    );
    const prog = dotnetFile(files, "Program.cs") ?? "";
    // The fixture's channel is `delivery: broadcast`, so IDomainEventDispatcher
    // is the realtime tee wrapping the outbox dispatcher (as on Hono above).
    expect(prog).toContain("builder.Services.AddScoped<OutboxDomainEventDispatcher>();");
    expect(prog).toContain(
      "new RealtimeDomainEventDispatcher(sp.GetRequiredService<OutboxDomainEventDispatcher>(),",
    );
    expect(prog).toContain("builder.Services.AddHostedService<OutboxRelayService>();");
  });

  it("an ephemeral channel keeps the plain in-process registration (no outbox)", async () => {
    const files = await dotnetFiles("test/fixtures/dispatch-sample.ddd");
    expect(dotnetHas(files, "Infrastructure/Events/OutboxDomainEventDispatcher.cs")).toBe(false);
    const prog = dotnetFile(files, "Program.cs") ?? "";
    expect(prog).not.toContain("OutboxDomainEventDispatcher");
    expect(prog).toContain(
      "new RealtimeDomainEventDispatcher(sp.GetRequiredService<InProcessDomainEventDispatcher>(),",
    );
  });
});

// ─── Consumer inbox (D-CONSUMER-INBOX) ───────────────────────────────────────
// Under a durable channel the relay redelivers at-least-once, so each handler
// claims the delivery in the consumer inbox in its transaction
// (D-CONSUMER-INBOX); the saga row carries no marker column.  Ephemeral
// contexts claim nothing.

describe("consumer inbox — Hono", () => {
  it("handlers claim in the consumer inbox; the relay threads the row id; no marker column", async () => {
    const files = await generate("test/fixtures/outbox-sample.ddd");
    expect(nodeFile(files, "db/schema.ts") ?? "").not.toContain("last_event_id");
    const wf = files.get("host/workflows.ts") ?? "";
    expect(wf).toContain("const __eventId = (p as { __eventId?: string }).__eventId;");
    expect(wf).not.toContain("lastEventId");
    expect(wf).toContain(
      "{ ...reviveRelayed(row.type, row.payload as Record<string, unknown>), __eventId: row.message_id, __destination: row.destination",
    );
  });

  it("an ephemeral channel's listeners claim in the consumer inbox too; no marker column", async () => {
    const files = await generate("test/fixtures/dispatch-sample.ddd");
    expect(nodeFile(files, "db/schema.ts") ?? "").not.toContain("last_event_id");
    // The listeners are outbox-delivered on node, so each handler claims its delivery.
    expect(files.get("host/workflows.ts") ?? "").toContain("const __eventId");
  });
});

describe("consumer inbox — .NET", () => {
  async function dotnetFiles2(file: string): Promise<Map<string, string>> {
    return generateBackendFiles(
      withPlurals(fs.readFileSync(path.join(root, file), "utf8")),
      "dotnet",
    );
  }

  it("OutboxDelivery AsyncLocal + handler claim; the state entity carries no marker", async () => {
    const files = await dotnetFiles2("test/fixtures/outbox-sample.ddd");
    expect(
      dotnetFile(files, "Infrastructure/Persistence/Workflows/OrderFulfillmentState.cs"),
    ).not.toContain("LastEventId");
    const delivery = dotnetFile(files, "Domain/Common/OutboxDelivery.cs") ?? "";
    expect(delivery).toContain("private static readonly AsyncLocal<string?> _currentEventId");
    const relay = dotnetFile(files, "Infrastructure/Events/OutboxRelayService.cs") ?? "";
    expect(relay).toContain("OutboxDelivery.CurrentEventId = row.Id.ToString();");
    expect(relay).toContain("OutboxDelivery.CurrentEventId = null;");
    const handler = expectEmitted(
      files,
      "Application/Workflows/OrderFulfillmentOnShipmentRequestedHandler.cs",
    );
    expect(handler).not.toContain("LastEventId");
  });

  it("an ephemeral channel emits no marker nor OutboxDelivery", async () => {
    const files = await dotnetFiles2("test/fixtures/dispatch-sample.ddd");
    expect(dotnetHas(files, "Domain/Common/OutboxDelivery.cs")).toBe(false);
    expect(
      dotnetFile(files, "Infrastructure/Persistence/Workflows/OrderFulfillmentState.cs"),
    ).not.toContain("LastEventId");
  });
});
