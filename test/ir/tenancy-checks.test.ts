// Gate for D-TENANCY-DEFAULT, D-TENANCY-REGISTRY (docs/decisions).
// IR-level tenancy checks (multi-tenancy Phase 1a, slice 1a.3 —
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/multi-tenancy-implementation.md §1): shared data needs no
// marker, `tenantOwned` without a `tenancy by` declaration, and a marked
// registry.  Stance is derived per aggregate via
// `classifyTenantStance` (derive-don't-stamp).  Registry existence is the
// LINKER's job since 1b.1 (`of` is a real `[Aggregate:ID]` cross-reference —
// covered in `test/language/validation/tenancy.test.ts`), so there is no
// `loom.tenancy-registry-unknown` code any more.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { classifyTenantStance } from "../../src/ir/util/tenant-stance.js";
import type { LoomDiagnostic } from "../../src/ir/validate/validate.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const TENANCY_CODES = new Set([
  "loom.tenant-owned-without-tenancy",
  "loom.tenancy-registry-marked",
  "loom.tenant-owned-claim-type",
  "loom.tenant-registry-without-tenancy",
  "loom.tenancy-registry-duplicate",
  "loom.tenancy-registry-not-target",
]);

async function tenancyDiags(source: string): Promise<LoomDiagnostic[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.code !== undefined && TENANCY_CODES.has(d.code),
  );
}

describe("registry existence is the linker's job (1b.1) — no IR code fires", () => {
  it("an unknown `of <Registry>` produces zero IR-level tenancy diagnostics", async () => {
    // The unresolved `[Aggregate:ID]` cross-reference is a parse-level
    // "Could not resolve reference to Aggregate named 'Organization'."
    // (asserted in test/language/validation/tenancy.test.ts); lowering
    // stays total via the `$refText` fallback and no themed code fires.
    const diags = await tenancyDiags(`
      system Billder {
        user { id: guid  tenantId: string }
        subdomain Billing {
          tenancy using Organization
          context Invoicing {
            aggregate Invoice is tenantOwned { number: string }
          }
        }
      }
    `);
    expect(diags).toEqual([]);
  });
});

// D-TENANCY-DEFAULT: no silent default — an aggregate without `tenantOwned` is shared data, with no marker.
describe("shared data needs no marker", () => {
  it("an aggregate outside tenant data is shared, with no diagnostic", async () => {
    const diags = await tenancyDiags(`
      system Billder {
        user { id: guid  tenantId: string }
        subdomain Billing {
          context Accounts {
            aggregate Organization { name: string }
            aggregate Invoice { number: string }
          }
        }
      }
    `);
    expect(diags).toEqual([]);
  });

  it("a concrete inherits the stance its abstract base declares", async () => {
    // D-INHERITED-CAPABILITIES: the base's `tenantOwned` — its filter, its stamp
    // and its stance — applies to every subtype, so the concrete has picked a
    // side without repeating the marker.
    const diags = await tenancyDiags(`
      system Fleets {
        user { id: guid  tenantId: string }
        subdomain D {
          tenancy using Org
          context Fleet {
            abstract aggregate Vehicle is tenantOwned { name: string }
            aggregate Car extends Vehicle { doors: int }
            abstract aggregate Plan { title: string }
            aggregate Tier extends Plan { rank: int }
            aggregate Org { title: string }
          }
        }
      }
    `);
    expect(diags).toEqual([]);
  });
});

describe("stance markers without a tenancy declaration", () => {
  it("errors on `is tenantOwned` without `tenancy by` (loom.tenant-owned-without-tenancy)", async () => {
    const diags = await tenancyDiags(`
      system Plain {
        user { id: guid  tenantId: string }
        subdomain M {
          context C {
            aggregate Invoice is tenantOwned { number: string }
          }
        }
      }
    `);
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({
      severity: "error",
      code: "loom.tenant-owned-without-tenancy",
      source: "C/Invoice",
    });
  });
});

describe("loom.tenancy-registry-marked", () => {
  it("errors when a `has multitenancy` context holds the registry", async () => {
    const diags = await tenancyDiags(`
      system Billder {
        user { id: guid  tenantId: string }
        subdomain Billing {
          tenancy using Organization
          context Accounts has multitenancy {
            aggregate Organization { name: string }
            aggregate Invoice { number: string }
          }
        }
      }
    `);
    expect(diags.map((d) => d.code)).toEqual(["loom.tenancy-registry-marked"]);
    expect(diags[0]!.message).toContain("move the registry to a context of its own");
  });

  it("errors when the registry is marked with tenantOwned", async () => {
    const diags = await tenancyDiags(`
      system Billder {
        user { id: guid  tenantId: string }
        subdomain Billing {
          tenancy using Organization
          context Accounts {
            aggregate Organization is tenantOwned { name: string }
          }
        }
      }
    `);
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({
      severity: "error",
      code: "loom.tenancy-registry-marked",
      source: "Accounts/Organization",
    });
  });
});

