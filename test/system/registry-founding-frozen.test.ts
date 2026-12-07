import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { LoomDiagnostic } from "../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../src/ir/validate/checks/frozen-target-checks.js";
import { parseValid } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// A tenancy registry whose `create` raises a `crossTenant` event is rendered on
// node only: every other backend refuses it.

const system = (platform: string, create: string): string => `
system Reg {
  user { id: string  tenantId: string  role: string }
  tenancy by user.tenantId of Org
  subdomain Core {
    context People {
      aggregate Org { name: string  ${create} }
      event Founded crossTenant { org: Org id }
      policy { write Org requires currentUser.role == "admin" }
    }
  }
  api RegApi from Core
  storage primary { type: postgres }
  resource state { for: People, kind: state, use: primary }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [People]
    dataSources: [state]
    serves: RegApi
    port: 4000
    auth: required
  }
}`;

const FOUNDING = "create(name: string) { name := name  emit Founded { org: id } }";
const PLAIN = "create(name: string) { name := name }";

async function diags(platform: string, create: string): Promise<LoomDiagnostic[]> {
  const loom = enrichLoomModel(lowerModel(await parseValid(system(platform, create))));
  const out: LoomDiagnostic[] = [];
  for (const sys of loom.systems) validateFrozenTargets(sys, out);
  return out.filter((d) => d.message.includes("crossTenant"));
}

describe("a registry create that raises a crossTenant event on a frozen target", () => {
  it("is silent on node", async () => {
    expect(await diags("node", FOUNDING)).toEqual([]);
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on %s", async (platform) => {
    const found = await diags(platform, FOUNDING);
    expect(found.map((d) => d.code)).toEqual(["loom.target-frozen-unsupported"]);
  });

  it("is not refused when the create raises nothing", async () => {
    expect(await diags("java", PLAIN)).toEqual([]);
  });
});
