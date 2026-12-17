// The event-org fact (`eventOrg`, `src/ir/util/tenant-stance.ts`) and the
// shared-data facts over it (`src/ir/plan/event-org.ts`): which events carry an org,
// which contexts are shared, and which references from shared data reach into
// tenant data.  The behaviour (a tenant event's fold row lands in the raiser's
// org) is the `event-org` corpus fixture; this file covers the derived lists.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { orglessTenantRefs, sharedContexts } from "../../../src/ir/plan/event-org.js";
import type { SystemIR } from "../../../src/ir/types/loom-ir.js";
import { eventOrg } from "../../../src/ir/util/tenant-stance.js";
import { renderSystemOpenApi } from "../../../src/system/openapi.js";
import { parseString } from "../../_helpers/parse.js";

const SRC = `
system S {
  user { id: guid  tenantId: string }
  subdomain D {
    tenancy using Org
    context Billing with scaffoldHandlers {
      aggregate Invoice with tenantOwned, crudish { number: string }
      event InvoiceIssued { invoice: Invoice id }
      repository Invoices for Invoice { }
    }
    context Catalog with scaffoldHandlers {
      valueObject Origin { invoice: Invoice id? }
      aggregate Plan crossTenant with crudish {
        code: string
        lines: Invoice id[]
        origin: Origin?
        operation reprice() { emit PlanRepriced { plan: id } }
      }
      event PlanRepriced crossTenant { plan: Plan id  cause: Invoice id? }
      repository Plans for Plan { }
    }
    context Directory with scaffoldHandlers {
      aggregate Org with crudish { name: string }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api Api with scaffoldApi(of: D)
  storage pg { type: postgres }
  resource b { for: Billing, kind: state, use: pg }
  resource c { for: Catalog, kind: state, use: pg }
  resource o { for: Directory, kind: state, use: pg }
  deployable api {
    platform: node
    contexts: [Billing, Catalog, Directory]
    dataSources: [b, c, o]
    serves: Api
    port: 3000
    auth: required
    tenant: user.tenantId
  }
}`;

async function load(src: string) {
  const { model } = await parseString(src, { validate: false });
  const loom = enrichLoomModel(lowerModel(model));
  const sys = loom.systems[0] as unknown as SystemIR;
  const ctx = (name: string) =>
    sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === name)!;
  return { loom, sys, ctx };
}

describe("event org", () => {
  it("a tenant event carries an org; a crossTenant event does not", async () => {
    const { sys, ctx } = await load(SRC);
    const ev = (c: string, n: string) => ctx(c).events.find((e) => e.name === n)!;
    expect(eventOrg(sys, ev("Billing", "InvoiceIssued"))).toBe("org");
    expect(eventOrg(sys, ev("Catalog", "PlanRepriced"))).toBe("none");
  });

  it("no event carries an org without tenancy", async () => {
    const { sys, ctx } = await load(SRC);
    expect(eventOrg({ tenancy: undefined }, ctx("Billing").events[0]!)).toBe("none");
    expect(eventOrg(sys, ctx("Billing").events[0]!)).toBe("org");
  });
});

describe("shared contexts", () => {
  it("lists the contexts holding only org-less data, the registry's included", async () => {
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
      .replace("with tenantOwned, crudish", "with crudish")
      .replace("aggregate Plan crossTenant", "aggregate Plan")
      .replace("event PlanRepriced crossTenant", "event PlanRepriced");
    const { sys, loom } = await load(plain);
    expect(sharedContexts(sys)).toEqual([]);
    const doc = JSON.parse([...renderSystemOpenApi(loom.systems[0]!).values()][0]!);
    expect(doc).not.toHaveProperty("x-shared-contexts");
  });
});

describe("org-less references into tenant data", () => {
  it("finds ids of tenant data in lists, optionals, value objects and crossTenant events", async () => {
    const { sys, ctx } = await load(SRC);
    expect(orglessTenantRefs(sys, ctx("Catalog"))).toEqual([
      { owner: "Plan", ownerKind: "aggregate", field: "lines", target: "Invoice" },
      { owner: "Plan", ownerKind: "aggregate", field: "origin.invoice", target: "Invoice" },
      { owner: "PlanRepriced", ownerKind: "event", field: "cause", target: "Invoice" },
    ]);
  });

  it("tenant data may reference tenant data", async () => {
    const { sys, ctx } = await load(SRC);
    expect(orglessTenantRefs(sys, ctx("Billing"))).toEqual([]);
  });
});
