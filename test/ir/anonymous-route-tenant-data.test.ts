// `loom.anonymous-route-tenant-data` over stored read models: a folded
// projection's rows, a workflow's instances, and a query-time projection that
// reads either.  An anonymous route is refused where the rows belong to an org,
// and served where they belong to none.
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

/** The refused routes, each with the rows it names. */
async function refused(event: string): Promise<string[]> {
  return validateLoomModel(await buildLoomModel(model(event)))
    .filter((d) => d.code === CODE)
    .map((d) => /GET (\S+) .*rows of (.*?)\./.exec(d.message)!.slice(1).join(" "))
    .sort();
}

const WORKFLOW = [
  "/api/projections/listing_echo 'Listing'",
  "/api/workflows/listing/instances 'Listing'",
  "/api/workflows/listing/instances/{id} 'Listing'",
];

describe("an anonymous route over a stored read model", () => {
  it("is refused where the rows belong to an org", async () => {
    expect(await refused("event Published is tenantOwned")).toEqual(
      [
        "/api/projections/board 'Board'",
        "/api/projections/board/{key} 'Board'",
        "/api/projections/board_echo 'Board'",
        ...WORKFLOW,
      ].sort(),
    );
  });

  it("is served over a fold of events that have no org; an instance always has one", async () => {
    expect(await refused("event Published")).toEqual(WORKFLOW);
  });
});
