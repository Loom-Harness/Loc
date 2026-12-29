import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { pyFile } from "../../_helpers/python-layout.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// Realtime SSE wire — Python / FastAPI (channels.md Part I).  A `delivery:
// broadcast` channel makes its carried events UI-observable at GET
// /api/realtime/events.  `app/realtime.py` holds a per-subscriber asyncio.Queue
// registry + a StreamingResponse SSE endpoint; `make_dispatcher` wraps the
// in-process dispatcher in the `RealtimeDispatcher` tee so every dispatched
// event also reaches the wire.  A broadcast-free deployable emits none of it
// (byte-identical).  The `ruff` / `mypy --strict` gate is verified end-to-end
// in the compile tier.
// ---------------------------------------------------------------------------

function system(platform: string, channel: string): string {
  return `
system RealtimeShop {
  subdomain Shipping {
  context Fulfillment has handlers {
    aggregate Order { customerId: string  status: string  total: int  derived display: string = customerId }
    aggregate Shipment {
      orderRef: Order id
      status: string
      operation markTracked() { status := "Tracked" }
    }

    event OrderPlaced is tenantOwned { order: Order id, at: datetime }
    event ShipmentRequested is tenantOwned { shipment: Shipment id, order: Order id, at: datetime }
${channel}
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
  storage primary { type: postgres }
  resource fulfillmentState { for: Fulfillment, kind: state, use: primary }
  deployable backend {
    platform: ${platformSource(platform)}
    contexts: [Fulfillment]
    dataSources: [fulfillmentState]
    serves: FulfillmentApi
    port: 8080
  }
}
`;
}

const BROADCAST = `
    channel Lifecycle {
      carries: [OrderPlaced, ShipmentRequested]
      delivery: broadcast
      retention: ephemeral
    }
`;

const QUEUE = `
    channel Lifecycle {
      carries: [OrderPlaced, ShipmentRequested]
      delivery: queue
      retention: ephemeral
    }
`;

