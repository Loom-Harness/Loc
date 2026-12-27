// The entry-surface plan (`src/ir/plan/entry-surface.ts`): what it records for
// each entry — role, principal, tenancy stance and gates.  Which entries exist
// is the census's business (`test/system/entry-surface-census.test.ts`
// compares the list with every backend's generated tree); these cases pin the
// facts the promise probes read off each entry.

import { describe, expect, it } from "vitest";
import {
  ENTRY_KINDS,
  type Entry,
  type EntrySurface,
  entrySurface,
  httpEntries,
} from "../../../src/ir/plan/entry-surface.js";
import { routeSlot } from "../../../src/ir/util/api-surface.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel, buildLoomModelUnchecked } from "../../_helpers/index.js";
import { deployableFiles, mountedRoutes } from "../../_helpers/mounted-entries.js";
import { systemsOf, theSystem } from "../../_helpers/system-view.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

async function surfaceOf(feature: string, deployable = "d"): Promise<EntrySurface> {
  const loom = await buildLoomModel(corpusSourceFor(feature, "node"));
  for (const sys of systemsOf(loom)) {
    const d = sys.deployables.find((x) => x.name === deployable);
    if (!d) continue;
    const contexts = sys.subdomains
      .flatMap((s) => s.contexts)
      .filter((c) => d.contextNames.includes(c.name));
    return entrySurface({ deployable: d, contexts, sys });
  }
  throw new Error(`no deployable ${deployable} in ${feature}`);
}

const at = (s: EntrySurface, method: string, path: string): Entry => {
  const e = httpEntries(s).find((x) => x.trigger.method === method && x.trigger.path === path);
  if (!e) throw new Error(`no ${method} ${path}`);
  return e;
};

describe("entrySurface", () => {
  it("gives every entry the role its kind has", async () => {
    const s = await surfaceOf("channels-broker-mixed-durable");
    for (const e of s.entries) expect(e.role).toBe(ENTRY_KINDS[e.kind].role);
    expect(s.entries.length).toBeGreaterThan(0);
  });

  it("runs the api as the signed-in caller and the probes before sign-in", async () => {
    const s = await surfaceOf("audit-history-guarded");
    expect(at(s, "get", "/health")).toMatchObject({
      principal: "anonymous",
      role: "infrastructure",
    });
    expect(at(s, "post", "/__test/reset").principal).toBe("anonymous");
    expect(at(s, "get", "/api/auth/me")).toMatchObject({
      principal: "caller",
      role: "infrastructure",
    });
    expect(at(s, "post", "/api/employees")).toMatchObject({
      kind: "create",
      principal: "caller",
      role: "api",
    });
  });

  it("carries an operation's `requires` and leaves an ungated one empty", async () => {
    const s = await surfaceOf("audit-history-guarded");
    expect(at(s, "post", "/api/employees/{id}/promote").gates).toHaveLength(1);
    // `raise` writes the masked `salary`, so it also evaluates the mask's
    // write gate enrichment derives.
    expect(at(s, "post", "/api/employees/{id}/raise").gates).toHaveLength(2);
    expect(at(s, "post", "/api/employees/{id}/rename").gates).toEqual([]);
  });

  it("records an aggregate route's tenancy stance and no tenant frame for the probes", async () => {
    const s = await surfaceOf("cache-by-id");
    expect(at(s, "get", "/api/items/{id}").tenancy).toBe("tenantOwned");
    expect(at(s, "get", "/health").tenancy).toBe("none");
  });

  it("runs every non-HTTP entry as the system principal", async () => {
    const s = await surfaceOf("channels-broker-mixed-durable");
    const internal = s.entries.filter((e) => e.role === "internal");
    expect(new Set(internal.map((e) => e.kind))).toEqual(
      new Set(["workflowEventStart", "outboxRelay", "inboxPurge"]),
    );
    for (const e of internal) expect(e.principal).toBe("system");
  });

  it("lists no sign-in routes on a deployable that does not require sign-in", async () => {
    const s = await surfaceOf("channels-broker-mixed-durable");
    expect(s.entries.some((e) => e.kind.startsWith("auth"))).toBe(false);
    expect(at(s, "get", "/health").principal).toBe("anonymous");
  });

  it("gives a gateway only its own entries: its probe, and its apps list when it has one", async () => {
    const gateway = (apps: string) =>
      bindUiApis(`
system Gw {
  subdomain Catalog { context Catalog has handlers {
    aggregate Product has crud { sku: string }
  } }
  api CatalogApi has routes(of: Catalog)
  ui Back { page Home { route: "/" body: Text { "Back office" } } }
  storage primary { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primary }
  deployable admin { platform: node contexts: [Catalog] dataSources: [catalogState] port: 3000  serves: none }
  deployable back { platform: web design: shadcn targets: admin ui: Back port: 3001 }
  deployable site {
    platform: gateway
    port: 8088
    gathers: [ back at "/" ]
    ${apps}
  }
}

language Domain { term Product { plural: Products } }
`);
    const surfaceOfSite = async (source: string): Promise<EntrySurface> => {
      const sys = theSystem(
        await buildLoomModelUnchecked(
          source,
          "version 1 refuses the gateway; its entries stay planned",
        ),
      );
      const site = sys.deployables.find((d) => d.name === "site")!;
      return entrySurface({ deployable: site, contexts: [], sys });
    };
    const anonymousInfra = { role: "infrastructure", principal: "anonymous", tenancy: "none" };

    const bare = await surfaceOfSite(gateway(""));
    expect(bare.entries.map((e) => e.kind)).toEqual(["gatewayHealth"]);
    expect(at(bare, "get", "/_gateway/health")).toMatchObject(anonymousInfra);

    const listed = await surfaceOfSite(gateway(`apps { app back label "Back office" }`));
    expect(listed.entries.map((e) => e.kind)).toEqual(["gatewayHealth", "gatewayApps"]);
    expect(at(listed, "get", "/_gateway/apps")).toMatchObject(anonymousInfra);
  });
});

