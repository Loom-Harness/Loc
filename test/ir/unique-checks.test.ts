// IR-level `unique (...)` checks (uniqueness-and-indexes.md §5, §8) — the two
// rules that need the merged, type-resolved IR:
//   - loom.unique-valueobject-field    — a value-object column has no single
//                                         physical column to constrain (error)
//   - loom.unique-ignoring-invalid      — `ignoring tenantOwned` on an aggregate
//                                         that is not tenant-owned (error)

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { LoomDiagnostic } from "../../src/ir/validate/validate.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

async function uniqueDiags(source: string): Promise<LoomDiagnostic[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter((d) =>
    (d.code ?? "").startsWith("loom.unique-"),
  );
}

describe("loom.unique-valueobject-field", () => {
  it("rejects a value-object column (no single physical column)", async () => {
    const diags = await uniqueDiags(`
      system Shop {
        subdomain Sales {
          context Ordering {
            valueObject Cost { amount: decimal  currency: string }
            aggregate Product {
              sku: string
              price: Cost
              unique (price)
            }
            repository Products for Product { }
          }
        }
      }
    `);
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({ severity: "error", code: "loom.unique-valueobject-field" });
    expect(diags[0]!.message).toContain("'price'");
  });

  it("accepts a scalar column key (no diagnostics)", async () => {
    const diags = await uniqueDiags(`
      system Shop {
        subdomain Sales {
          context Ordering {
            aggregate Product {
              sku: string
              unique (sku)
            }
            repository Products for Product { }
          }
        }
      }
    `);
    expect(diags).toEqual([]);
  });
});

describe("loom.unique-ignoring-invalid", () => {
  const sys = (agg: string) => `
    system Billder {
      user { id: guid  tenantId: string }
      tenancy by user.tenantId of Organization
      subdomain Billing {
        context Accounts {
          aggregate Organization { name: string }
          ${agg}
          repository Invoices for Invoice { }
        }
      }
    }
  `;
  const codes = async (src: string) =>
    (await uniqueDiags(src)).filter((d) => d.severity === "error").map((d) => d.code);

  it("admits a per-tenant key and a global key on a tenant-owned aggregate", async () => {
    expect(
      await codes(
        sys(
          `aggregate Invoice with tenantOwned { number: string  serial: string  unique (number)  unique (serial) ignoring tenantOwned }`,
        ),
      ),
    ).toEqual([]);
  });

  it("refuses `ignoring tenantOwned` on an aggregate that is not tenant-owned", async () => {
    expect(
      await codes(
        sys(
          `aggregate Invoice crossTenant { number: string  unique (number) ignoring tenantOwned }`,
        ),
      ),
    ).toEqual(["loom.unique-ignoring-invalid"]);
  });

  it("refuses ignoring any other capability", async () => {
    expect(
      await codes(
        sys(
          `aggregate Invoice with tenantOwned, softDeletable { number: string  unique (number) ignoring softDeletable }`,
        ),
      ),
    ).toEqual(["loom.unique-ignoring-invalid"]);
  });
});

describe("`unique (…) ignoring tenantOwned` on a frozen target", () => {
  const sys = (platform: string) => `
    system Stock {
      user { id: guid  tenantId: string }
      tenancy by user.tenantId of Org
      subdomain S {
        context C with scaffoldHandlers {
          aggregate Org with crudish { name: string }
          aggregate Item with tenantOwned, crudish { serial: string  unique (serial) ignoring tenantOwned }
          policy { write Org requires currentUser.isSystem }
        }
      }
      api Api with scaffoldApi(of: S)
      storage pg { type: postgres }
      resource st { for: C, kind: state, use: pg }
      deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: Api, port: 3000, auth: required }
    }`;
  const frozen = async (platform: string) => {
    const { model } = await parseString(sys(platform), { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.code === "loom.target-frozen-unsupported")
      .map((d) => d.message);
  };

  it("is refused on a frozen backend and renders on node", async () => {
    const java = await frozen("java");
    expect(java).toHaveLength(1);
    expect(java[0]).toContain("unique (serial) ignoring tenantOwned");
    expect(await frozen("node")).toEqual([]);
  });
});
