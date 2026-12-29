// Realtime SSE wire (channels.md, Part I): events carried by a
// `delivery: broadcast` channel stream to connected browsers.  The Hono
// backend emits `host/realtime.ts` (REALTIME_EVENT_TYPES + publishRealtime +
// realtimeTee + GET /realtime/events via streamSSE) and createApp wraps its
// default dispatcher in the tee; the React generator emits the matching
// `src/api/realtime.ts` EventSource client when the targeted backend is
// Hono.  A project with no broadcast channel keeps its output byte-identical
// (no realtime file, no tee, no mount).
//
// v1 topology is broadcast-to-all (no rooms / edge relay / policy router —
// those layer on the authorization work).  The authorized read remains the
// gate: clients refetch through the API rather than trust payloads.

import { describe, expect, it } from "vitest";
import {
  generateBackendFromFile,
  generateBackendFromSource,
  generateSystemFiles,
} from "../../_helpers/generate.js";

async function generate(file: string): Promise<Map<string, string>> {
  return generateBackendFromFile(file, "node");
}

describe("realtime SSE wire — Hono (delivery: broadcast)", () => {
  it("emits host/realtime.ts with the event-type set, the tee, and the SSE route", async () => {
    const files = await generate("test/fixtures/dispatch-sample.ddd");
    const rt = files.get("host/realtime.ts") ?? "";
    expect(rt).toContain(
      'export const REALTIME_EVENT_TYPES: ReadonlySet<string> = new Set(["OrderPlaced", "ShipmentRequested"]);',
    );
    expect(rt).toContain("export function publishRealtime(event: Events.DomainEvent): void {");
    expect(rt).toContain("if (!REALTIME_EVENT_TYPES.has(event.type)) return;");
    expect(rt).toContain(
      "export function realtimeTee(inner: DomainEventDispatcher): DomainEventDispatcher {",
    );
    expect(rt).toContain('import { streamSSE } from "hono/streaming";');
    expect(rt).toContain("sseEvent(stream, event.type, frameWire(event));");
    expect(rt).toContain('await stream.writeSSE({ data: "", event: "ping" });');
  });

  it("createApp tees its default dispatcher and mounts /realtime", async () => {
    const files = await generate("test/fixtures/dispatch-sample.ddd");
    const idx = files.get("host/app.ts") ?? "";
    expect(idx).toContain('import {\n  realtimeRoutes,\n  realtimeTee,\n} from "./realtime";');
    // Only the ephemeral channel carries the fixture's events, so its
    // reactors are at most once: the tee wraps the in-process dispatcher, with
    // no outbox around it.
    expect(idx).toContain(
      "events: DomainEventDispatcher = realtimeTee(createInProcessDispatcher(db, { isolateReactorFailures: true, raise: (self) => realtimeTee(self) })),",
    );
    expect(idx).toContain('app.route("/api/realtime", realtimeRoutes());');
  });

  it("a durable broadcast channel composes outbox → tee → in-process (relay included)", async () => {
    const files = await generate("test/fixtures/outbox-sample.ddd");
    expect(files.get("host/app.ts") ?? "").toContain(
      "events: DomainEventDispatcher = createOutboxDispatcher(db, realtimeTee(createInProcessDispatcher(db, { isolateReactorFailures: true, raise: (self) => createOutboxDispatcher(db, realtimeTee(self)) }))),",
    );
    // The relay's inner dispatcher rides through the tee too, so relayed
    // (durable) events also reach connected SSE subscribers.
    const boot = files.get("host/boot.ts") ?? "";
    expect(boot).toContain('import { realtimeTee } from "./realtime";');
    // Absence: nothing on this boot reads a shared dispatcher instance.
    expect(boot).not.toContain("const inProcessEvents");
    expect(boot).toContain(
      "const stopOutboxRelay = startOutboxRelay(db, (handle) => realtimeTee(createInProcessDispatcher(handle, { raise: raisedOn(handle) })));",
    );
  });

  it("a project with no broadcast channel keeps the wire-free output", async () => {
    const files = await generate("examples/sales.ddd");
    expect(files.has("host/realtime.ts")).toBe(false);
    const idx = files.get("host/app.ts") ?? "";
    expect(idx).not.toContain("realtimeTee");
    expect(idx).not.toContain("/realtime");
  });
});