async function generate(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

const get = (files: Map<string, string>, suffix: string): string => pyFile(files, suffix) ?? "";

describe("realtime SSE wire — Python (delivery: broadcast)", () => {
  it("emits app/realtime.py with the router, the serializer, and the tee", async () => {
    const files = await generate(system("python", BROADCAST));

    // (a) The SSE endpoint file + route.
    const rt = get(files, "app/realtime.py");
    expect(rt).toContain(
      'REALTIME_EVENT_TYPES: frozenset[str] = frozenset({"OrderPlaced", "ShipmentRequested"})',
    );
    // include_in_schema=False: the SSE stream stays out of the OpenAPI doc
    // (node/.NET/Java exclude theirs too — the cross-backend parity contract).
    expect(rt).toContain('@realtime_router.get("/realtime/events", include_in_schema=False)');
    expect(rt).toContain('media_type="text/event-stream"');
    expect(rt).toContain('yield "event: ping\\ndata: \\n\\n"');
    // camelCase JSON with the `type` tag; branded-str ids + StrEnum are wire-safe,
    // and a datetime is the RS-38 wire instant (`Codec` ruling 4).
    expect(rt).toContain('{"type": "OrderPlaced", "order": event.order, "at": iso(event.at)}');
    expect(rt).toContain("from app.platform.db.wire import iso");

    // (c) The tee wraps the in-process dispatcher in make_dispatcher.
    expect(rt).toContain("class RealtimeDispatcher:");
    expect(rt).toContain("        publish_realtime(event)");
    const dispatch = get(files, "app/dispatch.py");
    expect(dispatch).toContain(
      "def make_dispatcher(session: AsyncSession) -> PostCommitDispatcher:",
    );
    expect(dispatch).toContain(
      "return PostCommitDispatcher(RealtimeDispatcher(InProcessDispatcher(session, isolate=True)))",
    );
    const main = get(files, "app/main.py");
    expect(main).toContain("from app.host.realtime import realtime_router");
    expect(main).toContain('app.include_router(realtime_router, prefix="/api")');
  });

  it("(b) a non-broadcast channel keeps the wire-free output (byte-identical)", async () => {
    const files = await generate(system("python", QUEUE));
    expect([...files.keys()].some((k) => k.endsWith("app/realtime.py"))).toBe(false);
    const dispatch = get(files, "app/dispatch.py");
    expect(dispatch).not.toContain("RealtimeDispatcher");
    expect(dispatch).toContain(
      "return PostCommitDispatcher(InProcessDispatcher(session, isolate=True))",
    );
    const main = get(files, "app/main.py");
    expect(main).not.toContain("realtime_router");
  });
});

// ─── Rooms + policy-derived routing v1 (tenant-scoped delivery) ─────────────

const TENANT_SYSTEM = `
system TenantShop {
  user { id: guid  tenantId: Organization id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Organization
    context Fulfillment has handlers {
      aggregate Order is tenantOwned, optimisticallyConcurrent has crud { status: string }
      aggregate Plan is optimisticallyConcurrent, has crud { title: string }
      event OrderPlaced is tenantOwned { order: Order id, at: datetime }
      event PlanPublished { plan: Plan id, at: datetime }
      channel Lifecycle { carries: [OrderPlaced, PlanPublished]  delivery: broadcast  retention: ephemeral }
    }
    context Accounts has handlers {
      aggregate Organization is optimisticallyConcurrent, has crud { name: string }
      policy { write Organization requires currentUser.isSystem }
    }
  }
  api FulfillmentApi has routes(of: Core)
  storage primary { type: postgres }
  resource coreSt { for: Fulfillment, kind: state, use: primary }
  resource acctSt { for: Accounts, kind: state, use: primary }
  deployable backend {
    platform: python
    contexts: [Fulfillment, Accounts]
    dataSources: [coreSt, acctSt]
    serves: FulfillmentApi
    port: 8080
    auth: required
    tenant: user.tenantId
  }
}
`;

describe("realtime rooms — Python (tenant-scoped delivery)", () => {
  it("keys the subscriber registry by tenant and scopes only tenantOwned events", async () => {
    const rt = get(await generate(TENANT_SYSTEM), "app/realtime.py");
    expect(rt).toContain(
      'REALTIME_EVENT_TYPES: frozenset[str] = frozenset({"OrderPlaced", "PlanPublished"})',
    );
    expect(rt).toContain('TENANT_SCOPED_EVENT_TYPES: frozenset[str] = frozenset({"OrderPlaced"})');
    // Per-tenant rooms + the tenant-key helper off the principal.
    expect(rt).toContain("_rooms: dict[str, set[asyncio.Queue[str]]] = {}");
    expect(rt).toContain("from app.platform.auth.user import User, current_user");
    expect(rt).toContain(
      "return None if user is None or user.tenant_id is None else str(user.tenant_id)",
    );
    // Publish routes tenant-scoped events off the ambient current_user().
    expect(rt).toContain("if name not in TENANT_SCOPED_EVENT_TYPES:");
    expect(rt).toContain("tenant = _tenant_of(current_user())");
    // Ticket degradation keeps only the id reference field.
    expect(rt).toContain('data = json.dumps({"type": "OrderPlaced", "order": event.order})');
    // The SSE endpoint joins the connecting principal's tenant room.
    expect(rt).toContain('tenant = _tenant_of(getattr(request.state, "current_user", None))');
    expect(rt).toContain("_rooms.setdefault(tenant, set()).add(queue)");
  });

  it("an untenanted broadcast context keeps the broadcast-to-all module (no rooms)", async () => {
    const rt = get(await generate(system("python", BROADCAST)), "app/realtime.py");
    expect(rt).not.toContain("TENANT_SCOPED_EVENT_TYPES");
    expect(rt).not.toContain("_rooms");
    expect(rt).not.toContain("current_user");
  });
});
