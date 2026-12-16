import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { accessRecord, switchLeavesHomeOrg } from "../../src/ir/plan/access-record.js";
import type { LoomDiagnostic } from "../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../src/ir/validate/checks/frozen-target-checks.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// An access record is the aggregate a switch outside the caller's top-level org
// writes; a system whose registry lets a caller switch there must declare one.

const RUNG = `allow crossTenant on Org when currentUser.role == support`;

const system = (
  opts: { rung?: boolean | string; aggregate?: string; platform?: string } = {},
): string => `
system S {
  roles { support name }
  user { id: guid  tenantId: string  role: string }
  tenancy by user.tenantId of Org
  subdomain M {
    context C with scaffoldHandlers {
      aggregate Org with crudish { name: string  implements tenantRegistry }
      aggregate Note with tenantOwned, crudish { text: string }
      ${opts.aggregate ?? ""}
      policy {
        ${opts.rung === false ? "" : typeof opts.rung === "string" ? opts.rung : RUNG}
        read Org requires true
        write Org requires true
      }
    }
  }
  api A with scaffoldApi(of: M)
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable d {
    platform: ${platformSource(opts.platform ?? "node")}
    contexts: [C]
    dataSources: [st]
    serves: A
    port: 4000
    auth: required
  }
}`;

async function enriched(source: string) {
  const { model } = await parseString(source, { validate: false });
  return enrichLoomModel(lowerModel(model));
}

async function codes(source: string): Promise<string[]> {
  return validateLoomModel(await enriched(source))
    .map((d) => d.code ?? "")
    .filter((c) => c.startsWith("loom.access-record"));
}

describe("the access record is required where a switch can leave the top org", () => {
  const RECORD = "aggregate Record with tenantOwned, accessRecord { }";

  it("refuses a registry with a crossTenant rung and no access record", async () => {
    expect(await codes(system())).toEqual(["loom.access-record-required"]);
  });

  it("refuses a registry with a crossTenant read row rule and no access record", async () => {
    const rule = "allow crossTenant read on Org as o where o.name == currentUser.role";
    expect(await codes(system({ rung: rule }))).toEqual(["loom.access-record-required"]);
    expect(await codes(system({ rung: rule, aggregate: RECORD }))).toEqual([]);
  });

  it("asks nothing of a registry share that stays inside the floor", async () => {
    const share = "allow read on Org as o where o.name == currentUser.role";
    expect(await codes(system({ rung: share }))).toEqual([]);
  });

  it("accepts the rung with an access record", async () => {
    expect(await codes(system({ aggregate: RECORD }))).toEqual([]);
  });

  it("asks nothing of a system whose registry reads stay in the caller's tree", async () => {
    expect(await codes(system({ rung: false }))).toEqual([]);
  });

  it("refuses an access record that is not tenantOwned", async () => {
    expect(await codes(system({ aggregate: "aggregate Record with accessRecord { }" }))).toEqual([
      "loom.access-record-not-tenant-owned",
    ]);
  });

  it("the plan finds the aggregate and reads the rung", async () => {
    const sys = (await enriched(system({ aggregate: RECORD }))).systems[0]!;
    expect(accessRecord(sys)?.aggregate.name).toBe("Record");
    expect(switchLeavesHomeOrg(sys)).toBe(true);
    const bare = (await enriched(system({ rung: false }))).systems[0]!;
    expect(accessRecord(bare)).toBeUndefined();
    expect(switchLeavesHomeOrg(bare)).toBe(false);
  });

  it("contributes the five fields", async () => {
    const sys = (await enriched(system({ aggregate: RECORD }))).systems[0]!;
    const fields = accessRecord(sys)!.aggregate.fields.map((f) => f.name);
    expect(fields).toEqual(
      expect.arrayContaining(["actor", "reason", "firstSeen", "lastSeen", "count", "tenantId"]),
    );
  });
});

describe("an access record on a frozen target", () => {
  async function refusals(platform: string): Promise<LoomDiagnostic[]> {
    const loom = await enriched(
      system({ platform, aggregate: "aggregate Record with tenantOwned, accessRecord { }" }),
    );
    const out: LoomDiagnostic[] = [];
    for (const sys of loom.systems) validateFrozenTargets(sys, out);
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
