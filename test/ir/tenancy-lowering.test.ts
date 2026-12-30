// Tenancy IR lowering.  The subdomain's `tenancy using <Registry>` block and
// the deployables' `tenant: user.<claim>` lower to `SystemIR.tenancy:
// TenancyIR`; the
// an event's capabilities lower onto `EventIR.capabilities`.
// NO stance classification is stamped on the IR — that is derived on
// demand by the slice-1a.3 tenancy checks (derive-don't-stamp).

import { describe, expect, it } from "vitest";
import { loweredEvent } from "../../src/ir/types/lowered.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { schemaFromModule } from "../_helpers/live-schema.js";
import { theSystem } from "../_helpers/system-view.js";

const TENANCY_SOURCE = `
system Billder {
  user { id: guid  email: string  tenantId: Organization id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Billing {
    tenancy using Organization
    context Invoicing has handlers {
      aggregate Invoice is tenantOwned, optimisticallyConcurrent { number: string }
      aggregate Plan is optimisticallyConcurrent { code: string }
      aggregate Organization is optimisticallyConcurrent { name: string }
    }
  }
  deployable api { platform: node, contexts: [Invoicing], port: 3000, auth: required, tenant: user.tenantId, serves: none }
}

language Domain { term Invoice { plural: Invoices } term Plan { plural: Plans } term Organization { plural: Organizations } }
`;

describe("tenancy — SystemIR lowering", () => {
  it("carries the declaration as SystemIR.tenancy { claimField, registryName }", async () => {
    const ir = await buildLoomModel(TENANCY_SOURCE);
    expect(theSystem(ir).tenancy).toEqual({
      claimField: "tenantId",
      registryName: "Organization",
      registryContext: "Invoicing",
      subdomain: "Billing",
    });
  });

  it("has no claim when every deployable names its tenant by header or path", async () => {
    const ir = await buildLoomModel(
      TENANCY_SOURCE.replace("tenant: user.tenantId", 'tenant: header "x-tenant"'),
    );
    expect(theSystem(ir).tenancy).toEqual({
      claimField: "",
      registryName: "Organization",
      registryContext: "Invoicing",
      subdomain: "Billing",
    });
  });

  it("stays undefined when the system declares no tenancy", async () => {
    const ir = await buildLoomModel(`
      system D { subdomain M { context C {
        aggregate Order is optimisticallyConcurrent { subject: string }
      }}}
    
language Domain { term Order { plural: Orders } }
`);
    expect(theSystem(ir).tenancy).toBeUndefined();
  });
});

describe("event capabilities — EventIR lowering", () => {
  it("lowers `is tenantOwned` on an event and the context's `has multitenancy`", async () => {
    const ir = await buildLoomModel(`
      system S {
        user { id: guid  tenantId: Org id }
        subdomain D {
          tenancy using Org
          context Directory { aggregate Org is optimisticallyConcurrent { name: string } }
          context Billing has multitenancy {
            aggregate Invoice is optimisticallyConcurrent { number: string }
            event Issued { invoice: Invoice id }
          }
          context Catalog {
            aggregate Plan is optimisticallyConcurrent { code: string }
            event Repriced { plan: Plan id }
            event Noted is tenantOwned { plan: Plan id }
          }
        }
      }
    
language Domain { term Org { plural: Orgs } term Invoice { plural: Invoices } term Plan { plural: Plans } }
`);
    const ctx = (n: string) => ir.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === n)!;
    const ev = (c: string, n: string) => loweredEvent(ctx(c).events.find((e) => e.name === n)!);
    expect(ev("Billing", "Issued").capabilities).toEqual(["tenantOwned"]);
    expect(ev("Catalog", "Noted").capabilities).toEqual(["tenantOwned"]);
    expect(ev("Catalog", "Repriced").capabilities).toBeUndefined();
    expect(ctx("Billing").aggregates[0]!.capabilities).toContain("tenantOwned");
    expect(ctx("Catalog").aggregates[0]!.capabilities ?? []).not.toContain("tenantOwned");
  });
});

describe("tenantOwned — wire / migration sanity", () => {
  it("a `is tenantOwned` aggregate carries an internal tenant member and its table gains the tenant_id column", async () => {
    const ir = await buildLoomModel(TENANCY_SOURCE);
    const module = ir.systems[0]!.subdomains[0]!;
    const invoice = module.contexts[0]!.aggregates.find((a) => a.name === "Invoice")!;
    // `tenant` is `internal`: a domain member and a column, never an API-read row.
    expect(invoice.fields.map((f) => f.name)).toContain("tenant");
    // Capability fields flow into migrations automatically (phase ⑨):
    const invoices = schemaFromModule(module).tables.find((t) => t.name === "invoices")!;
    expect(invoices.columns.map((c) => c.name)).toContain("tenant_id");
    // Shared (unmarked) aggregates get no tenant column:
    const plans = schemaFromModule(module).tables.find((t) => t.name === "plans")!;
    expect(plans.columns.map((c) => c.name)).not.toContain("tenant_id");
  });
});
