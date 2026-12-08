import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Elixir-vanilla backend — standalone (no-broker) transactional outbox
// (docs/channels.md). A durable channel
// (retention: log|work) with NO channelSource used to silently downgrade to
// at-most-once inline dispatch on elixir; now it gets crash-safe in-process
// delivery (parity with node/dotnet/python/java):
//   - `<App>.Platform.Channels.dispatch/2` records a durable event in _outbox
//     (the emit seams route through it) instead of fanning out inline;
//   - `<App>.Platform.LocalOutboxRelay` drains → decodes → broadcasts to the hosted
//     dispatcher post-commit, parking the row id for the saga marker.
// ---------------------------------------------------------------------------

/** Durable channel (retention: log) with NO channelSource — standalone. */
const STANDALONE = `system Acme { subdomain Sales { context Orders {
  aggregate Order with crudish { customerId: string  status: string
    operation place() { precondition status == "Draft"  status := "Placed"  emit OrderPlaced { order: id } } }
  repository Orders for Order {}
  event OrderPlaced { order: Order id }
  channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: log }
  workflow Fulfil { orderId: Order id  status: string  create(p: OrderPlaced) by p.order { status := "Pending" } }
} } storage pg { type: postgres }
  resource oState { for: Orders, kind: state, use: pg }
  deployable salesApi { platform: elixir design: coreComponents contexts: [Orders] dataSources: [oState] port: 4000 } }`;

/** Ephemeral channel — no durability, no outbox (at-most-once, byte-identical). */
const EPHEMERAL = STANDALONE.replace(
  "delivery: broadcast  retention: log",
  "delivery: broadcast  retention: ephemeral",
);

async function build(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

function file(files: Map<string, string>, suffix: string): string {
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  return key ? (files.get(key) ?? "") : "";
}

describe("elixir standalone (no-broker) outbox (M-T4.3)", () => {
  it("routes the emit seam through the standalone Channels tee", async () => {
    const files = await build(STANDALONE);
    // The context module's emit site records durable events via the tee.
    expect(file(files, "lib/sales_api/orders.ex")).toContain(
      "SalesApi.Platform.Channels.dispatch(loom_event_0, SalesApi.Orders.Dispatcher.AfterCommit)",
    );
    const tee = file(files, "lib/sales_api/platform/channels.ex");
    expect(tee).toContain('@durable MapSet.new(["OrderPlaced"])');
    // Durable → record into _outbox; ephemeral → the local dispatcher.
    expect(tee).toContain("if MapSet.member?(@durable, type) do");
    expect(tee).toContain("|> SalesApi.Platform.RepoRecords.insert!()");
    expect(tee).toContain("def encode_data(%SalesApi.Orders.Events.OrderPlaced{} = ev) do");
    expect(tee).toContain('def decode("OrderPlaced", data) do');
  });

  it("delivers drained rows to the hosted dispatcher via dispatch_from_relay", async () => {
    const files = await build(STANDALONE);
    const tee = file(files, "lib/sales_api/platform/channels.ex");
    expect(tee).toContain("def dispatch_from_relay(type, data) do");
    expect(tee).toContain(
      "Enum.each([SalesApi.Orders.Dispatcher], fn dispatcher -> dispatcher.dispatch(ev) end)",
    );
    const relay = file(files, "lib/sales_api/platform/local_outbox_relay.ex");
    expect(relay).toContain("defmodule SalesApi.Platform.LocalOutboxRelay do");
    // The row id rides the process dictionary → the consumer-inbox claim.
    expect(relay).toContain("Process.put(:event_id, row.id)");
    expect(relay).toContain(
      "SalesApi.Platform.Channels.dispatch_from_relay(row.type, row.payload)",
    );
    // The outbox Ecto schema + the supervision child.
    expect(file(files, "lib/sales_api/platform/loom_outbox.ex")).toContain('schema "_outbox" do');
    expect(file(files, "lib/sales_api/application.ex")).toContain(
      "SalesApi.Platform.LocalOutboxRelay",
    );
  });

  it("emits no outbox for an ephemeral channel (byte-identical at-most-once)", async () => {
    const files = await build(EPHEMERAL);
    expect(file(files, "lib/sales_api/platform/channels.ex")).toBe("");
    expect(file(files, "lib/sales_api/platform/local_outbox_relay.ex")).toBe("");
    expect(file(files, "lib/sales_api/platform/loom_outbox.ex")).toBe("");
    // The emit seam dispatches straight to the local dispatcher (no tee).
    expect(file(files, "lib/sales_api/orders.ex")).toContain(
      "SalesApi.Orders.Dispatcher.AfterCommit.dispatch(loom_event_0)",
    );
  });
});
