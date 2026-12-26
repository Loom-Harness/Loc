// `loom.tenancy-tenantless-gate` (`src/ir/validate/checks/tenant-less-gate-checks.ts`):
// a gate on shared data may not read the caller's role in a
// tenant or the operating tenant; permissions are fine, and the registry is exempt.
// The runtime half (a permission gate on shared data admits any tenant's holder)
// is the `tenant-less-gate` corpus fixture.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const sys = (planMembers: string, policy: string) => `
system S {
  roles { admin, clerk }
  user { id: guid  tenantId: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org
    permissions { manage }
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Plan has crud { code: string ${planMembers} }
      policy {
        ${policy}
        write Org requires currentUser.role == admin
      }
    }
  }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`;

async function fired(src: string): Promise<string[]> {
  const { model } = await parseString(src, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.tenancy-tenantless-gate")
    .map((d) => d.message);
}

describe("loom.tenancy-tenantless-gate", () => {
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
        "write Plan requires currentUser.role == admin\n read Plan requires currentUser.role == clerk",
      ),
    );
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toContain("'currentUser.role'");
  });

  it("refuses the role in an operation's requires", async () => {
    const msgs = await fired(
      sys('operation retire() requires currentUser.role == admin { code := "x" }', ""),
    );
    expect(msgs).toHaveLength(1);
  });

  it("refuses the operating tenant", async () => {
    const msgs = await fired(
      sys('operation retire() requires currentTenant != null { code := "x" }', ""),
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("'currentTenant'");
  });
});

describe("loom.tenancy-tenantless-gate — workflow instances", () => {
  const wf = (event: string) =>
    sys("operation reprice() { emit PlanRepriced { plan: id } }", "").replace(
      "      policy {",
      `      event PlanRepriced { plan: Plan id }
      aggregate Bill is tenantOwned has crud { n: int  operation issue() { emit BillIssued { bill: id } } }
      event BillIssued is tenantOwned { bill: Bill id }
      workflow watch requires currentUser.role == admin {
        ${event === "PlanRepriced" ? "ref: Plan id" : "ref: Bill id"}
        create(e: ${event}) by ${event === "PlanRepriced" ? "e.plan" : "e.bill"} { }
      }
      policy {`,
    );

  it("refuses a role read gate on instances a shared event starts", async () => {
    const msgs = await fired(wf("PlanRepriced"));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("workflow 'watch'");
  });

  it("admits it on instances a tenant event starts", async () => {
    expect(await fired(wf("BillIssued"))).toEqual([]);
  });
});

describe("loom.tenancy-tenantless-gate — dead letters", () => {
  const SRC = fs
    .readFileSync(path.resolve(__dirname, "../behavioral/dead-letters.ddd"), "utf8")
    .replace(
      "user { id: string  tenantId: string  permissions: string[] }",
      "roles { ops }\n  user { id: string  tenantId: string  role: string  permissions: string[] }",
    )
    .replace(
      "read DeadLetter requires currentUser.permissions.contains(permissions.opsRead)",
      "read DeadLetter requires currentUser.role == ops",
    );
  const shared = SRC.replace(
    "      channel Lifecycle { carries: OrderPlaced  delivery: queue  retention: work }",
    `      aggregate Plan has crud { code: string  operation reprice() { emit PlanRepriced { plan: id } } }
      event PlanRepriced { plan: Plan id }
      channel Lifecycle { carries: [OrderPlaced, PlanRepriced]  delivery: queue  retention: work }`,
  );

  it("refuses a role gate when a durable channel carries a shared event", async () => {
    const msgs = await fired(shared);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("gates the dead letters");
  });

  it("admits it when every parked delivery has a tenant", async () => {
    expect(await fired(SRC)).toEqual([]);
  });
});

// A registry create founds a tenant: no tenant exists yet to operate in, and where a
// membership aggregate makes the role the caller's role in a tenant, none exists
// to hold a role in.  A `write <Registry>` rule gates the create too.
const registry = (membership: string, createGate: string) => `
system S {
  user { id: guid  tenantId: string  role: string  email: string?  emailVerified: bool?  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org${membership ? " { membership using Member(manage: membersManage, profileReaders: Readers) }" : ""}
    permissions { found, membersManage }
    context C has handlers {
      aggregate Org has crud { name: string }
      ${membership}
      policy {
        write Org requires ${createGate}
      }
    }
  }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`;

const MEMBERSHIP = `policy Readers(): bool = currentUser.email != null
      aggregate Member is tenantOwned { }`;

describe("loom.tenancy-tenantless-gate — the registry create", () => {
  it("refuses the role where membership makes it a role in a tenant", async () => {
    const msgs = await fired(registry(MEMBERSHIP, 'currentUser.role == "admin"'));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("'Org.create' founds a new tenant");
    expect(msgs[0]).toContain("'currentUser.role'");
  });

  it("admits the role where it is a token claim (no membership)", async () => {
    expect(await fired(registry("", 'currentUser.role == "admin"'))).toEqual([]);
  });

  it("admits the token's permissions", async () => {
    expect(
      await fired(registry(MEMBERSHIP, "currentUser.permissions.contains(permissions.found)")),
    ).toEqual([]);
  });

  it("refuses the operating tenant, with or without membership", async () => {
    const msgs = await fired(registry("", "currentTenant != null"));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("'currentTenant'");
  });
});
