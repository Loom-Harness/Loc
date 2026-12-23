// Who refuses an anonymous route over a stored read model under a tenancy.
// `loom.anonymous-route-tenant-data` judges the read model's own routes; a
// second projection over it is judged by `loom.tenancy-projection-over-scoped-*`.
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const CODE = "loom.anonymous-route-tenant-data";

/** One fact, `Published`, that has an org or none, and the two read models of it,
 *  each read again by a query-time projection.  Every route is anonymous. */
const model = (event: string): string => `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Plan has crud { code: string  operation publish() { emit Published { plan: id } } }
      ${event} { plan: Plan id }
      projection Board keyed by plan requires true {
        plan: Plan id
        n: int
        on(e: Published) { n := n + 1 }
      }
      projection BoardEcho requires true {
        n: int
        from Board as b
        select n = b.n
      }
      workflow Listing requires true {
        planId: Plan id
        n: int
        create(e: Published) by e.plan { n := 1 }
      }
      projection ListingEcho requires true {
        n: int
        from Listing as l
        select n = l.n
      }
      policy { read Plan requires currentUser.role == admin  write Plan requires currentUser.role == admin
               read Org requires currentUser.role == admin  write Org requires currentUser.role == admin }
    }
  }
  api A has routes(of: M)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d {
    platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 4000
    auth: required  tenant: user.tenantId
  }
}
language D {
  term Org { plural: Orgs }  term Plan { plural: Plans }  term Board { plural: Boards }
  term BoardEcho { plural: BoardEchos }  term Listing { plural: Listings }  term ListingEcho { plural: ListingEchos }
}`;

/** The refused routes with the rows each names, then the refused projections. */
async function refused(event: string): Promise<string[]> {
  return validateLoomModel(await buildLoomModel(model(event)))
    .flatMap((d) => {
      if (d.code === CODE)
        return [/GET (\S+) .*rows of (.*?)\./.exec(d.message)!.slice(1).join(" ")];
      return d.code?.startsWith("loom.tenancy-projection-over-") ? [`${d.code} ${d.source}`] : [];
    })
    .sort();
}

const WORKFLOW = [
  "/api/workflows/listing/instances 'Listing'",
  "/api/workflows/listing/instances/{id} 'Listing'",
  "loom.tenancy-projection-over-scoped-workflow C/ListingEcho",
];

describe("an anonymous route over a stored read model", () => {
  it("is refused where the rows belong to an org, each route by one rule", async () => {
    expect(await refused("event Published is tenantOwned")).toEqual(
      [
        "/api/projections/board 'Board'",
        "/api/projections/board/{key} 'Board'",
        "loom.tenancy-projection-over-scoped-fold C/BoardEcho",
        ...WORKFLOW,
      ].sort(),
    );
  });

  it("is not refused for a projection over a fold of events that have no org", async () => {
    const routes = await refused("event Published");
    expect(routes.filter((r) => /board_echo|BoardEcho/.test(r))).toEqual([]);
    expect(routes).toEqual(expect.arrayContaining(WORKFLOW));
  });
});
