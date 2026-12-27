// `OrgSwitch {}` — how its route operands lower, what the validator refuses,
// and that the frontends without it refuse the model (absence and diagnostics:
// claims no booted tier can observe).  The rendered behaviour is
// `test/behavioral/tenant-switch-ui.ddd`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const model = (opts: {
  switcher: string;
  frontend?: string;
  tenant?: string;
  tenancy?: string;
  second?: string;
  extraApi?: string;
  /** The apis the backend serves; `PeopleApi` unless a case adds one. */
  serves?: string;
}) =>
  bindUiApis(`system S {
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  roles { admin grants [membersManage] }
  subdomain Core {
    ${opts.tenancy ?? "tenancy using Org { membership using Member(manage: membersManage, founderRole: admin) }"}
    permissions { membersManage, found }
    sensitivity { pii }
    context People has handlers {
      aggregate Org has crud { name: string }
      aggregate Member ${opts.tenancy === undefined ? "is tenantOwned" : ""} { }
      policy { write Org requires currentUser.permissions.contains(permissions.found) }
    }
  }
  api PeopleApi has routes(of: Core) { route GET "/orgs/search" send People.SearchOrgs }
  ${opts.extraApi ?? ""}
  storage primary { type: postgres }
  resource state { for: People, kind: state, use: primary }
  ui Web {
    framework: ${opts.frontend ?? "react"}
    page Home { route: "/" body: Stack { ${opts.switcher}${opts.second ? `, ${opts.second}` : ""} } }
  }
  deployable d {
    platform: node, contexts: [People], dataSources: [state], serves: ${opts.serves ?? "PeopleApi"}, port: 4000
    auth: required
    tenant: ${opts.tenant ?? "user.tenantId"}
  }
  deployable w {
    platform: web${opts.frontend && opts.frontend !== "react" ? designClauseFor(opts.frontend) : ", design: shadcn"}
    targets: d, ui: Web, port: 3001, auth: ui
  }
}
language Domain {
  term Org { plural: Orgs }
  term Member { plural: Members }
  term MemberErasure { plural: MemberErasures }
  term MemberEraseEverywhere { plural: MemberEraseEverywheres }
  term MemberFounding { plural: MemberFoundings }
}
`);

const good = "OrgSwitch { mine: PeopleApi.myMemberships, others: PeopleApi.searchOrgs }";

async function errors(src: string) {
  const { model: parsed, errors: parseErrors } = await parseString(src, { validate: true });
  expect(parseErrors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(parsed))).filter(
    (d) => d.severity === "error",
  );
}
const codes = async (src: string) => (await errors(src)).map((d) => d.code);

describe("OrgSwitch", () => {
  it("accepts its two routes, named without parentheses", async () => {
    expect(await errors(model({ switcher: good }))).toEqual([]);
  });

  it.each([
    ["a missing operand", "OrgSwitch { mine: PeopleApi.myMemberships }", "others:"],
    [
      "a `mine:` whose rows carry no tenant name",
      "OrgSwitch { mine: PeopleApi.listMembers, others: PeopleApi.searchOrgs }",
      "mine:",
    ],
    [
      "a `mine:` that does not answer a list",
      "OrgSwitch { mine: PeopleApi.searchOrgs, others: PeopleApi.searchOrgs }",
      "mine:",
    ],
    [
      "an `others:` with no search parameter",
      "OrgSwitch { mine: PeopleApi.myMemberships, others: PeopleApi.listOrgs }",
      "others:",
    ],
  ])("refuses %s", async (_label, switcher, operand) => {
    const found = (await errors(model({ switcher }))).filter(
      (d) => d.code === "loom.ui-tenant-switch-source",
    );
    expect(found.map((d) => d.message).join("\n")).toContain(`\`${operand}\``);
  });

  it("refuses two switchers that read different routes, and admits two that agree", async () => {
    expect(await codes(model({ switcher: good, second: good }))).toEqual([]);
    const extraApi = 'api OtherApi { route GET "/orgs/find" send People.SearchOrgs }';
    const differing = good.replace("PeopleApi.searchOrgs", "OtherApi.searchOrgs");
    expect(
      await codes(
        model({ switcher: good, second: differing, extraApi, serves: "[PeopleApi, OtherApi]" }),
      ),
    ).toContain("loom.ui-tenant-switch-conflict");
  });

  it("refuses a system with no membership", async () => {
    expect(await codes(model({ switcher: good, tenancy: "tenancy using Org" }))).toContain(
      "loom.ui-tenant-switch-source",
    );
  });

  it("refuses a path tenant source, which the switcher does not drive", async () => {
    expect(await codes(model({ switcher: good, tenant: 'path "tenant"' }))).toContain(
      "loom.ui-tenant-switch-path-tenant",
    );
  });

  it("is refused on a frozen frontend", async () => {
    expect(await codes(model({ switcher: good, frontend: "vue" }))).toContain(
      "loom.target-frozen-unsupported",
    );
  });

  // A link-only route (a redirect) reads the tab's tenant from the query.
  const redirect = (wire: string, platform = "node") =>
    model({
      switcher: `${good}, Anchor { "Where", href: PeopleApi.whereOrg() }`,
      extraApi: "",
    })
      .replace(
        "context People has handlers {",
        `context People has handlers {
      response Seen { url: string }
      query WhereOrg { q: string? }
      queryHandler WhereOrg(q: WhereOrg): Seen { return Seen { url: "/x" } }`,
      )
      .replace(
        'route GET "/orgs/search" send People.SearchOrgs',
        `route GET "/orgs/search" send People.SearchOrgs
    httpStatus WhereOrg -> 302
    route GET "/orgs/where" send People.WhereOrg { q: query "${wire}" } reply { url: header "Location" }`,
      )
      .replace("platform: node,", `platform: ${platform},`);

  it("accepts a link to a link-only route", async () => {
    expect(await errors(redirect("q"))).toEqual([]);
  });

  it("refuses a link-only route that binds its own `tenant` query parameter", async () => {
    expect(await codes(redirect("tenant"))).toContain("loom.route-tenant-param-reserved");
  });

  it("refuses the link where the backend does not read the parameter", async () => {
    const found = await errors(redirect("q", "dotnet"));
    expect(found.map((d) => d.message).join("\n")).toContain("names its tenant in the query");
  });
});
