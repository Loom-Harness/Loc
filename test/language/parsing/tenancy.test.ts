// Tenancy surface: the `tenancy using <Registry>` block in a subdomain
// (registry → an aggregate, resolved via `.ref`), a deployable's
// `tenant: user.<claim>` (claim → the system's `user { … }` field), the
// `crossTenant` aggregate header flag, and the soft-keyword escape hatches
// (`tenancy` / `crossTenant` stay legal as field / parameter / expression
// names).  The stance lint is not asserted here.

import { describe, expect, it } from "vitest";
import type {
  Aggregate,
  BoundedContext,
  Deployable,
  Subdomain,
  System,
} from "../../../src/language/generated/ast.js";
import { isAggregate, isDeployable, isSubdomain } from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { parseString } from "../../_helpers/parse.js";

function systemOf(model: import("../../../src/language/generated/ast.js").Model): System {
  const sys = model.members.find((m) => m.$type === "System") as System | undefined;
  if (!sys) throw new Error("no system in model");
  return sys;
}

function aggByName(sys: System, name: string): Aggregate {
  for (const m of sys.members) {
    const contexts: BoundedContext[] =
      m.$type === "Subdomain"
        ? (m as Subdomain).contexts
        : m.$type === "BoundedContext"
          ? [m as BoundedContext]
          : [];
    for (const ctx of contexts) {
      for (const cm of ctx.members) {
        if (isAggregate(cm) && cm.name === name) return cm;
      }
    }
  }
  throw new Error(`aggregate ${name} not found`);
}

describe("tenancy using — the subdomain block and the deployable claim", () => {
  it("resolves the block's registry and the deployable's claim as cross-references", async () => {
    const { model, errors } = await parseString(`
      system Billder {
        user { id: guid  tenantId: string }
        subdomain Billing {
          tenancy using Organization
          context Accounts {
            aggregate Organization { name: string }
          }
        }
        deployable api { platform: node contexts: [Accounts] port: 3000 auth: required tenant: user.tenantId serves: none }
      }
    `);
    expect(errors).toEqual([]);
    const sys = systemOf(model);
    const block = sys.members.filter(isSubdomain)[0]!.tenancies[0]!;
    // Both bindings are real cross-references: goto-definition / rename /
    // find-refs work through the standard linker.
    expect(block.registry.$refText).toBe("Organization");
    expect(block.registry.ref?.name).toBe("Organization");
    expect(isAggregate(block.registry.ref!)).toBe(true);
    const dep = sys.members.find(isDeployable) as Deployable;
    expect(dep.tenant?.claim?.$refText).toBe("tenantId");
    expect(dep.tenant?.claim?.ref?.name).toBe("tenantId");
    expect(dep.tenant?.claim?.ref?.$type).toBe("UserField");
  });

  it("parses with a different claim name (`user.orgId`)", async () => {
    const { model, errors } = await parseString(`
      system D {
        user { id: guid  orgId: string }
        subdomain M { tenancy using Org context C {
          aggregate Org { name: string }
        }}
        deployable api { platform: node contexts: [C] port: 3000 auth: required tenant: user.orgId serves: none }
      }
    `);
    expect(errors).toEqual([]);
    const sys = systemOf(model);
    expect(sys.members.filter(isSubdomain)[0]!.tenancies[0]!.registry.ref?.name).toBe("Org");
    expect((sys.members.find(isDeployable) as Deployable).tenant?.claim?.ref?.name).toBe("orgId");
  });
});

describe("crossTenant — aggregate header flag grammar", () => {
  it("parses on a plain aggregate header (`aggregate Plan crossTenant { … }`)", async () => {
    const { model, errors } = await parseString(`
      system D {
        subdomain M { context C {
          aggregate Plan crossTenant { code: string }
        }}
      }
    `);
    expect(errors).toEqual([]);
    const plan = aggByName(systemOf(model), "Plan");
    expect(plan.crossTenant).toBe(true);
  });

  it("parses crossTenant before a header (`crossTenant is …`)", async () => {
    const { model, errors } = await parseString(`
      system D {
        subdomain M { context C {
          aggregate Invoice crossTenant is auditable { number: string }
        }}
      }
    `);
    expect(errors).toEqual([]);
    const invoice = aggByName(systemOf(model), "Invoice");
    expect(invoice.crossTenant).toBe(true);
    expect(invoice.header?.items[0]?.call.name).toBe("auditable");
  });

  it("stays absent (falsy) on an unmarked aggregate", async () => {
    const { model, errors } = await parseString(`
      system D {
        subdomain M { context C {
          aggregate Order { subject: string }
        }}
      }
    `);
    expect(errors).toEqual([]);
    expect(aggByName(systemOf(model), "Order").crossTenant).toBeFalsy();
  });
});

describe("tenancy surface — structural printer roundtrip", () => {
  it("prints `tenancy using …` and `crossTenant` back to re-parsing source", async () => {
    const source = `
      system Billder {
        user { id: guid  tenantId: string }
        subdomain Billing {
          tenancy using Organization
          context Catalog {
            aggregate Plan crossTenant { code: string }
            aggregate Organization { name: string }
          }
        }
      }
    `;
    const { model, errors } = await parseString(source);
    expect(errors).toEqual([]);
    const printed = printStructural(systemOf(model));
    expect(printed).toContain("tenancy using Organization");
    expect(printed).toContain("aggregate Plan crossTenant {");
    // Roundtrip: the printed source re-parses to the same declared facts.
    const reparsed = await parseString(printed);
    expect(reparsed.errors).toEqual([]);
    const sys = systemOf(reparsed.model);
    const block = sys.members.filter(isSubdomain)[0]!.tenancies[0]!;
    expect(block.registry.ref?.name).toBe("Organization");
    expect(aggByName(sys, "Plan").crossTenant).toBe(true);
  });
});

describe("tenancy / crossTenant stay legal as ordinary identifiers (soft keywords)", () => {
  it("a field named `tenancy` / `crossTenant` still parses and is readable in expressions", async () => {
    const { errors } = await parseString(`
      system D {
        subdomain M { context C {
          aggregate Order {
            tenancy: string
            crossTenant: bool
            derived hasTenancy: bool = this.tenancy != ""
            derived isCross: bool = this.crossTenant
          }
        }}
      }
    `);
    expect(errors).toEqual([]);
  });

  it("a parameter named `tenancy` still parses (LooseName position)", async () => {
    const { errors } = await parseString(`
      system D {
        subdomain M { context C {
          aggregate Order {
            subject: string
            operation rename(tenancy: string) {
              subject := tenancy
            }
          }
        }}
      }
    `);
    expect(errors).toEqual([]);
  });
});
