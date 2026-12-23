// In-process event dispatch (channels.md): the Hono backend turns each
// channel-routed `on(e: Event)` reactor / event-triggered `create(e: Event) by`
// starter into a handler function in `host/workflows.ts`, plus a
// `createInProcessDispatcher(db)` factory that routes emitted events to them —
// and `createApp` defaults its dispatcher to that factory instead of the
// no-op.  A channel-less project emits none of this (byte-identical, Noop).

import { describe, expect, it } from "vitest";
import { generateBackendFromFile } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";

async function generate(file: string): Promise<Map<string, string>> {
  return generateBackendFromFile(file, "node");
}

describe("in-process event dispatch emission", () => {
  it("emits create + on handlers and a dispatcher in host/workflows.ts", async () => {
    const files = await generate("test/fixtures/dispatch-sample.ddd");
    const wf = files.get("host/workflows.ts") ?? "";

    // create(OrderPlaced) starter + on(ShipmentRequested) continuation.
    expect(wf).toContain("export async function orderFulfillmentStartOrderPlaced(");
    expect(wf).toMatch(/p: Events\.OrderPlaced/);
    expect(wf).toContain("export async function orderFulfillmentOnShipmentRequested(");
    expect(wf).toMatch(/s: Events\.ShipmentRequested/);
    expect(wf).toContain("for (const ev of workflowEvents) await events.dispatch(ev);");

    // The dispatcher factory routes by event.type and passes itself (re-entrant).
    expect(wf).toContain("export function createInProcessDispatcher(");
    expect(wf).toMatch(
      /case "OrderPlaced": \{\s*const raised = opts\.raise\?\.\(dispatcher\) \?\? dispatcher;\s*const __destination = [^\n]*\n\s*if \(__destination === undefined \|\| __destination === "[^"]*"\) await runReactor\(opts, "orderFulfillmentStartOrderPlaced", event, \(\) => orderFulfillmentStartOrderPlaced\(db, raised, event\)\);/,
    );
    expect(wf).toMatch(
      /case "ShipmentRequested": \{\s*const raised = opts\.raise\?\.\(dispatcher\) \?\? dispatcher;\s*const __destination = [^\n]*\n\s*if \(__destination === undefined \|\| __destination === "[^"]*"\) await runReactor\(opts, "orderFulfillmentOnShipmentRequested", event, \(\) => orderFulfillmentOnShipmentRequested\(db, raised, event\)\);/,
    );
  });

  it("createApp defaults its dispatcher to the in-process factory", async () => {
    const files = await generate("test/fixtures/dispatch-sample.ddd");
    const idx = files.get("host/app.ts") ?? "";
    expect(idx).toContain(
      'import {\n  createInProcessDispatcher,\n  createOutboxDispatcher,\n  workflowsRoutes,\n} from "./workflows";',
    );
    // The fixture's channel is `delivery: broadcast`, so the default
    // dispatcher rides through the realtime SSE tee; its reactors are
    // listeners, so the outbox wraps the chain (listeners are durable on node).
    expect(idx).toContain(
      "events: DomainEventDispatcher = createOutboxDispatcher(db, realtimeTee(createInProcessDispatcher(db, { isolateReactorFailures: true, raise: (self) => createOutboxDispatcher(db, realtimeTee(self)) }))),",
    );
    // Noop import is dropped when the in-process dispatcher is wired.
    expect(idx).not.toContain("NoopDomainEventDispatcher");
  });

  it("emits no dispatch wiring for a channel-less project (byte-identical / Noop)", async () => {
    const files = await generate("examples/sales.ddd");
    const wf = files.get("host/workflows.ts") ?? "";
    const idx = files.get("host/app.ts") ?? "";
    expect(wf).not.toContain("createInProcessDispatcher");
    expect(idx).toContain("NoopDomainEventDispatcher");
    expect(idx).not.toContain("createInProcessDispatcher");
  });

  it("emits a persisted state table keyed by the correlation field (the drizzle schema)", async () => {
    const schema =
      nodeFile(await generate("test/fixtures/dispatch-sample.ddd"), "db/schema.ts") ?? "";
    // The system path places each context's tables in its own Postgres schema.
    expect(schema).toMatch(
      /export const orderFulfillments = fulfillmentSchema\.table\("order_fulfillments", \{/,
    );
    // guid correlation key → uuid, matching the migration's idColumnType.
    expect(schema).toMatch(/orderId: uuid\("order_id"\)\.primaryKey\(\)/);
    expect(schema).toMatch(/attempts: integer\("attempts"\)\.notNull\(\)/);
  });

  it("create starter loads-or-allocates (typed defaults), on continuation routes-or-drops+logs", async () => {
    const wf = (await generate("test/fixtures/dispatch-sample.ddd")).get("host/workflows.ts") ?? "";
    // load/save helpers + the row type.
    expect(wf).toContain(
      "type OrderFulfillmentState = typeof schema.orderFulfillments.$inferInsert;",
    );
    expect(wf).toMatch(/eq\(schema\.orderFulfillments\.orderId, key\)/);
    expect(wf).toMatch(/\.onConflictDoUpdate\(\{ target: schema\.orderFulfillments\.orderId/);

    // create: load-or-allocate with a TYPED default for the required saga
    // state (`attempts: int` → 0), no cast; saves the row.
    const start = wf.slice(wf.indexOf("orderFulfillmentStartOrderPlaced"));
    expect(start).toMatch(/const __key = p\.order;/);
    expect(start).toMatch(
      /const state = \(await loadOrderFulfillment\(db, __key\)\) \?\? \{ orderId: __key, attempts: 0 \};/,
    );
    expect(start).toContain("await saveOrderFulfillment(db, state);");

    // on: route-to-existing, else drop + log `event_unrouted`.
    const onH = wf.slice(wf.indexOf("orderFulfillmentOnShipmentRequested"));
    expect(onH).toMatch(/const state = await loadOrderFulfillment\(db, __key\);/);
    expect(onH).toMatch(/if \(!state\) \{/);
    expect(onH).toMatch(
      /requestLog\(\)\.warn\(\{ event: "event_unrouted", workflow: "OrderFulfillment", event_type: "ShipmentRequested", key: __key \}\);/,
    );
    // The `requestLog` import is wired at the file top.
    expect(wf).toContain('import { requestLog } from "../platform/obs/als";');
  });
});
