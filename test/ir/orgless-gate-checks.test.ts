// `loom.tenancy-orgless-gate` (`src/ir/validate/checks/orgless-gate-checks.ts`):
// a gate on shared (`crossTenant`) data may not read the caller's role in an
// org or the operating org; permissions are fine, and the registry is exempt.
// The runtime half (a permission gate on shared data admits any org's holder)
// is the `orgless-gate` corpus fixture.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const sys = (planMembers: string, policy: string) => `
system S {
  user { id: guid  tenantId: string  role: string  permissions: string[] }
  tenancy by user.tenantId of Org
  subdomain D {
    permissions { manage }
    context C with scaffoldHandlers {
      aggregate Org with crudish { name: string }
      aggregate Plan crossTenant with crudish { code: string ${planMembers} }
      repository Plans for Plan { }
      repository Orgs for Org { }
      policy {
        ${policy}
        write Org requires currentUser.role == "admin"
      }
    }
  }
  api Api with scaffoldApi(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required }
}`;

async function fired(src: string): Promise<string[]> {
  const { model } = await parseString(src, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.tenancy-orgless-gate")
    .map((d) => d.message);
}

describe("loom.tenancy-orgless-gate", () => {
  it("admits a permission gate on shared data, and the registry's role gate", async () => {
    expect(
      await fired(
        sys("", "write Plan requires currentUser.permissions.contains(permissions.manage)"),
      ),
    ).toEqual([]);
  });

  it("refuses the role in a policy write gate and a read gate", async () => {
    const msgs = await fired(
      sys(
        "",
        'write Plan requires currentUser.role == "admin"\n read Plan requires currentUser.role == "clerk"',
      ),
    );
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toContain("'currentUser.role'");
  });

  it("refuses the role in an operation's requires", async () => {
    const msgs = await fired(
      sys('operation retire() { requires currentUser.role == "admin"  code := "x" }', ""),
    );
    expect(msgs).toHaveLength(1);
  });

  it("refuses the operating org", async () => {
    const msgs = await fired(
      sys('operation retire() { requires organizationContext.org != null  code := "x" }', ""),
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("'organizationContext.org'");
  });
});

describe("loom.tenancy-orgless-gate — workflow instances", () => {
  const wf = (event: string) =>
    sys("operation reprice() { emit PlanRepriced { plan: id } }", "").replace(
      "      repository Plans for Plan { }",
      `      repository Plans for Plan { }
      event PlanRepriced crossTenant { plan: Plan id }
      aggregate Bill with tenantOwned, crudish { n: int  operation issue() { emit BillIssued { bill: id } } }
      repository Bills for Bill { }
      event BillIssued { bill: Bill id }
      workflow watch requires currentUser.role == "admin" {
        ${event === "PlanRepriced" ? "ref: Plan id" : "ref: Bill id"}
        create(e: ${event}) by ${event === "PlanRepriced" ? "e.plan" : "e.bill"} { }
      }`,
    );

  it("refuses a role read gate on instances a crossTenant event starts", async () => {
    const msgs = await fired(wf("PlanRepriced"));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("workflow 'watch'");
  });

  it("admits it on instances a tenant event starts", async () => {
    expect(await fired(wf("BillIssued"))).toEqual([]);
  });
});

describe("loom.tenancy-orgless-gate — dead letters", () => {
  const SRC = fs
    .readFileSync(path.resolve(__dirname, "../behavioral/dead-letters.ddd"), "utf8")
    .replace(
      "user { id: string  tenantId: string  permissions: string[] }",
      "user { id: string  tenantId: string  role: string  permissions: string[] }",
    )
    .replace(
      "read DeadLetter requires currentUser.permissions.contains(permissions.opsRead)",
      'read DeadLetter requires currentUser.role == "ops"',
    );
  const shared = SRC.replace(
    "      channel Lifecycle { carries: OrderPlaced  delivery: queue  retention: work }",
    `      aggregate Plan crossTenant with crudish { code: string  operation reprice() { emit PlanRepriced { plan: id } } }
      repository Plans for Plan { }
      event PlanRepriced crossTenant { plan: Plan id }
      channel Lifecycle { carries: [OrderPlaced, PlanRepriced]  delivery: queue  retention: work }`,
  );

  it("refuses a role gate when a durable channel carries a crossTenant event", async () => {
    const msgs = await fired(shared);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("gates the dead letters");
  });

  it("admits it when every parked delivery has an org", async () => {
    expect(await fired(SRC)).toEqual([]);
  });
});