// ─── Rooms + policy-derived routing v1 (tenant-scoped delivery) ─────────────

const TENANT_REALTIME_SYSTEM = `
system TenantRealtime {
  roles { doctor }
  user { id: guid  tenantId: Organization id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Organization
  context Fulfillment has handlers {
    aggregate Order is tenantOwned, optimisticallyConcurrent has crud { status: string }
    aggregate Plan is optimisticallyConcurrent, has crud { code: string }
    aggregate Organization is optimisticallyConcurrent, has crud { name: string }

    published event OrderPlaced is tenantOwned { order: Order id, at: datetime }
    event PlanPublished { plan: Plan id, at: datetime }

    channel Lifecycle {
      carries: [OrderPlaced, PlanPublished]
      delivery: broadcast
      retention: ephemeral
    }
    policy { write Organization requires currentUser.isSystem }
  }
  }
  api FulfillmentApi has routes(of: Core)
  storage primary { type: postgres }
  resource coreState { for: Fulfillment, kind: state, use: primary }
  deployable backend {
    platform: node
    contexts: [Fulfillment]
    dataSources: [coreState]
    serves: FulfillmentApi
    port: 3000
    auth: required
    tenant: user.tenantId
  }
}

language Domain { term Order { plural: Orders } term Plan { plural: Plans } term Organization { plural: Organizations } }
`;

describe("realtime rooms — Hono (tenant-scoped delivery)", () => {
  async function backendRealtime(source: string): Promise<string> {
    const files = await generateSystemFiles(source);
    const key = [...files.keys()].find((k) => k.endsWith("backend/host/realtime.ts"));
    expect(key, "backend realtime.ts emitted").toBeTruthy();
    return files.get(key ?? "") ?? "";
  }

  it("keys the registry by tenant and scopes only tenantOwned-referencing events", async () => {
    const rt = await backendRealtime(TENANT_REALTIME_SYSTEM);
    // Both carried events are UI-observable...
    expect(rt).toContain(
      'export const REALTIME_EVENT_TYPES: ReadonlySet<string> = new Set(["OrderPlaced", "PlanPublished"]);',
    );
    // ...but only OrderPlaced references the tenant-owned Order — PlanPublished
    // references the crossTenant Plan, so it stays a global broadcast.
    expect(rt).toContain(
      'const TENANT_SCOPED_EVENT_TYPES: ReadonlySet<string> = new Set(["OrderPlaced"]);',
    );
    expect(rt).toContain('OrderPlaced: ["order"],');
    // The tenant room key comes from the ambient principal at publish and the
    // verified principal at connect.
    expect(rt).toContain('import { requestContext } from "../platform/obs/als";');
    expect(rt).toContain("const rooms = new Map<string, Set<Subscriber>>();");
    expect(rt).toContain("function ambientTenant(): string | undefined {");
    expect(rt).toContain(
      "return orgOf(requestContext()?.currentUser as RoomPrincipal | undefined);",
    );
    // Publish routes tenant-scoped events to the emitter's room, never all.
    expect(rt).toContain("if (!TENANT_SCOPED_EVENT_TYPES.has(event.type)) {");
    expect(rt).toContain("const room = rooms.get(tenant);");
    // Connect derives the room from the verified principal (never client-supplied).
    expect(rt).toMatch(/requestWork\(c\)\.caller/);
    expect(rt).toContain("const room = tenant !== undefined ? roomFor(tenant) : undefined;");
  });

  it("an untenanted broadcast context keeps the v1 wire byte-identical (no rooms)", async () => {
    const rt = await backendRealtime(REALTIME_SYSTEM);
    expect(rt).not.toContain("TENANT_SCOPED_EVENT_TYPES");
    expect(rt).not.toContain("const rooms = new Map");
    expect(rt).not.toContain("requestContext");
    // The v1 broadcast body is preserved verbatim.
    expect(rt).toContain("const subscribers = new Set<Subscriber>();");
    expect(rt).toContain("for (const s of subscribers) s(event);");
    expect(rt).toContain("v1 is broadcast-to-all (no rooms); the");
  });
});

// ─── React client ────────────────────────────────────────────────────────────

