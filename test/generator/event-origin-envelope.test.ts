// ---------------------------------------------------------------------------
// Ruling D1 (docs/decisions.md D-REACTOR-SYSTEM-PRINCIPAL): a reactor runs as
// the system principal OF THE TRIGGERING EVENT'S TENANT — also when the event
// reaches it through the outbox relay or across a broker.  The outbox relay
// and the channel consumer run with no request, so the tenant cannot come from
// a request principal: every backend snapshots the raising frame's EVENT
// ORIGIN (`{tenant, causedBy}`) onto the outbox row (reserved payload key
// `__origin`) and the envelope (`tenantid` / `causedby`), and the
// relay / consumer deliver the event inside a frame whose ambient principal is
// the system principal of that origin.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { honoProjectDirs, unboundSymbols } from "../_helpers/emitted-binding.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { javaFile } from "../_helpers/java-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const fixture = (platform: string, auth = true): string => `
system Acme {
  user { id: guid  tenantId: string  permissions: string[] }
  tenancy by user.tenantId of Organization
  subdomain Sales {
    context Orders {
      aggregate Order with tenantOwned, crudish {
        status: string
        operation place() {
          status := "Placed"
          emit OrderPlaced { order: id, at: now() }
        }
      }
      repository Orders for Order {}
      published event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle {
        carries: OrderPlaced
        delivery: queue
        retention: work
      }
    }
    context Accounts {
      aggregate Organization with crudish { name: string }
      policy { write Organization requires currentUser.permissions.contains("tenants.found") }
    }
  }
  subdomain Fulfilment {
    context Shipping {
      aggregate Shipment with tenantOwned, crudish {
        orderRef: Orders.Order id
        status: string
        operation dispatch() {
          requires currentUser.isSystem
          status := "Dispatched"
        }
      }
      repository Shipments for Shipment {}
      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          let s = Shipment.create(orderRef: p.order, status: "Pending")
          s.dispatch()
        }
      }
    }
  }
  storage primary { type: postgres }
  storage bus { type: rabbitmq }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource accountsState { for: Accounts, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: ${platformSource(platform)} contexts: [Orders, Accounts] dataSources: [ordersState, accountsState] channels: [lifecycleBus] port: 3000${auth ? " auth: required" : ""} }
  deployable shipApi  { platform: ${platformSource(platform)} contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001${auth ? " auth: required" : ""} }
}
`;

/** The same two deployables with no auth: no principal, so no tenancy, no
 *  tenant-owned aggregates and no principal gate either. */
const authless = (platform: string): string =>
  fixture(platform, false)
    .replace("  user { id: guid  tenantId: string  permissions: string[] }\n", "")
    .replace("  tenancy by user.tenantId of Organization\n", "")
    .replaceAll("with tenantOwned, crudish", "with crudish")
    .replace("          requires currentUser.isSystem\n", "")
    .replace(
      '      policy { write Organization requires currentUser.permissions.contains("tenants.found") }\n',
      "",
    );

async function gen(platform: string, auth = true): Promise<Map<string, string>> {
  return generateSystemFiles(auth ? fixture(platform) : authless(platform));
}

function get(files: Map<string, string>, suffix: string): string {
  const java = /\/src\/main\/java\//.test(suffix) ? javaFile(files, suffix) : undefined;
  if (java !== undefined) return java;
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  expect(hit, `${suffix} not emitted; got:\n${[...files.keys()].join("\n")}`).toBeDefined();
  return hit![1];
}

describe("event origin rides the outbox row and the envelope (ruling D1, item 3d)", () => {
  describe("node", () => {
    it("platform/auth/middleware.ts: origin snapshot, origin → system principal, and the delivery frame", async () => {
      const mw = get(await gen("node"), "ship_api/platform/auth/middleware.ts");
      expect(mw).toContain("export function currentEventOrigin(): EventOrigin | null {");
      expect(mw).toContain('    tenant: user.operatingOrg === "" ? null : user.operatingOrg,');
      expect(mw).toContain(
        "    causedBy: user.isSystem ? (user.causedBy ?? null) : String(user.id),",
      );
      expect(mw).toContain(
        "export function systemPrincipalFor(origin: EventOrigin | null): User {",
      );
      expect(mw).toContain(
        '    tenantId: (origin?.tenant ?? "") as unknown as UserClaims["tenantId"],',
      );
      expect(mw).toContain("export function runAsEventOrigin<T>(");
      expect(mw).toContain("      currentUser: systemPrincipalFor(origin),");
    });

    it("producer: the outbox row records the origin; the relay re-opens it before publishing", async () => {
      const wf = get(await gen("node"), "sales_api/host/workflows.ts");
      expect(wf).toContain("const origin = currentEventOrigin();");
      expect(wf).toContain("const payload = { ...event, __origin: origin };");
      expect(wf).toContain("const { __origin: origin, ...payload } = row.payload");
      expect(wf).toContain("await runAsEventOrigin(origin, () =>");
      expect(wf).toContain(
        'import { currentEventOrigin, type EventOrigin, runAsEventOrigin } from "../platform/auth/middleware";',
      );
    });

    it("envelope carries tenantid / causedby; the consumer delivers inside the origin", async () => {
      const ch = get(await gen("node"), "ship_api/host/channels.ts");
      expect(ch).toContain("  tenantid?: string;");
      expect(ch).toContain("    ...originAttributes(currentEventOrigin()),");
      expect(ch).toContain(
        "        await runAsEventOrigin(originOf(envelope), () => dispatcher.dispatch(event));",
      );
      expect(ch).toContain("  return { tenant: tenantid ?? null, causedBy: causedby ?? null };");
      // Absence check: the envelope carries no hierarchy-path attribute.
      expect(ch).not.toContain("loomorgpath");
    });

    it("every emitted symbol is bound (both deployables)", async () => {
      const files = await gen("node");
      const dirs = honoProjectDirs(files);
      expect(dirs.length).toBe(2);
      for (const dir of dirs) expect(unboundSymbols(files, dir)).toEqual([]);
    });

    it("an auth-less deployable keeps the bare row and envelope", async () => {
      const files = await gen("node", false);
      expect(get(files, "sales_api/host/workflows.ts")).not.toContain("__origin");
      expect(get(files, "ship_api/host/channels.ts")).not.toContain("tenantid");
      expect(get(files, "ship_api/host/channels.ts")).toContain(
        "        await dispatcher.dispatch(event);",
      );
    });
  });

  describe("python", () => {
    it("app/platform/auth/user.py: origin snapshot, origin → system principal, the delivery frame", async () => {
      const u = get(await gen("python"), "ship_api/app/platform/auth/user.py");
      expect(u).toContain("def current_event_origin() -> dict[str, str | None] | None:");
      expect(u).toContain(
        '        "causedBy": user.caused_by if user.is_system else str(user.id),',
      );
      expect(u).toContain("def system_principal_for(origin: Mapping[str, object] | None) -> User:");
      expect(u).toContain('        tenant_id="" if tenant is None else tenant,');
      expect(u).toContain("    return system_principal_for(current_event_origin())");
      expect(u).toContain("    token = current_user_var.set(system_principal_for(origin))");
    });

    it("producer: the outbox row records the origin; the relay publishes inside it", async () => {
      const d = get(await gen("python"), "sales_api/app/host/dispatch.py");
      expect(d).toContain(
        'payload={**_event_to_payload(event), "__origin": current_event_origin()}',
      );
      expect(d).toContain('            with event_origin_frame(payload.get("__origin")):');
      expect(d).toContain(
        "from app.platform.auth.user import current_event_origin, event_origin_frame",
      );
    });

    it("envelope carries the origin attributes; the consumer dispatches inside it", async () => {
      const ch = get(await gen("python"), "ship_api/app/host/channels.py");
      expect(ch).toContain('    ("tenantid", "tenant"),');
      expect(ch).toContain("    origin = current_event_origin()");
      expect(ch).toContain("                envelope[attr] = value");
      expect(ch).toContain("        with event_origin_frame(_origin_of(envelope)):");
    });

    it("an auth-less deployable keeps the bare row and envelope", async () => {
      const files = await gen("python", false);
      expect(get(files, "sales_api/app/host/dispatch.py")).not.toContain("__origin");
      expect(get(files, "ship_api/app/host/channels.py")).not.toContain("tenantid");
    });
  });

  describe("java", () => {
    it("auth: EventOrigin record + payload codec; User origin snapshot/factory; accessor frame", async () => {
      const files = await gen("java");
      const origin = get(files, "ship_api/src/main/java/com/loom/shipapi/auth/EventOrigin.java");
      expect(origin).toContain('    public static final String KEY = "__origin";');
      expect(origin).toContain("        var origin = User.currentEventOrigin();");
      const user = get(files, "ship_api/src/main/java/com/loom/shipapi/auth/User.java");
      expect(user).toContain("    public static EventOrigin originOf(User user) {");
      expect(user).toContain("    public static User systemPrincipalFor(EventOrigin origin) {");
      expect(user).toContain('t == null ? "" : t');
      const acc = get(
        files,
        "ship_api/src/main/java/com/loom/shipapi/auth/CurrentUserAccessor.java",
      );
      expect(acc).toContain("        HOLDER.set(User.systemPrincipalFor(origin));");
    });

    it("producer: the tee records the origin; the relay publishes inside it", async () => {
      const files = await gen("java");
      expect(
        get(files, "sales_api/src/main/java/com/loom/salesapi/config/ChannelPublishTee.java"),
      ).toContain(
        "outbox.save(new LoomOutboxMessage(type, EventOrigin.capture(ChannelCodec.toData(event))));",
      );
      const relay = get(
        files,
        "sales_api/src/main/java/com/loom/salesapi/config/OutboxRelayService.java",
      );
      expect(relay).toContain(
        "CurrentUserAccessor.runAsEventOrigin(EventOrigin.of(row.getPayload()),",
      );
      expect(relay).toContain("EventOrigin.strip(row.getPayload()), row.getId().toString()));");
    });

    it("envelope carries the origin attributes; the consumer dispatches inside it", async () => {
      const files = await gen("java");
      const env = get(
        files,
        "ship_api/src/main/java/com/loom/shipapi/config/LoomEventEnvelope.java",
      );
      expect(env).toContain('            m.put("tenantid", tenantId);');
      expect(env).toContain('                (String) m.get("tenantid"),');
      expect(
        get(files, "ship_api/src/main/java/com/loom/shipapi/config/ChannelConsumerService.java"),
      ).toContain(
        "        CurrentUserAccessor.runAsEventOrigin(envelope.origin(), () -> dispatchAsOrigin(envelope));",
      );
    });

    it("an auth-less deployable keeps the bare row and envelope", async () => {
      const files = await gen("java", false);
      expect(
        get(files, "sales_api/src/main/java/com/loom/salesapi/config/ChannelPublishTee.java"),
      ).toContain("outbox.save(new LoomOutboxMessage(type, ChannelCodec.toData(event)));");
      expect(
        get(files, "ship_api/src/main/java/com/loom/shipapi/config/LoomEventEnvelope.java"),
      ).not.toContain("tenantid");
    });
  });

  describe("elixir", () => {
    it("auth.ex: origin snapshot, origin → system principal, the delivery frame", async () => {
      const auth = get(await gen("elixir"), "ship_api/lib/ship_api_web/platform/auth.ex");
      expect(auth).toContain("  def current_event_origin do");
      expect(auth).toContain('"tenant" => blank_to_nil(origin_claim(user, :operating_org)),');
      expect(auth).toContain(
        "  def system_principal, do: system_principal_for(current_event_origin())",
      );
      expect(auth).toContain('      tenant_id: if(tenant in [nil, ""], do: "", else: tenant),');
      expect(auth).toContain("    Process.put(:current_principal, system_principal_for(origin))");
    });

    it("producer: the outbox row records the origin; the relay publishes inside it", async () => {
      const ch = get(await gen("elixir"), "sales_api/lib/sales_api/platform/channels.ex");
      expect(ch).toContain("      payload: with_origin(encode_data(ev)),");
      expect(ch).toContain(
        "    SalesApiWeb.Platform.Auth.with_event_origin(origin, fn -> publish_relayed(type, data, event_id) end)",
      );
      expect(ch).toContain(
        "        envelope = envelope_for(address, context, type, event_id, data) |> put_origin()",
      );
    });

    it("envelope carries the origin attributes; the consumer routes inside it", async () => {
      const files = await gen("elixir");
      expect(get(files, "ship_api/lib/ship_api/platform/channels.ex")).toContain(
        '        |> put_present("tenantid", origin["tenant"])',
      );
      expect(get(files, "ship_api/lib/ship_api/platform/channel_consumer.ex")).toContain(
        "ShipApi.Platform.Channels.as_envelope_origin(envelope, fn -> route(ev) end)",
      );
    });

    it("an auth-less deployable keeps the bare row and envelope", async () => {
      const files = await gen("elixir", false);
      expect(get(files, "sales_api/lib/sales_api/platform/channels.ex")).toContain(
        "      payload: encode_data(ev),",
      );
      expect(get(files, "ship_api/lib/ship_api/platform/channels.ex")).not.toContain("tenantid");
    });
  });

  describe("dotnet", () => {
    it("Auth: EventOrigin record + payload codec; User origin snapshot, factory and frame", async () => {
      const files = await gen("dotnet");
      const origin = get(files, "ship_api/Auth/EventOrigin.cs");
      expect(origin).toContain('public const string Key = "__origin";');
      expect(origin).toContain("var origin = User.CurrentEventOrigin();");
      const user = get(files, "ship_api/Auth/User.cs");
      expect(user).toContain(
        "        : new EventOrigin(NullIfEmpty(user.OperatingOrg), user.IsSystem ? user.CausedBy : user.Id.ToString());",
      );
      expect(user).toContain("origin?.Tenant is { Length: > 0 } t ? t : string.Empty");
      expect(user).toContain(
        "    public static System.IDisposable EnterEventOrigin(EventOrigin? origin)",
      );
      expect(user).toContain("        frame.CurrentUser = SystemPrincipalFor(origin);");
      // A reactor frame's audit actor is its originating user, not the zero id.
      expect(get(files, "ship_api/Domain/Common/RequestContext.cs")).toContain(
        "public string? ActorId => CurrentUser is { IsSystem: true } system",
      );
    });

    it("producer: the outbox row records the origin; the relay re-enters it per row", async () => {
      const files = await gen("dotnet");
      expect(
        get(files, "sales_api/Infrastructure/Events/OutboxDomainEventDispatcher.cs"),
      ).toContain("Payload = global::SalesApi.Kernel.EventOriginPayload.Capture(ev),");
      expect(get(files, "sales_api/Infrastructure/Events/OutboxRelayService.cs")).toContain(
        "using var __origin = global::SalesApi.Kernel.User.EnterEventOrigin(global::SalesApi.Kernel.EventOriginPayload.Read(row.Payload));",
      );
    });

    it("envelope carries the origin attributes; the consumer delivers inside it", async () => {
      const ch = get(await gen("dotnet"), "ship_api/Infrastructure/Channels/ChannelTransport.cs");
      expect(ch).toContain(
        '    [JsonPropertyName("tenantid"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]',
      );
      expect(ch).toContain(
        "        var origin = global::ShipApi.Kernel.User.CurrentEventOrigin();",
      );
      expect(ch).toContain("            TenantId = origin?.Tenant,");
      expect(ch).toContain(
        "        using var __origin = global::ShipApi.Kernel.User.EnterEventOrigin(envelope.ToOrigin());",
      );
    });

    it("an auth-less deployable keeps the bare row and envelope", async () => {
      const files = await gen("dotnet", false);
      expect(
        get(files, "sales_api/Infrastructure/Events/OutboxDomainEventDispatcher.cs"),
      ).toContain("Payload = JsonSerializer.Serialize((object)ev),");
      expect(get(files, "ship_api/Infrastructure/Channels/ChannelTransport.cs")).not.toContain(
        "tenantid",
      );
    });
  });

  // Auth WITHOUT tenancy (corpus auth-simple et al.): the origin's tenant has
  // no claim to land in, so `system_principal_for` must not bind it — an
  // unused local is ruff F841 (python) and an unused-variable warning that
  // `mix compile --warnings-as-errors` rejects (elixir).
  describe("auth without tenancy binds no unused `tenant`", () => {
    const untenanted = (platform: string): string =>
      fixture(platform)
        .replace("  tenancy by user.tenantId of Organization\n", "")
        .replaceAll("with tenantOwned, crudish", "with crudish");

    it("python: system_principal_for reads no tenant", async () => {
      const u = get(
        await generateSystemFiles(untenanted("python")),
        "ship_api/app/platform/auth/user.py",
      );
      expect(u).toContain("def system_principal_for(origin: Mapping[str, object] | None) -> User:");
      expect(u).not.toContain("tenant = raw_tenant");
    });

    it("elixir: system_principal_for reads no tenant", async () => {
      const auth = get(
        await generateSystemFiles(untenanted("elixir")),
        "ship_api/lib/ship_api_web/platform/auth.ex",
      );
      expect(auth).toContain("  def system_principal_for(origin) do");
      expect(auth).not.toContain('tenant = string_or_nil(Map.get(origin, "tenant"))');
    });
  });
});
