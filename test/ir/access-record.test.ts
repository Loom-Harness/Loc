import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { accessRecord, switchLeavesHomeTenant } from "../../src/ir/plan/access-record.js";
import type { LoomDiagnostic } from "../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../src/ir/validate/checks/frozen-target-checks.js";
import { parseString } from "../_helpers/parse.js";
import { systemsOf, theSystem } from "../_helpers/system-view.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// The access record is built in: a system whose registry rung lets a caller
// switch into a foreign tenant carries `AccessRecord` in the registry's context,
// with nothing declared.  Writing `is accessRecord` by hand is refused.

const RUNG = `allow on Org when currentUser.role == support`;

const system = (
  opts: { rung?: boolean | string; aggregate?: string; platform?: string } = {},
): string => `
system S {
  roles { support name }
  user { id: guid  tenantId: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Note is tenantOwned has crud { text: string }
      ${opts.aggregate ?? ""}
      policy {
        ${opts.rung === false ? "" : typeof opts.rung === "string" ? opts.rung : RUNG}
        read Org requires true
        write Org requires true
      }
    }
  }
  api A has routes(of: M)
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable d {
    platform: ${platformSource(opts.platform ?? "node")}
    contexts: [C]
    dataSources: [st]
    serves: A
    port: 4000
    auth: required tenant: user.tenantId
  }
}`;

async function enriched(source: string) {
  const { model } = await parseString(source, { validate: false });
  return enrichLoomModel(lowerModel(model));
}

async function parseCodes(source: string): Promise<string[]> {
  const { diagnostics } = await parseString(source);
  return diagnostics
    .map((d) => String(d.code ?? ""))
    .filter((c) => c.startsWith("loom.access-record"));
}

describe("the access record is built in where a switch can leave the home tenant", () => {
  it("the registry rung brings the built-in, with nothing declared", async () => {
    const sys = theSystem(await enriched(system()));
    const plan = accessRecord(sys);
    expect(plan?.aggregate.name).toBe("AccessRecord");
    expect(plan?.aggregate.builtin).toBe(true);
    expect(plan?.context.name).toBe("C");
    expect(switchLeavesHomeTenant(sys)).toBe(true);
  });

  it("a registry share that stays inside the floor brings none", async () => {
    const share = "allow read on Org as o where o.name == currentUser.role";
    expect(accessRecord(theSystem(await enriched(system({ rung: share }))))).toBeUndefined();
  });

  it("a registry whose reads stay in the caller's tree brings none", async () => {
    const bare = theSystem(await enriched(system({ rung: false })));
    expect(accessRecord(bare)).toBeUndefined();
    expect(switchLeavesHomeTenant(bare)).toBe(false);
  });

  it("carries the five fields, in the operating tenant", async () => {
    const sys = theSystem(await enriched(system()));
    const fields = accessRecord(sys)!.aggregate.fields.map((f) => f.name);
    expect(fields).toEqual(["tenantId", "actor", "reason", "firstSeen", "lastSeen", "count"]);
    expect(accessRecord(sys)!.aggregate.capabilities).toContain("tenantOwned");
  });

  it("refuses `is accessRecord` written by hand, pointing to the built-in", async () => {
    const src = system({ aggregate: "aggregate Record is tenantOwned, accessRecord { }" });
    expect(await parseCodes(src)).toEqual(["loom.access-record-builtin"]);
    expect(await parseCodes(system())).toEqual([]);
  });
});

describe("an access record on a frozen target", () => {
  async function refusals(platform: string): Promise<LoomDiagnostic[]> {
    const loom = await enriched(system({ platform }));
    const out: LoomDiagnostic[] = [];
    for (const sys of systemsOf(loom)) validateFrozenTargets(sys, out);
    return out.filter((d) => d.message.includes("access record"));
  }

  it("is silent on node", async () => {
    expect(await refusals("node")).toEqual([]);
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on %s", async (platform) => {
    const found = await refusals(platform);
    expect(found.map((d) => d.code)).toEqual(["loom.target-frozen-unsupported"]);
  });
});
