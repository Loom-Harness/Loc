// Tenancy IR lowering — slice 1a.1 of multi-tenancy Phase 1a
// (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/multi-tenancy-implementation.md).  `tenancy by user.<claim>
// of <Registry>` lowers to `SystemIR.tenancy: TenancyIR`; the
// an event's capabilities lower onto `EventIR.capabilities`.
// NO stance classification is stamped on the IR — that is derived on
// demand by the slice-1a.3 tenancy checks (derive-don't-stamp).

import { describe, expect, it } from "vitest";
import { schemaFromModule } from "../../src/system/migrations-builder.js";
import { buildLoomModel } from "../_helpers/ir.js";

const TENANCY_SOURCE = `
system Billder {
  user { id: guid  email: string  tenantId: string }
  tenancy by user.tenantId of Organization
  subdomain Billing {
    context Invoicing {
      aggregate Invoice is tenantOwned { number: string }
      aggregate Plan { code: string }
      aggregate Organization { name: string }
    }
  }
  deployable api { platform: node, contexts: [Invoicing], port: 3000, serves: none
}
}
`;

describe("tenancy by — SystemIR lowering", () => {
  it("carries the declaration as SystemIR.tenancy { claimField, registryName }", async () => {
    const ir = await buildLoomModel(TENANCY_SOURCE);
    expect(ir.systems[0]!.tenancy).toEqual({
      claimField: "tenantId",
      registryName: "Organization",
    });
  });

  it("stays undefined when the system declares no tenancy", async () => {
    const ir = await buildLoomModel(`
      system D { subdomain M { context C {
        aggregate Order { subject: string }
      }}}
    `);
    expect(ir.systems[0]!.tenancy).toBeUndefined();
  });
});

describe("event capabilities — EventIR lowering", () => {
  it("lowers `is tenantOwned` on an event and the context's `has multitenancy`", async () => {
    const ir = await buildLoomModel(`
      system S {
        user { id: guid  tenantId: string }
        tenancy by user.tenantId of Org
        subdomain D {
          context Directory { aggregate Org { name: string } }
          context Billing has multitenancy {
            aggregate Invoice { number: string }
            event Issued { invoice: Invoice id }
          }
          context Catalog {
            aggregate Plan { code: string }
            event Repriced { plan: Plan id }
            event Noted is tenantOwned { plan: Plan id }
          }
        }
      }
    `);
    const ctx = (n: string) => ir.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === n)!;
    const ev = (c: string, n: string) => ctx(c).events.find((e) => e.name === n)!;
    expect(ev("Billing", "Issued").capabilities).toEqual(["tenantOwned"]);
    expect(ev("Catalog", "Noted").capabilities).toEqual(["tenantOwned"]);
    expect(ev("Catalog", "Repriced").capabilities).toBeUndefined();
    expect(ctx("Billing").aggregates[0]!.capabilities).toContain("tenantOwned");
    expect(ctx("Catalog").aggregates[0]!.capabilities ?? []).not.toContain("tenantOwned");
  });
});

describe("tenantOwned — wire / migration sanity", () => {
  it("a `is tenantOwned` aggregate carries an internal tenantId member and its table gains the tenant_id column", async () => {
    const ir = await buildLoomModel(TENANCY_SOURCE);
    const module = ir.systems[0]!.subdomains[0]!;
    const invoice = module.contexts[0]!.aggregates.find((a) => a.name === "Invoice")!;
    // `tenantId` is `internal`: a domain member and a column, never an API-read row.
    expect(invoice.fields.map((f) => f.name)).toContain("tenantId");
    // Capability fields flow into migrations automatically (phase ⑨):
    const invoices = schemaFromModule(module).tables.find((t) => t.name === "invoices")!;
    expect(invoices.columns.map((c) => c.name)).toContain("tenant_id");
    // Shared (unmarked) aggregates get no tenant column:
    const plans = schemaFromModule(module).tables.find((t) => t.name === "plans")!;
    expect(plans.columns.map((c) => c.name)).not.toContain("tenant_id");
  });
});
