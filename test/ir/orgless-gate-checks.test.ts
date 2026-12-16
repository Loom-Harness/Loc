// `loom.tenancy-orgless-gate` (`src/ir/validate/checks/orgless-gate-checks.ts`):
// a gate on shared (`crossTenant`) data may not read the caller's role in an
// org or the operating org; permissions are fine, and the registry is exempt.
// The runtime half (a permission gate on shared data admits any org's holder)
// is the `orgless-gate` corpus fixture.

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