const REALTIME_SYSTEM = `
system RealtimeShop {
  subdomain Shipping {
  context Fulfillment has handlers {
    aggregate Order is optimisticallyConcurrent {
      customerId: string  status: string  total: int
      derived display: string = customerId
    }
    aggregate Shipment is optimisticallyConcurrent {
      orderRef: Order id
      status: string
      operation markTracked() { status := "Tracked" }
    }

    published event OrderPlaced is tenantOwned { order: Order id, at: datetime }
    event ShipmentRequested is tenantOwned { shipment: Shipment id, order: Order id, at: datetime }

    channel Lifecycle {
      carries: [OrderPlaced, ShipmentRequested]
      delivery: broadcast
      retention: ephemeral
    }

    command CreateShipment { orderRef: Order id  status: string }
    commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
      let o = Shipment.create(orderRef: cmd.orderRef, status: cmd.status)
      return o.id
    }

    workflow OrderFulfillment {
      orderId: Order id
      create(p: OrderPlaced) by p.order {
        let ship: Shipment id = send CreateShipment { orderRef: p.order, status: "Pending" }
        emit ShipmentRequested { shipment: ship, order: p.order, at: now() }
      }
      on(s: ShipmentRequested) by s.order {
        send MarkTracked { id: s.shipment }
      }
    }
  }
  }
  api FulfillmentApi has routes(of: Shipping)
  ui WebApp {
    page Home { route: "/" body: Heading { "hi" } }
  }
  storage primary { type: postgres }
  resource fulfillmentState { for: Fulfillment, kind: state, use: primary }
  deployable backend {
    platform: node
    contexts: [Fulfillment]
    dataSources: [fulfillmentState]
    serves: FulfillmentApi
    port: 3000
  }
  deployable webApp {
    platform: web
    design: mantine
    targets: backend
    ui: WebApp
    port: 3001
  }
}

language Domain { term Order { plural: Orders } term Shipment { plural: Shipments } term OrderFulfillment { plural: OrderFulfillments } }
`;

describe("realtime SSE client — React", () => {
  it("emits src/api/realtime.ts when the targeted Hono backend has a broadcast channel", async () => {
    const files = await generateSystemFiles(REALTIME_SYSTEM);
    const key = [...files.keys()].find((k) => k.endsWith("web_app/src/api/realtime.ts"));
    expect(key, "react realtime client emitted").toBeTruthy();
    const client = files.get(key ?? "") ?? "";
    expect(client).toContain(
      'export const REALTIME_EVENT_TYPES = ["OrderPlaced", "ShipmentRequested"] as const;',
    );
    expect(client).toContain(
      "export function subscribeRealtime(onEvent: (event: RealtimeEvent) => void): () => void {",
    );
    // The react config module exports `API_BASE_URL` (the shared
    // `src/util/api-base.ts` emitter), so the realtime client imports + uses
    // that symbol — matching svelte/vue, not the historical `API_BASE`.
    expect(client).toContain('import { API_BASE_URL } from "./config";');
    expect(client).toContain("new EventSource(`${API_BASE_URL}/realtime/events`)");
    expect(client).toContain(
      "for (const t of REALTIME_EVENT_TYPES) source.addEventListener(t, handler);",
    );
    expect(client).toContain("return () => source.close();");
    // The backend side of the same system carries the wire.
    expect([...files.keys()].some((k) => k.endsWith("backend/host/realtime.ts"))).toBe(true);
  });

  it("emits no client when the system has no broadcast channel", async () => {
    const files = await generateSystemFiles(
      REALTIME_SYSTEM.replace("delivery: broadcast", "delivery: queue"),
    );
    expect([...files.keys()].some((k) => k.endsWith("/src/api/realtime.ts"))).toBe(false);
    expect([...files.keys()].some((k) => k.endsWith("/host/realtime.ts"))).toBe(false);
  });
});

// ─── Live-event handlers (`channel` / `on` ui surface) ──────────────────────

const HANDLERS_UI = `
  ui WebApp {
    on Fulfillment.OrderPlaced(e) { toast("Order " + e.order + " placed") }
    page Home { route: "/" body: Heading { "hi" } }
  }`;

const HANDLERS_SYSTEM = REALTIME_SYSTEM.replace(
  / {2}ui WebApp \{[\s\S]*?\n {2}\}/,
  HANDLERS_UI.trimStart().replace(/^/, "  "),
);

