// Who may enter an org a request names (`src/ir/plan/org-admission.ts`).  The
// corpus cases `tenant-named-gate`, `tenant-membership`, `registry-rung` and
// `support-cause` run the gate; this pins the one decision that opens every org
// when it is wrong: where the registry's tenancy filter may be dropped.

import { describe, expect, it } from "vitest";
import { orgAdmission } from "../../../src/ir/plan/org-admission.js";
import { tenantSourceOf } from "../../../src/ir/plan/tenant-source.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const model = (o: { tenant: string; member: boolean; hosts?: string }): string => `
system S {
  roles { admin grants [manage] }
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  subdomain Core {
    permissions { manage }
    sensitivity { pii }
    tenancy using Org${o.member ? " { membership using Member(manage: manage, profileReaders: Readers) }" : ""}
    context People has handlers {
      aggregate Org { name: string }
      aggregate Note is tenantOwned has crud { text: string }
      ${o.member ? "policy Readers(): bool = currentUser.email != null\n      aggregate Member is tenantOwned { }" : ""}
    }
    context Other has handlers { aggregate Task is tenantOwned has crud { text: string } }
  }
  api A has routes(of: Core)
  storage pg { type: postgres }
  resource a { for: People, kind: state, use: pg }
  resource b { for: Other, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [${o.hosts ?? "People"}]
    dataSources: [${o.hosts === "Other" ? "b" : "a"}]
    serves: A
    port: 4000
    auth: required
    tenant: ${o.tenant}
  }
}
language D {
  term Org { plural: Orgs } term Note { plural: Notes } term Member { plural: Members }
  term Task { plural: Tasks } term MemberErasure { plural: MemberErasures }
  term MemberEraseEverywhere { plural: MemberEraseEverywheres }
}`;

async function admission(o: Parameters<typeof model>[0]) {
  const loom = await buildLoomModel(model(o));
  const sys = loom.systems[0]!;
  const dep = sys.deployables[0]!;
  return orgAdmission(sys, dep.contextNames, tenantSourceOf(sys, dep));
}

describe("org admission", () => {
  it("reads the registry whole when the caller has a home org", async () => {
    const plan = await admission({ tenant: "user.tenantId", member: true });
    expect(plan?.by).toEqual(["registryRow", "activeMembership"]);
    expect(plan?.ignoresTenancyFilter).toBe(false);
  });

  it("drops the registry's tenancy filter for a named org only behind a membership check", async () => {
    const named = 'header "x-tenant"';
    expect((await admission({ tenant: named, member: true }))?.ignoresTenancyFilter).toBe(true);
    const open = await admission({ tenant: named, member: false });
    expect(open?.ignoresTenancyFilter).toBe(false);
    expect(open?.by).toEqual(["registryRow"]);
  });

  it("admits the home org only where the registry is not hosted", async () => {
    expect(
      await admission({ tenant: "user.tenantId", member: false, hosts: "Other" }),
    ).toBeUndefined();
  });
});
