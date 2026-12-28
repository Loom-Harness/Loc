// The node second line behind `loom.tenantless-tenant-work`: a tenant-owned
// insert with no principal in scope and no tenant of its own is refused at run
// time instead of persisting an empty tenant.  Wiring nothing boots: phase ⑦
// refuses every body that would reach the guard, so no corpus fixture can.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
system S {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      aggregate Doc is tenantOwned, optimisticallyConcurrent has crud { title: string }
      policy { write Org requires currentUser.isSystem }
    }
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable d { platform: node  contexts: [C]  dataSources: [st]  port: 4000  auth: required tenant: user.tenantId   serves: none
}
}`;

describe("tenant-less insert guard (node)", () => {
  it("refuses a tenant-owned insert with neither a principal nor a tenant", async () => {
    const files = await generateSystemFiles(SRC);
    const stamp = [...files].find(([p]) => p.endsWith("platform/audit-stamp.ts"))?.[1] ?? "";
    const insert = stamp.slice(stamp.indexOf("export function stampInsertDoc"));
    expect(insert).toContain(
      '  if (!ctx?.currentUser && (row.tenantId == null || row.tenantId === "")) {',
    );
    // Before the principal-less return, or it never runs.
    const unstamped = insert.indexOf("if (!currentUser) return { ...row };");
    expect(unstamped).toBeGreaterThan(-1);
    expect(insert.indexOf("row.tenantId == null")).toBeLessThan(unstamped);
    // The registry carries no tenant column, so it takes no guard.
    const org = stamp.slice(stamp.indexOf("export function stampInsertOrg"));
    expect(org.slice(0, org.indexOf("\n}\n"))).not.toContain("row.tenantId");
  });
});
