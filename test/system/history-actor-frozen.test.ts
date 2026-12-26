import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { historyActor, resolvesHistoryActors } from "../../src/ir/plan/history-actor.js";
import type { LoomDiagnostic } from "../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../src/ir/validate/checks/frozen-target-checks.js";
import { parseValid } from "../_helpers/index.js";
import { systemsOf, theSystem } from "../_helpers/system-view.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// A history whose actors resolve from the viewed tenant's memberships is
// rendered on node only: every other backend refuses the audited aggregate.

const system = (platform: string, membership = true): string => `
system Mem {
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org${membership ? " { membership using Member(manage: membersManage, profileReaders: Readers) }" : ""}
    permissions { membersManage }
    sensitivity { pii }
    context People has handlers {
      aggregate Org has crud { name: string }
      ${
        membership
          ? `policy Readers(): bool = currentUser.email != null
      aggregate Member is tenantOwned { }`
          : ""
      }
      aggregate Account is changeAudited, tenantOwned has crud { label: string }
      aggregate Loose is changeAudited has crud { label: string }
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

async function diags(platform: string, membership = true): Promise<LoomDiagnostic[]> {
  const loom = enrichLoomModel(lowerModel(await parseValid(system(platform, membership))));
  const out: LoomDiagnostic[] = [];
  for (const sys of systemsOf(loom)) validateFrozenTargets(sys, out);
  return out.filter((d) => d.message.includes("history with each actor"));
}

describe("a history that resolves its actors on a frozen target", () => {
  it("is found by the plan: tenant-scoped audited aggregates only", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(system("node"))));
    const sys = theSystem(loom);
    const plan = historyActor(sys);
    expect(plan?.membership?.aggregate.name).toBe("Member");
    const ctx = sys.subdomains[0]!.contexts[0]!;
    const resolving = ctx.aggregates.filter((a) => resolvesHistoryActors(plan, ctx, a));
    expect(resolving.map((a) => a.name)).toEqual(["Account"]);
    const bare = theSystem(enrichLoomModel(lowerModel(await parseValid(system("node", false)))));
    expect(historyActor(bare)).toMatchObject({ membership: undefined });
  });

  it("is silent on node", async () => {
    expect(await diags("node")).toEqual([]);
  });

  it("is silent without a membership, on every platform", async () => {
    for (const platform of ["node", "dotnet", "java", "python", "elixir"])
      expect(await diags(platform, false)).toEqual([]);
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on %s", async (platform) => {
    const found = await diags(platform);
    expect(found.map((d) => d.code)).toEqual(["loom.target-frozen-unsupported"]);
    expect(found[0]?.message).toContain("aggregate 'Account' (its history)");
  });
});
