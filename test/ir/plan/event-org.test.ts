// The event-tenant fact (`eventOrg`, `src/ir/util/tenant-stance.ts`) and the
// shared-data facts over it (`src/ir/plan/event-tenant.ts`): which events carry a tenant,
// which contexts are shared, and which references from shared data reach into
// tenant data.  The behaviour (a tenant event's fold row lands in the raiser's
// tenant) is the `event-tenant` corpus fixture; this file covers the derived lists.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { orglessTenantRefs, sharedContexts } from "../../../src/ir/plan/event-org.js";
import { eventOrg } from "../../../src/ir/util/tenant-stance.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { renderSystemOpenApi } from "../../../src/system/openapi.js";
import { parseString } from "../../_helpers/parse.js";
import { theSystem } from "../../_helpers/system-view.js";

const SRC = `
system S {
  user { id: guid  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org
    context Billing has handlers {
      aggregate Invoice is tenantOwned, optimisticallyConcurrent has crud { number: string }
      event InvoiceIssued is tenantOwned { invoice: Invoice id }
    }
    context Catalog has handlers {
      valueObject Origin { invoice: Invoice id? }
      aggregate Plan is optimisticallyConcurrent has crud {
        code: string
        lines: Invoice id[]
        origin: Origin?
        operation reprice() { emit PlanRepriced { plan: id } }
      }
      event PlanRepriced { plan: Plan id  cause: Invoice id? }
    }
    context Directory has handlers {
      aggregate Org is optimisticallyConcurrent has crud { name: string }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource b { for: Billing, kind: state, use: pg }
  resource c { for: Catalog, kind: state, use: pg }
  resource o { for: Directory, kind: state, use: pg }
  deployable api {
    platform: node
    contexts: [Billing, Catalog, Directory]
    resources: [b, c, o]
    serves: Api
    port: 3000
    auth: required
    tenant: user.tenantId
  }
}`;

async function load(src: string) {
  const { model } = await parseString(src, { validate: false });
  const loom = enrichLoomModel(lowerModel(model));
  const sys = theSystem(loom);
  const ctx = (name: string) =>
    sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === name)!;
  return { loom, sys, ctx };
}

describe("event tenant", () => {
  it("a tenant event carries a tenant; a shared event does not", async () => {
    const { sys, ctx } = await load(SRC);
    const ev = (c: string, n: string) => ctx(c).events.find((e) => e.name === n)!;
    expect(eventOrg(sys, ev("Billing", "InvoiceIssued"))).toBe("org");
    expect(eventOrg(sys, ev("Catalog", "PlanRepriced"))).toBe("none");
  });

  it("no event carries a tenant without tenancy", async () => {
    const { sys, ctx } = await load(SRC);
    expect(eventOrg({ tenancy: undefined }, ctx("Billing").events[0]!)).toBe("none");
    expect(eventOrg(sys, ctx("Billing").events[0]!)).toBe("org");
  });
});

describe("shared contexts", () => {
  it("lists the contexts holding only tenant-less data, the registry's included", async () => {
    const { sys } = await load(SRC);
    expect(sharedContexts(sys)).toEqual(["Catalog", "Directory"]);
  });

  it("the reference contract lists the shared contexts the deployable hosts", async () => {
    const { loom } = await load(SRC);
    const doc = JSON.parse([...renderSystemOpenApi(loom.systems[0]!).values()][0]!);
    expect(doc["x-shared-contexts"]).toEqual(["Catalog", "Directory"]);
  });

  it("without tenancy there are none, and the contract says nothing", async () => {
    const plain = SRC.replace("tenancy using Org", "")
      .replace("tenant: user.tenantId", "")
      .replace("with tenantOwned, optimisticallyConcurrent, crud", "with crud")
      .replace("aggregate Plan", "aggregate Plan");
    const { sys, loom } = await load(plain);
    expect(sharedContexts(sys)).toEqual([]);
    const doc = JSON.parse([...renderSystemOpenApi(loom.systems[0]!).values()][0]!);
    expect(doc).not.toHaveProperty("x-shared-contexts");
  });
});

describe("tenant-less references into tenant data", () => {
  it("finds ids of tenant data in lists, optionals, value objects and shared events", async () => {
    const { sys, ctx } = await load(SRC);
    expect(orglessTenantRefs(sys, ctx("Catalog"))).toEqual([
      { owner: "Plan", ownerKind: "aggregate", field: "lines", target: "Invoice" },
      { owner: "Plan", ownerKind: "aggregate", field: "origin.invoice", target: "Invoice" },
      { owner: "PlanRepriced", ownerKind: "event", field: "cause", target: "Invoice" },
    ]);
  });

  it("finds the id of a shared base whose subtypes are tenant data", async () => {
    const based = (cust: string) =>
      SRC.replace(
        /context Catalog\b[^{]*\{/,
        (open) => `${open}
          abstract aggregate Party is optimisticallyConcurrent { n: string }
          abstract aggregate Mid extends Party${cust} { m: string }
          aggregate Cust extends Mid { v: int }
          aggregate Shared is optimisticallyConcurrent { p: Party id }
          event Seen { who: Party id }`,
      );
    const found = async (src: string) => {
      const { loom, sys, ctx } = await load(src);
      const refs = orglessTenantRefs(sys, ctx("Catalog")).filter((r) => r.target === "Party");
      const said = validateLoomModel(loom)
        .filter((d) => d.message.includes("references 'Party'"))
        .map((d) => `${d.code} ${d.source}`);
      return { refs, said };
    };
    const at = { target: "Party", subtypes: ["Cust"] };
    expect(await found(based(" is tenantOwned"))).toEqual({
      refs: [
        { owner: "Shared", ownerKind: "aggregate", field: "p", ...at },
        { owner: "Seen", ownerKind: "event", field: "who", ...at },
      ],
      said: [
        "loom.tenancy-tenantless-ref Catalog/Shared",
        "loom.tenancy-tenantless-ref Catalog/Seen",
      ],
    });
    expect(await found(based(""))).toEqual({ refs: [], said: [] });
  });

  it("tenant data may reference tenant data", async () => {
    const { sys, ctx } = await load(SRC);
    expect(orglessTenantRefs(sys, ctx("Billing"))).toEqual([]);
  });
});
