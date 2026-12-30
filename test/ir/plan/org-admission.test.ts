// Who may enter a tenant a request names (`src/ir/plan/org-admission.ts`).  The
// corpus cases `tenant-source`, `tenant-named-gate`, `tenant-membership`,
// `registry-rung` and `support-cause` run the gate; this pins which admissions a
// deployable has.

import { describe, expect, it } from "vitest";
import { admitsNobody, orgAdmission } from "../../../src/ir/plan/org-admission.js";
import { tenantSourceOf } from "../../../src/ir/plan/tenant-source.js";
import { deployableView } from "../../../src/ir/util/tenancy-view.js";
import { buildLoomModel } from "../../_helpers/ir.js";

interface Shape {
  tenant: string;
  member: boolean;
  hosts?: string;
  /** A rule reads every tenant's registry row. */
  rung?: boolean;
}
const model = (o: Shape): string => `
system S {
  roles { admin grants [manage] }
  user { id: string  tenantId: Org id  email: string?  emailVerified: bool?  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    permissions { manage }
    sensitivity { pii }
    tenancy using Org${o.member ? " { membership using Member(manage: manage, profileReaders: Readers) }" : ""}
    context People has handlers {
      aggregate Org { name: string }
      aggregate Note is tenantOwned has crud { text: string }
      ${o.rung ? 'policy { allow on Org when currentUser.tenantId == "00000000-0000-4000-8000-0000000000a1" }' : ""}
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

async function admission(o: Shape) {
  const loom = await buildLoomModel(model(o));
  const dep = loom.systems[0]!.deployables[0]!;
  const sys = deployableView(loom.systems[0]!, dep);
  return orgAdmission(sys, dep.contextNames, tenantSourceOf(sys, dep));
}

describe("tenant admission", () => {
  it("reads the registry whole when the caller has a home tenant", async () => {
    const plan = await admission({ tenant: "user.tenantId", member: true });
    expect(plan?.by).toEqual(["registryRow", "activeMembership"]);
  });

  it("admits a member to a tenant the request names by header or path", async () => {
    for (const named of ['header "x-tenant"', 'path "org"']) {
      const plan = await admission({ tenant: named, member: true });
      expect(plan?.by, named).toEqual(["registryRow", "activeMembership"]);
      expect(plan?.membership?.aggregate.name, named).toBe("Member");
      const open = await admission({ tenant: named, member: false });
      expect(open?.by, named).toEqual(["registryRow"]);
      expect(open?.membership, named).toBeUndefined();
    }
  });

  it("admits the home tenant only where the registry is not hosted", async () => {
    expect(
      await admission({ tenant: "user.tenantId", member: false, hosts: "Other" }),
    ).toBeUndefined();
  });

  it("nobody enters a named tenant with neither a membership nor a rule over the registry", async () => {
    const nobody = async (o: Shape): Promise<boolean> => {
      const declared = (await buildLoomModel(model(o))).systems[0]!;
      const dep = declared.deployables[0]!;
      const sys = deployableView(declared, dep);
      return admitsNobody(sys, dep.contextNames, tenantSourceOf(sys, dep));
    };
    for (const tenant of ['header "x-tenant"', 'path "org"']) {
      expect(await nobody({ tenant, member: false }), tenant).toBe(true);
      expect(await nobody({ tenant, member: true }), tenant).toBe(false);
      expect(await nobody({ tenant, member: false, rung: true }), tenant).toBe(false);
    }
    expect(await nobody({ tenant: "user.tenantId", member: false })).toBe(false);
  });
});
