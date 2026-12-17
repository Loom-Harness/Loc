// Tenancy IR lowering.  The subdomain's `tenancy using <Registry>` block and
// the deployables' `tenant: user.<claim>` lower to `SystemIR.tenancy:
// TenancyIR`; the
// `crossTenant` aggregate header flag lowers to `AggregateIR.crossTenant`.
// NO stance classification is stamped on the IR — that is derived on
// demand by the slice-1a.3 tenancy checks (derive-don't-stamp).

import { describe, expect, it } from "vitest";
import { schemaFromModule } from "../../src/system/migrations-builder.js";
import { buildLoomModel } from "../_helpers/ir.js";

const TENANCY_SOURCE = `
system Billder {
  user { id: guid  email: string  tenantId: string }
  subdomain Billing {
    tenancy using Organization
    context Invoicing {
      aggregate Invoice is tenantOwned { number: string }
      aggregate Plan crossTenant { code: string }
      aggregate Organization { name: string }
    }
  }
  deployable api { platform: node, contexts: [Invoicing], port: 3000, auth: required, tenant: user.tenantId, serves: none }
}
`;

describe("tenancy — SystemIR lowering", () => {
  it("carries the declaration as SystemIR.tenancy { claimField, registryName }", async () => {
    const ir = await buildLoomModel(TENANCY_SOURCE);
    expect(ir.systems[0]!.tenancy).toEqual({
      claimField: "tenantId",
      registryName: "Organization",
    });
  });

  it("has no claim when every deployable names its org by header or path", async () => {
    const ir = await buildLoomModel(
      TENANCY_SOURCE.replace("tenant: user.tenantId", 'tenant: header "x-tenant"'),
    );
    expect(ir.systems[0]!.tenancy).toEqual({ claimField: "", registryName: "Organization" });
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

describe("crossTenant — AggregateIR lowering", () => {
  it("lowers the header flag onto the aggregate, false when unmarked, like isAbstract", async () => {
    const ir = await buildLoomModel(TENANCY_SOURCE);
    const aggs = ir.systems[0]!.subdomains[0]!.contexts[0]!.aggregates;
    const byName = new Map(aggs.map((a) => [a.name, a]));
    expect(byName.get("Plan")!.crossTenant).toBe(true);
    // Unmarked aggregates carry `false`, like isAbstract:
    expect(byName.get("Invoice")!.crossTenant).toBe(false);
    expect(byName.get("Organization")!.crossTenant).toBe(false);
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
    // crossTenant / unmarked aggregates get no tenant column:
    const plans = schemaFromModule(module).tables.find((t) => t.name === "plans")!;
    expect(plans.columns.map((c) => c.name)).not.toContain("tenant_id");
  });
});
