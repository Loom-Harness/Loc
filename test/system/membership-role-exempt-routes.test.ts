import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { entrySurface } from "../../src/ir/plan/entry-surface.js";
import { membershipRoleExemptRoutes } from "../../src/ir/plan/membership-role.js";
import { parseValid } from "../_helpers/index.js";

// The routes a caller with no membership in the operating org may still reach
// (role reads null there): the registry's create, the own-memberships feed and
// the session probe.  Every other route stays refused.  The booted behaviour
// (feed 200, `role: null`) is the `tenant-membership` corpus case.

const source = `
system Mem {
  user { id: string  tenantId: string  email: string? }
  tenancy by user.tenantId of Org
  subdomain Core {
    sensitivity { pii }
    context People {
      aggregate Org with crudish { name: string }
      policy Readers(): bool = currentUser.email != null
      aggregate Member with tenantOwned, tenantMembership(profileReaders: Readers) { }
    }
  }
  api MemApi from Core {
    route GET "/my_members" -> People.ListMyMembers
  }
  storage primary { type: postgres }
  resource state { for: People, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [People]
    dataSources: [state]
    serves: MemApi
    port: 4000
    auth: required
  }
}`;

describe("membershipRoleExemptRoutes", () => {
  it("names the registry create, the feed and the session probe, and nothing else", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(source)));
    const sys = loom.systems[0]!;
    const d = sys.deployables[0]!;
    const contexts = sys.subdomains.flatMap((s) => s.contexts);
    const surface = entrySurface({ deployable: d, contexts, sys });
    expect(membershipRoleExemptRoutes(surface, sys).sort()).toEqual([
      "GET /api/auth/me",
      "GET /api/my_members",
      "POST /api/orgs",
    ]);
  });
});
