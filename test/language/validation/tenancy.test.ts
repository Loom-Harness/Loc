// AST-level tenancy checks: the removed `tenancy by` line, and the LINKING
// errors on the `tenancy using <Registry>` block and a deployable's
// `tenant: user.<claim>` — both are real cross-references, so an unknown
// aggregate or user field is a parse-level "Could not resolve reference …"
// diagnostic.  The stance checks need the merged IR and are covered by
// `test/ir/tenancy-checks.test.ts`.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

describe("tenancy — AST validation", () => {
  it("refuses `tenancy by`, naming the block and the deployable clause (loom.removed-tenancy-by)", async () => {
    const { diagnostics } = await parseString(`
      system Billder {
        user { id: guid  orgId: string }
        tenancy by user.orgId of Organization
        subdomain Billing {
          context Accounts {
            aggregate Organization is optimisticallyConcurrent { name: string }
          }
        }
      }
    `);
    const removed = diagnostics.filter((d) => d.code === "loom.removed-tenancy-by");
    expect(removed).toHaveLength(1);
    expect(removed[0]!.message).toContain("`tenancy using Organization`");
    expect(removed[0]!.message).toContain("`tenant: user.orgId`");
  });

  it("a `tenant:` claim that is not a user field is a linking error", async () => {
    const { errors } = await parseString(`
      system Billder {
        user { id: guid  email: string }
        auth { provider: keycloak  enforcement: opt }
        subdomain Billing {
          tenancy using Organization
          context Accounts has handlers {
            aggregate Organization is optimisticallyConcurrent { name: string }
          }
        }
        deployable api { platform: node contexts: [Accounts] port: 3000 auth: required tenant: user.orgId serves: none }
      }
    `);
    expect(
      errors.some((e) => /Could not resolve reference to UserField named 'orgId'/.test(e)),
    ).toBe(true);
  });

  it("a registry naming no aggregate is a linking error", async () => {
    const { errors } = await parseString(`
      system Billder {
        user { id: guid  tenantId: Organization id }
        subdomain Billing {
          tenancy using Organization
          context Invoicing {
            aggregate Invoice is tenantOwned, optimisticallyConcurrent { number: string }
          }
        }
      }
    `);
    expect(
      errors.some((e) => /Could not resolve reference to Aggregate named 'Organization'/.test(e)),
    ).toBe(true);
  });

  it("does not offer user fields outside the tenancy claim position (targeted scope)", async () => {
    // A bare user-field name in a type position must NOT resolve to the
    // `user { … }` field — the scope arm is claim-slot-only.
    const { errors } = await parseString(`
      system Billder {
        user { id: guid  tenantId: Organization id }
        subdomain Billing {
          context Accounts {
            aggregate Organization is optimisticallyConcurrent { field: tenantId }
          }
        }
      }
    `);
    // A type position that does not resolve — `tenantId` is a user CLAIM, not
    // a field type — reports as "Unknown type" (`ddd-linker.ts`).
    expect(errors.some((e) => /Unknown type 'tenantId'/.test(e))).toBe(true);
  });

  it("accepts a tenancy block whose deployable names a declared user field", async () => {
    const { errors } = await parseString(`
      system Billder {
        user { id: guid  email: string  tenantId: Organization id }
        auth { provider: keycloak  enforcement: opt }
        subdomain Billing {
          tenancy using Organization
          context Accounts has handlers {
            aggregate Organization is optimisticallyConcurrent { name: string }
            aggregate Invoice is tenantOwned, optimisticallyConcurrent { number: string }
          }
        }
        deployable api { platform: node contexts: [Accounts] port: 3000 auth: required tenant: user.tenantId serves: none }
      }
    `);
    expect(errors).toEqual([]);
  });

  it.each([
    ["is tenantOwned", "", "tenant: Accounts.Organization id"],
    ["", ", multitenancy", "tenant: string"],
    ["", ", multitenancy", 'derived tenant: string = "x"'],
  ])("refuses a `tenant` of the author's own (%s%s, %s)", async (marker, joins, member) => {
    const { diagnostics } = await parseString(`
      system Billder {
        user { id: guid  tenantId: Organization id }
        auth { provider: keycloak  enforcement: opt }
        subdomain Billing {
          tenancy using Organization
          context Accounts has handlers {
            aggregate Organization is optimisticallyConcurrent { name: string }
          }
          context Invoicing has handlers${joins} {
            aggregate Invoice ${marker} { number: string  ${member} }
          }
        }
      }
    `);
    const errors = diagnostics.filter((d) => d.severity === 1);
    expect(errors.map((d) => d.code)).toEqual(["loom.tenant-field-collision"]);
  });

  it("refuses it on a subtype of tenant data too", async () => {
    const { diagnostics } = await parseString(`
      system S {
        user { id: guid  tenantId: Org id }
        auth { provider: keycloak  enforcement: opt }
        subdomain M {
          tenancy using Org
          context C has handlers {
            aggregate Org is optimisticallyConcurrent { name: string }
            abstract aggregate Vehicle is tenantOwned { plate: string }
            aggregate Car extends Vehicle { tenant: string }
            aggregate Truck extends Vehicle { load: int }
          }
        }
      }
    `);
    const errors = diagnostics.filter((d) => d.severity === 1);
    expect(errors.map((d) => d.code)).toEqual(["loom.tenant-field-collision"]);
    expect(errors[0]!.message).toContain("'Car'");
  });
});
