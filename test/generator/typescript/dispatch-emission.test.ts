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
    expect(wf).toContain("await work.raise(raisedBy(work.caller, workflowEvents));");

    // The dispatcher factory routes by event.type and passes itself (re-entrant).
    expect(wf).toContain("export function createInProcessDispatcher(");
    // Only the ephemeral `Lifecycle` carries the events, so their reactors are
    // at most once: dispatched inline, with no delivery-row destination.
    expect(wf).toMatch(
      /case "OrderPlaced": \{\s*const raised = opts\.raise\?\.\(dispatcher\) \?\? dispatcher;\s*await runReactor\(opts, "orderFulfillmentStartOrderPlaced", event, \(\) => reacting\(db, raised, "OrderPlaced starts OrderFulfillment", \(work\) => orderFulfillmentStartOrderPlaced\(work, event\)\)\);/,
    );
    expect(wf).toMatch(
      /case "ShipmentRequested": \{\s*const raised = opts\.raise\?\.\(dispatcher\) \?\? dispatcher;\s*await runReactor\(opts, "orderFulfillmentOnShipmentRequested", event, \(\) => reacting\(db, raised, "ShipmentRequested continues OrderFulfillment", \(work\) => orderFulfillmentOnShipmentRequested\(work, event\)\)\);/,
    );
  });

  it("createApp defaults its dispatcher to the in-process factory", async () => {
    const files = await generate("test/fixtures/dispatch-sample.ddd");
    const idx = files.get("host/app.ts") ?? "";
    expect(idx).toContain(
      'import {\n  createInProcessDispatcher,\n  workflowsRoutes,\n} from "./workflows";',
    );
    // The fixture's channel is `delivery: broadcast`, so the default
    // dispatcher rides through the realtime SSE tee; it is `ephemeral` and
    // the only carrier, so no outbox wraps the chain (at-most-once listeners).
    expect(idx).toContain(
      "events: DomainEventDispatcher = realtimeTee(createInProcessDispatcher(db, { isolateReactorFailures: true, raise: (self) => realtimeTee(self) })),",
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

  it("create starter allocates once per key (typed defaults), on continuation routes-or-drops+logs", async () => {
    const files = await generate("test/fixtures/dispatch-sample.ddd");
    const wf = files.get("host/workflows.ts") ?? "";
    // The instances' store: load/save + the row type.
    const store = files.get("host/workflows.store.ts") ?? "";
    expect(store).toContain(
      "type OrderFulfillmentState = typeof schema.orderFulfillments.$inferInsert & { orderId: Ids.OrderId };",
    );
    expect(store).toMatch(/eq\(schema\.orderFulfillments\.orderId, key\)/);
    expect(store).toMatch(/\.onConflictDoUpdate\(\{ target: schema\.orderFulfillments\.orderId/);

    // create: skip a key that has an instance, else allocate with a TYPED default for the required saga
    // state (`attempts: int` → 0), no cast; saves the row.
    const start = wf.slice(wf.indexOf("orderFulfillmentStartOrderPlaced"));
    expect(start).toMatch(/const key = p\.order;/);
    expect(start).toMatch(/const found = await run\.load\(key\);\s*if \(found\) \{/);
    expect(start).toContain("const state: OrderFulfillmentState = { orderId: key, attempts: 0 };");
    expect(start).toContain("await run.save(state);");

    // on: route-to-existing, else drop + log `event_unrouted`.
    const onH = wf.slice(wf.indexOf("orderFulfillmentOnShipmentRequested"));
    expect(onH).toMatch(/const state = await run\.load\(key\);/);
    expect(onH).toMatch(/if \(!state\) \{/);
    expect(onH).toMatch(
      /requestLog\(\)\.warn\(\{ event: "event_unrouted", workflow: "OrderFulfillment", event_type: "ShipmentRequested", key: key \}\);/,
    );
    // The `requestLog` import is wired at the file top.
    expect(wf).toContain('import { requestLog } from "../platform/obs/als";');
  });
});