// Every derived route kind a context can carry, on a deployable that hosts the
// context and serves no api, so no corpus fixture (each serves its api) reaches
// it: the plan lists exactly what the generated app mounts.  The api says
// `routes(of:)`, which is what makes a served api cover the subdomain.
describe("a hosted context no served api covers", () => {
  const source = (serves: string): string =>
    bindUiApis(`
system Unserved {
  subdomain Shop {
    context Sales has handlers {
      aggregate Order is changeAudited, has crud {
        code: string
        operation place() { emit Placed { order: id } }
      }
      event Placed { order: Order id }
      workflow Restock { create(orderId: Order id) { let o = Order.get(orderId) } }
      workflow Fulfil {
        order: Order id
        create(p: Placed) by p.order { }
      }
      projection Overview keyed by order {
        order: Order id
        placed: int
        on(p: Placed) { placed := placed + 1 }
      }
      projection Totals { orders: int  from Order as o  select orders = count() }
    }
  }
  api ShopApi has routes(of: Shop) { }
  storage pg { type: postgres }
  resource salesState { for: Sales, kind: state, use: pg }
  deployable d { platform: node, contexts: [Sales], dataSources: [salesState], ${serves} port: 4000 }
}
language Domain { term Order { plural: Orders } }
`);
  const DERIVED = [
    "history",
    "workflowStart",
    "workflowInstances",
    "workflowInstance",
    "projectionList",
    "projectionGet",
    "queryProjection",
  ];
  const slotsOf = async (src: string) => {
    const sys = theSystem(await buildLoomModel(src));
    const contexts = sys.subdomains.flatMap((x) => x.contexts);
    const planned = httpEntries(entrySurface({ deployable: sys.deployables[0]!, contexts, sys }));
    const mounted = mountedRoutes("node", deployableFiles(await generateSystemFiles(src), "d"));
    return {
      kinds: new Set<string>(planned.map((e) => e.kind)),
      planned: planned.map((e) => routeSlot(e.trigger.method, e.trigger.path)).sort(),
      mounted: mounted.routes.map((r) => routeSlot(r.method, r.path)).sort(),
    };
  };

  it("lists the derived routes exactly where the deployable mounts them", async () => {
    const served = await slotsOf(source("serves: ShopApi,"));
    expect(DERIVED.filter((k) => !served.kinds.has(k))).toEqual([]);
    expect([...new Set(served.planned)]).toEqual([...new Set(served.mounted)]);

    const unserved = await slotsOf(source("serves: none,"));
    expect(DERIVED.filter((k) => unserved.kinds.has(k))).toEqual([]);
    expect(unserved.planned).toEqual(unserved.mounted);
  });
});
