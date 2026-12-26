import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { membershipRole } from "../../src/ir/plan/membership-role.js";
import type { LoomDiagnostic } from "../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../src/ir/validate/checks/frozen-target-checks.js";
import { parseValid } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { systemsOf, theSystem } from "../_helpers/system-view.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// A tenant membership is rendered on node only: every other backend refuses it.

const system = (platform: string): string => `
system Mem {
  roles { admin }
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org { membership using Member(manage: membersManage, profileReaders: Readers) }
    permissions { membersManage }
    sensitivity { pii }
    context People has handlers {
      aggregate Org has crud { name: string }
      policy Readers(): bool = currentUser.email != null
      aggregate Member is tenantOwned {
        operation rename(to: string) requires currentUser.role == admin {
          name := to
        }
      }
    }
  }
  api MemApi has routes(of: Core)
  storage primary { type: postgres }
  resource state { for: People, kind: state, use: primary }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [People]
    dataSources: [state]
    serves: MemApi
    port: 4000
    auth: required tenant: user.tenantId
  }
}`;

async function diags(platform: string): Promise<LoomDiagnostic[]> {
  const loom = enrichLoomModel(lowerModel(await parseValid(withPlurals(system(platform)))));
  const out: LoomDiagnostic[] = [];
  for (const sys of systemsOf(loom)) validateFrozenTargets(sys, out);
  return out.filter((d) => d.message.includes("tenant membership"));
}

describe("a tenant membership on a frozen target", () => {
  it("is found by the plan", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(withPlurals(system("node")))));
    const plan = membershipRole(theSystem(loom));
    expect(plan?.aggregate.name).toBe("Member");
    expect(plan?.repository?.name).toBe("Members");
  });

  it("is silent on node", async () => {
    expect(await diags("node")).toEqual([]);
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on %s", async (platform) => {
    const found = await diags(platform);
    expect(found.length).toBeGreaterThanOrEqual(2);
    expect(new Set(found.map((d) => d.code))).toEqual(new Set(["loom.target-frozen-unsupported"]));
  });
});

describe("currentUser.role without a role claim", () => {
  it("types in a system with a membership aggregate and is refused without one", async () => {
    await expect(parseValid(withPlurals(system("node")))).resolves.toBeDefined();
    const without = system("node")
      .replace(" { membership using Member(manage: membersManage, profileReaders: Readers) }", "")
      .replace("sensitivity { pii }", "");
    await expect(parseValid(withPlurals(without))).rejects.toThrow(/not a claim on the principal/);
  });
});
