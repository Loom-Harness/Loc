// `loom.anonymous-route-tenant-data` on folded projections: a fold is shared
// data only when every event it folds belongs to no tenant (`foldTenancyVerdict`
// answers `exempt`), on its own route and on a projection over its rows alike.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

/** Projection `Overview` folds `events`; `Glance` reads its rows. */
const model = (
  events: string,
  gates = { overview: "requires true", glance: "requires true" },
  extra = "",
) => `
system Folds {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    tenancy using Org
    context Sales has handlers {
      aggregate Org has crud { name: string }
      aggregate Plan { code: string  operation publish() { emit Published { plan: id } } }
      aggregate Bill is tenantOwned {
        plan: Plan id
        operation pay() { emit Paid { plan: plan } }
      }
      event Published { plan: Plan id }
      event Paid is tenantOwned { plan: Plan id }
      projection Overview keyed by plan ${gates.overview} {
        plan: Plan id
        n: int
        ${events}
      }
      projection Glance ${gates.glance} {
        plan: Plan id
        n: int
        from Overview as b
        select plan = b.plan, n = b.n
      }
      ${extra}
    }
  }
  api A has routes(of: S)${extra ? ` { route GET "/peek" send Sales.Peek }` : ""}
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d {
    platform: node contexts: [Sales] dataSources: [st] serves: A port: 4000
    auth: required tenant: user.tenantId
  }
}
language Domain {
  term Org { plural: Orgs } term Plan { plural: Plans } term Bill { plural: Bills }
  term Overview { plural: Overviews } term Glance { plural: Glances }
}`;

const SHARED = "on(e: Published) { n := n + 1 }";
const OWNED = "on(e: Paid) { n := n + 1 }";

/** The routes the check refuses. */
async function refused(src: string): Promise<string[]> {
  const { model: ast, errors } = await parseString(src, { validate: true });
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(ast)))
    .filter((d) => d.code === "loom.anonymous-route-tenant-data")
    .map((d) => d.message.split(" is answered")[0]!)
    .sort();
}

const OVERVIEW = ["GET /api/projections/overview", "GET /api/projections/overview/{key}"];
const GLANCE = "GET /api/projections/glance";

describe("anonymous routes over a fold's rows", () => {
  it("may both be anonymous when every folded event belongs to no tenant", async () => {
    expect(await refused(model(SHARED))).toEqual([]);
  });

  it("are both refused when the folded event belongs to a tenant", async () => {
    expect(await refused(model(OWNED))).toEqual([GLANCE, ...OVERVIEW]);
  });

  it("are both refused when only some folded events belong to no tenant", async () => {
    expect(await refused(model(`${SHARED}\n        ${OWNED}`))).toEqual([GLANCE, ...OVERVIEW]);
  });

  it("are judged each by its own gate", async () => {
    expect(await refused(model(OWNED, { overview: "", glance: "requires true" }))).toEqual([
      GLANCE,
    ]);
    expect(await refused(model(OWNED, { overview: "requires true", glance: "" }))).toEqual(
      OVERVIEW,
    );
  });

  const PEEK = "GET /api/peek";
  const signedIn = { overview: "", glance: "" };
  const peek = (read: string) =>
    `query Peek { }  queryHandler Peek(q: Peek): int requires true { let r = ${read}  return r.count }`;

  it.each([
    "Overview.all()",
    "Glance.all()",
  ])("a handler reading `%s` in its body is held to the same rule", async (read) => {
    expect(await refused(model(OWNED, signedIn, peek(read)))).toEqual([PEEK]);
    expect(await refused(model(SHARED, signedIn, peek(read)))).toEqual([]);
  });

  it("a handler reading a workflow's instances in its body is refused", async () => {
    const track = `workflow Track {
        plan: Plan id
        create(e: Paid) by e.plan { plan := e.plan }
      }`;
    expect(
      await refused(model(SHARED, signedIn, `${track}\n      ${peek("Track.instances()")}`)),
    ).toEqual([PEEK]);
  });
});
