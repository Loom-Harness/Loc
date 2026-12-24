import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { entrySurface } from "../../src/ir/plan/entry-surface.js";
import { membershipRoleExemptRoutes } from "../../src/ir/plan/membership-role.js";
import { parseValid } from "../_helpers/index.js";
import { theSystem } from "../_helpers/system-view.js";

// The routes a caller with no membership in the operating tenant may still reach
// (role reads null there): the registry's create, the own-memberships feed and
// the session probe.  Every other route stays refused.  The booted behaviour
// (feed 200, `role: null`) is the `tenant-membership` corpus case.

const source = fs
  .readFileSync(path.resolve(__dirname, "../fixtures/corpus/tenant-membership.ddd"), "utf8")
  .replace("__PLATFORM__", "node");

describe("membershipRoleExemptRoutes", () => {
  it("names the registry create, the feed and the session probe, and nothing else", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(source)));
    const sys = theSystem(loom);
    const d = sys.deployables[0]!;
    const contexts = sys.subdomains.flatMap((s) => s.contexts);
    const surface = entrySurface({ deployable: d, contexts, sys });
    expect(membershipRoleExemptRoutes(surface, sys).sort()).toEqual([
      "GET /api/auth/me",
      "GET /api/me/memberships",
      "POST /api/orgs",
    ]);
  });
});
