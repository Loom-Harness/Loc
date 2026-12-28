// The erasure request a `membership using` entry writes is shared data, one
// row per person who asked to be erased, across every tenant.  Its reads are
// closed until the author writes a `read` line, under `enforcement: opt` too;
// the booted refusal is the corpus case `tenant-membership`.

import { describe, expect, it } from "vitest";
import { loweredFind } from "../../src/ir/types/lowered.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/ir.js";

const system = (policy: string): string => `
system Mem {
  roles { admin grants [membersManage] }
  user { id: string  tenantId: Org id  email: string?  emailVerified: bool?  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org { membership using Member(manage: membersManage) }
    sensitivity { pii }
    permissions { membersManage }
    context People has handlers {
      aggregate Org has crud { name: string }
      aggregate Member is tenantOwned { }
      policy { write Org requires currentUser.tenantId == "00000000-0000-4000-8000-0000000000a1"  ${policy} }
    }
  }
  api MemApi has routes(of: Core)
  storage primary { type: postgres }
  resource state { for: People, kind: state, use: primary }
  deployable d { platform: node  contexts: [People]  dataSources: [state]  serves: MemApi  port: 4000  auth: required  tenant: user.tenantId }
}
language Domain { term Org { plural: Orgs }  term Member { plural: Members }  term MemberErasure { plural: MemberErasures } }`;

async function listGate(policy: string) {
  const ctx = enrichedContexts(await buildLoomModel(system(policy)))[0]!;
  const repo = ctx.repositories.find((r) => r.aggregateName === "MemberErasure")!;
  const all = repo.finds.find((f) => f.name === "all")!;
  return { closed: all.defaultDenied === true, gated: loweredFind(all).requires !== undefined };
}

describe("the membership erasure request's reads", () => {
  it("are closed with no `read` line", async () => {
    expect(await listGate("")).toEqual({ closed: true, gated: true });
  });

  it("are the author's to open", async () => {
    expect(
      await listGate(
        'read MemberErasure requires currentUser.tenantId == "00000000-0000-4000-8000-0000000000a1"',
      ),
    ).toEqual({
      closed: false,
      gated: true,
    });
  });
});