describe("the plan §1 worked example", () => {
  // Organization registry; Plan shared (no marker);
  // Invoice/Customer with tenantOwned — zero tenancy diagnostics.
  const WORKED_EXAMPLE = `
    system Billder {
      user { id: guid  email: string  tenantId: string }
      subdomain Billing {
        tenancy using Organization
        context Catalog {
          aggregate Plan { code: string  monthlyPrice: decimal }
        }
        context Invoicing {
          aggregate Invoice is tenantOwned { number: string  amountDue: decimal }
          aggregate Customer is tenantOwned { name: string  email: string }
        }
        context Accounts {
          aggregate Organization { name: string  active: bool = true }
        }
      }
    }
  `;

  it("produces zero tenancy diagnostics", async () => {
    expect(await tenancyDiags(WORKED_EXAMPLE)).toEqual([]);
  });

  it("classifyTenantStance derives the four stances (derive-don't-stamp)", async () => {
    const ir = await buildLoomModel(WORKED_EXAMPLE);
    const sys = ir.systems[0]!;
    const aggs = sys.subdomains[0]!.contexts.flatMap((c) => c.aggregates);
    const stanceOf = (name: string) =>
      classifyTenantStance(aggs.find((a) => a.name === name)!, sys);
    expect(stanceOf("Plan")).toBe("crossTenant");
    expect(stanceOf("Invoice")).toBe("tenantOwned");
    expect(stanceOf("Customer")).toBe("tenantOwned");
    expect(stanceOf("Organization")).toBe("registry");
  });
});

describe("loom.tenant-owned-claim-type (1b-tail)", () => {
  const sys = (claimType: string, agg: string) => `
    system Billder {
      user { id: guid  tenantId: ${claimType} }
      subdomain Billing {
        tenancy using Organization
        context Invoicing {
          ${agg}
          aggregate Organization { name: string }
        }
      }
      deployable api { platform: node contexts: [Invoicing] port: 3000 auth: required tenant: user.tenantId serves: none }
    }
  `;

  it("errors when a tenantOwned aggregate exists under a non-string claim", async () => {
    const diags = await tenancyDiags(
      sys("guid", `aggregate Invoice is tenantOwned { number: string }`),
    );
    const hit = diags.find((d) => d.code === "loom.tenant-owned-claim-type");
    expect(hit?.severity).toBe("error");
    expect(hit?.message).toContain("tenantId: string");
  });

  it("does not fire for a registry-only system with a guid claim (same-typed self-scope)", async () => {
    const diags = await tenancyDiags(sys("guid", `aggregate Plan { code: string }`));
    expect(diags.filter((d) => d.code === "loom.tenant-owned-claim-type")).toEqual([]);
  });

  it("does not fire for a string claim with tenantOwned aggregates", async () => {
    const diags = await tenancyDiags(
      sys("string", `aggregate Invoice is tenantOwned { number: string }`),
    );
    expect(diags.filter((d) => d.code === "loom.tenant-owned-claim-type")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// tenantRegistry tree capability.
// The registry opts into the tree (`parent: Self id?`) by
// carrying `is tenantRegistry`.  These structural checks verify the
// facts field-presence can't: only under a `tenancy by` system, exactly one
// aggregate, and on the `of <Registry>` target.
// ---------------------------------------------------------------------------

describe("tenantRegistry structural checks", () => {
  it("accepts the registry (the `of` target) carrying `is tenantRegistry`", async () => {
    const diags = await tenancyDiags(`
      system Billder {
        user { id: guid  tenantId: string }
        subdomain Platform {
          tenancy using Organization
          context Accounts {
            aggregate Organization is tenantRegistry {
              name: string
            }
          }
        }
      }
    `);
    expect(diags).toEqual([]);
  });

  it("errors when `is tenantRegistry` has no `tenancy by` line", async () => {
    const diags = await tenancyDiags(`
      system Billder {
        subdomain Platform {
          context Accounts {
            aggregate Organization is tenantRegistry {
              name: string
            }
          }
        }
      }
    `);
    expect(diags.map((d) => [d.code, d.source])).toEqual([
      ["loom.tenant-registry-without-tenancy", "Accounts/Organization"],
    ]);
  });

  it("a second authored marker is a stray marker, not a second registry", async () => {
    const diags = await tenancyDiags(`
      system Billder {
        user { id: guid  tenantId: string }
        subdomain Platform {
          tenancy using Organization
          context Accounts {
            aggregate Organization is tenantRegistry {
              name: string
            }
            aggregate Division is tenantRegistry {
              name: string
            }
          }
        }
      }
    `);
    // The block writes Organization's marker; Division's authored one is on the
    // wrong aggregate.  A second registry is a second block (the AST check).
    expect(
      diags
        .filter((d) => d.code.startsWith("loom.tenancy-registry"))
        .map((d) => [d.code, d.source]),
    ).toEqual([["loom.tenancy-registry-not-target", "Accounts/Division"]]);
  });

  it("errors when a NON-registry aggregate is tenantRegistry", async () => {
    const diags = await tenancyDiags(`
      system Billder {
        user { id: guid  tenantId: string }
        subdomain Platform {
          tenancy using Organization
          context Accounts {
            aggregate Organization { name: string }
            aggregate Division is tenantRegistry {
              name: string
            }
          }
        }
      }
    `);
    // Division is also unmarked (no stance), so `loom.tenancy-stance-unmarked`
    // fires alongside — assert the registry-target code specifically.
    expect(diags.filter((d) => d.code === "loom.tenancy-registry-not-target")).toMatchObject([
      { code: "loom.tenancy-registry-not-target", source: "Accounts/Division" },
    ]);
  });
});
