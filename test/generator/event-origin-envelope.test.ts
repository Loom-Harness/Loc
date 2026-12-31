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
  user { id: guid  tenantId: Organization id  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    tenancy using Organization
    permissions { found }
    context Orders has handlers {
      aggregate Order is tenantOwned has crud {
        status: string
        operation place() {
          status := "Placed"
          emit OrderPlaced { order: id, at: now() }
        }
      }
      published event OrderPlaced is tenantOwned { order: Order id, at: datetime }
      channel Lifecycle {
        carries: OrderPlaced
        delivery: queue
        retention: work
      }
    }
    context Accounts has handlers {
      aggregate Organization has crud { name: string }
      policy { write Organization requires currentUser.permissions.contains(found) }
    }
  }
  subdomain Fulfilment {
    context Shipping {
      response ShipmentResponse { orderRef: string  status: string }
      aggregate Shipment is tenantOwned has crud {
        orderRef: string
        status: string
        operation dispatch() requires currentUser.isSystem {
          status := "Dispatched"
        }
      }
      command CreateShipment { orderRef: string  status: string }
      commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
        let o = Shipment.create(orderRef: cmd.orderRef, status: cmd.status)
        return o.id
      }
      command DispatchShipment { id: Shipment id }
      commandHandler DispatchShipment(cmd: DispatchShipment) {
        let o = Shipment.get(cmd.id)
        o.dispatch()
      }

      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          let s: Shipment id = send CreateShipment { orderRef: \`{p.order}\`, status: "Pending" }
          send DispatchShipment { id: s }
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
  deployable salesApi { platform: ${platformSource(platform)} contexts: [Orders, Accounts] resources: [ordersState, accountsState] channels: [lifecycleBus] port: 3000${auth ? " auth: required tenant: user.tenantId" : ""}  serves: none }
  deployable shipApi  { platform: ${platformSource(platform)} contexts: [Shipping] resources: [shippingState] channels: [lifecycleBus] port: 3001${auth ? " auth: required tenant: user.tenantId" : ""}  serves: none }
}
`;

/** The same two deployables with no auth: no principal, so no tenancy, no
 *  tenant-owned aggregates and no principal gate either. */
const authless = (platform: string): string =>
  fixture(platform, false)
    .replace("  user { id: guid  tenantId: Organization id  permissions: string[] }\n", "")
    .replace("  auth { provider: keycloak  enforcement: opt }\n", "")
    .replace("    tenancy using Organization\n", "")
    .replaceAll("is tenantOwned has crud", "has crud")
    .replace(" requires currentUser.isSystem", "")
    .replace(
      "      policy { write Organization requires currentUser.permissions.contains(found) }\n",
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
      expect(mw).toContain("    tenant: user.operatingTenant ?? null,");
      expect(mw).toContain(
        "    causedBy: user.causedBy === undefined ? String(user.id) : user.causedBy,",
      );
      expect(mw).toContain(
        "export function systemPrincipalFor(origin: EventOrigin | null): User {",
      );
      expect(mw).toContain(
        '    tenantId: (origin?.tenant ?? null) as unknown as UserClaims["tenantId"],',
      );
      expect(mw).toContain("export function runAsEventOrigin<T>(");
      expect(mw).toContain("      currentUser: systemPrincipalFor(origin ?? null),");
    });

    it("producer: the outbox row records the origin; the relay re-opens it before publishing", async () => {
      const wf = get(await gen("node"), "sales_api/host/outbox.ts");
      // The writer is handed the origin and asks no frame for it.
      expect(wf).not.toContain("currentEventOrigin");
      expect(wf).toContain("deliveryRowsOf(event, origin)");
      expect(wf).toContain("const payload = { ...event, type, __origin: origin };");
      expect(wf).toContain("const { __origin: origin, ...payload } = message.payload");
      expect(wf).toContain("await runAsEventOrigin(origin, () =>");
      expect(wf).toContain(" as unknown as Events.DomainEvent, origin ?? null)");
      expect(wf).toContain(
        'import {\n  type EventOrigin,\n  runAsEventOrigin,\n} from "../platform/auth/middleware";',
      );
    });

    it("envelope carries tenantid / causedby; the consumer delivers inside the origin", async () => {
      const ch = get(await gen("node"), "ship_api/host/channels.ts");
      expect(ch).toContain("  tenantid?: string;");
      expect(ch).toContain("    ...originAttributes(origin),");
      expect(ch).not.toContain("currentEventOrigin");
      expect(ch).toContain("        const origin = originOf(envelope);");
      expect(ch).toContain(
        "        await runAsEventOrigin(origin, async () => {\n          if (!(await queue?.(event, envelope, origin))) await dispatcher.dispatch(event, origin);",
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
      expect(get(files, "sales_api/host/outbox.ts")).not.toContain("__origin");
      expect(get(files, "ship_api/host/channels.ts")).not.toContain("tenantid");
      expect(get(files, "ship_api/host/channels.ts")).toContain(
        "        await (async () => {\n          if (!(await queue?.(event, envelope))) await dispatcher.dispatch(event, null);",
      );
    });
  });
});