describe("realtime live-event handlers — React (`on <channel>.<Event>`)", () => {
  it("emits RealtimeHandlers.tsx with the pack toast and mounts it in App", async () => {
    const files = await generateSystemFiles(HANDLERS_SYSTEM);
    const key = [...files.keys()].find((k) =>
      k.endsWith("web_app/src/components/RealtimeHandlers.tsx"),
    );
    expect(key, "RealtimeHandlers emitted").toBeTruthy();
    const rh = files.get(key ?? "") ?? "";
    expect(rh).toContain('import { subscribeRealtime } from "../api/realtime";');
    // Default design is mantine — the pack's `realtime-toast` template.
    expect(rh).toContain('import { notifications } from "@mantine/notifications";');
    expect(rh).toContain('case "OrderPlaced":');
    expect(rh).toContain(
      'notifications.show({ message: "Order " + String(event.order ?? "") + " placed" });',
    );
    const app = files.get(key!.replace("src/components/RealtimeHandlers.tsx", "src/App.tsx")) ?? "";
    expect(app).toContain('import { RealtimeHandlers } from "./components/RealtimeHandlers";');
    expect(app).toContain("<RealtimeHandlers />");
  });

  it("a ui without handlers gets no component and an unchanged App shell", async () => {
    const files = await generateSystemFiles(REALTIME_SYSTEM);
    expect([...files.keys()].some((k) => k.endsWith("/RealtimeHandlers.tsx"))).toBe(false);
    const appKey = [...files.keys()].find((k) => k.endsWith("web_app/src/App.tsx"));
    expect(files.get(appKey ?? "") ?? "").not.toContain("RealtimeHandlers");
  });

  it("a `refetch(Order)` handler invalidates the aggregate's query cache", async () => {
    // Same `["orders"]` key `useCreateOrder`/`useDeleteOrder` invalidate on
    // success — a realtime event refetches through the identical cache entry.
    const refetchUi = HANDLERS_UI.replace(
      'on Fulfillment.OrderPlaced(e) { toast("Order " + e.order + " placed") }',
      'on Fulfillment.OrderPlaced(e) { toast("Order " + e.order + " placed") refetch(Order) }',
    );
    const system = REALTIME_SYSTEM.replace(
      / {2}ui WebApp \{[\s\S]*?\n {2}\}/,
      refetchUi.trimStart().replace(/^/, "  "),
    );
    const files = await generateSystemFiles(system);
    const key = [...files.keys()].find((k) =>
      k.endsWith("web_app/src/components/RealtimeHandlers.tsx"),
    );
    const rh = files.get(key ?? "") ?? "";
    expect(rh).toContain('import { useQueryClient } from "@tanstack/react-query";');
    expect(rh).toContain("const queryClient = useQueryClient();");
    expect(rh).toContain('case "OrderPlaced":');
    expect(rh).toContain('queryClient.invalidateQueries({ queryKey: ["orders"] });');
  });
});

// String tier (no booted SSE leg observes the frame): a tagged or masked event
// field must not be written to a browser connection; absence of the field in
// the frame is the claim.
describe("realtime SSE wire — redacted event fields", () => {
  const source = `
system Clin {
  roles { doctor }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Care {
  sensitivity { phi }
  context Clinic has handlers {
  aggregate Visit is optimisticallyConcurrent {
    notes: string
    operation note(text: string) { notes := text  emit VisitNoted { visit: id, notes: text, ref: text } }
  }
  event VisitNoted is tenantOwned { visit: Visit id  notes: string internal sensitive(phi) of visit  ref: string mask unless currentUser.role == doctor }
  channel Live { carries: VisitNoted  delivery: broadcast  retention: ephemeral }
  }
  }
  storage primary { type: postgres }
  resource state { for: Clinic, kind: state, use: primary }
  deployable d { platform: node  contexts: [Clinic]  dataSources: [state]  port: 4000  auth: required   serves: none
}
}
language Domain { term Visit { plural: Visits } }
`;

  it("drops `internal` and masked fields from every frame", async () => {
    const files = await generateBackendFromSource(source, "node");
    const rt = files.get("host/realtime.ts") ?? "";
    expect(files.get("host/realtime.wire.ts") ?? "").toContain('VisitNoted: ["notes","ref"],');
    expect(rt).toContain("sseEvent(stream, event.type, frameWire(event));");
    // Only the pings write to the stream past the serializer.
    expect(rt.match(/writeSSE\(/g)).toHaveLength(1);
  });
});
