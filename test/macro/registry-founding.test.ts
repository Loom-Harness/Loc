// Where the tenancy binds a membership, the `tenancy using <Registry>` block
// writes the founding: `published event <Registry>Founded { tenant, owner }`
// beside the registry, and the input-only `owner` on the registry's create,
// which raises the event (#7190).  What the event carries at runtime is the
// `registry-founded` corpus fixture; these pin what `unfold` shows and that an
// authored declaration is kept: spelling no booted tier observes.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isAggregate, isBoundedContext, isEventDecl } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { parseString } from "../_helpers/parse.js";

const MEMBERSHIP = "aggregate Member is tenantOwned { }";
const BINDING = " { membership using Member(manage: membersManage, profileReaders: Readers) }";

const model = (opts: { membership?: boolean; pii?: boolean; extra?: string; org?: string }) => `
system S {
  roles { admin grants [membersManage] }
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  subdomain Core {
    tenancy using Org${opts.membership === false ? "" : BINDING}
    ${opts.pii === false ? "" : "sensitivity { pii }"}
    permissions { membersManage }
    context People {
      aggregate Org ${opts.org ?? "has crud { name: string }"}
      policy Readers(): bool = currentUser.email != null
      ${opts.membership === false ? "" : MEMBERSHIP}
      ${opts.extra ?? ""}
      policy { write Org requires currentUser.tenantId == "root" }
    }
  }
}
language Domain { term Org { plural: Orgs } }
`;

async function printed(source: string): Promise<{ org: string; events: string[] }> {
  const { model: ast, errors } = await parseString(source);
  expect(errors).toEqual([]);
  const nodes = [...AstUtils.streamAllContents(ast)];
  const org = nodes.find((n) => isAggregate(n) && n.name === "Org")!;
  const events = nodes
    .filter((n) => isEventDecl(n) && n.name === "OrgFounded")
    .map((n) => printStructural(n));
  return { org: printStructural(org), events };
}

describe("the tenancy block writes the founding", () => {
  it("declares the published event and adds `owner` to the registry's create", async () => {
    const { org, events } = await printed(model({}));
    expect(events).toEqual([
      "published event OrgFounded {\n  tenant: Org id,\n  owner: string? sensitive(pii) of this\n}",
    ]);
    expect(org).toContain("create(name: string, owner: string?) {");
    expect(org).toContain("emit OrgFounded { tenant: id, owner: owner }");
  });

  it("tags `owner` only when the subdomain's catalogue declares `pii`", async () => {
    const { events } = await printed(model({ pii: false }));
    expect(events).toEqual([
      "published event OrgFounded {\n  tenant: Org id,\n  owner: string?\n}",
    ]);
  });

  it("writes nothing without a membership", async () => {
    const { org, events } = await printed(model({ membership: false }));
    expect(events).toEqual([]);
    expect(org).not.toContain("owner");
  });

  it("keeps an authored event and a create that already takes `owner`", async () => {
    const { org, events } = await printed(
      model({
        org: `{
        name: string
        create(name: string, owner: string?) { emit OrgFounded { tenant: id, owner: owner } }
      }`,
        extra: "published event OrgFounded { tenant: Org id  owner: string? }",
      }),
    );
    expect(events).toEqual([
      "published event OrgFounded {\n  tenant: Org id,\n  owner: string?\n}",
    ]);
    expect(org.match(/owner: string\?/g)).toHaveLength(1);
    expect(org.match(/emit OrgFounded/g)).toHaveLength(1);
  });
});

/** The printed members of `People` the search writes, in member order. */
async function search(source: string): Promise<string[]> {
  const { model: ast, errors } = await parseString(source);
  expect(errors).toEqual([]);
  return [...AstUtils.streamAllContents(ast)]
    .filter(
      (n) =>
        isBoundedContext(n.$container) &&
        ["SearchOrgs", "SearchOrgsMatch"].includes((n as { name?: string }).name ?? ""),
    )
    .map((n) => printStructural(n));
}

describe("the tenancy block writes the registry's search", () => {
  it("writes the query record, the match over every string field, and the paged handler", async () => {
    const got = await search(
      model({ org: "has crud { name: string  slug: string  note: string? }" }),
    );
    expect(got).toEqual([
      "query SearchOrgs {\n  q: string?\n}",
      "criterion SearchOrgsMatch(q: string) of Org = this.name.toLower().contains(q.toLower()) or this.slug.toLower().contains(q.toLower())",
      'queryHandler SearchOrgs(query: SearchOrgs): Org paged requires not currentUser.isSystem {\n  let result = Org.all(SearchOrgsMatch(query.q ?? ""))\n  return result\n}',
    ]);
  });

  it("writes nothing without a membership, or on a registry with no string field", async () => {
    expect(await search(model({ membership: false }))).toEqual([]);
    expect(await search(model({ org: "has crud { size: int }" }))).toEqual([]);
  });

  it("keeps the text `unfold` ejects", async () => {
    const authored = `query SearchOrgs { q: string? }
      criterion SearchOrgsMatch(q: string) of Org = this.name.contains(q)
      queryHandler SearchOrgs(query: SearchOrgs): Org paged {
        let result = Org.all(SearchOrgsMatch(query.q ?? ""))
        return result
      }`;
    const got = await search(model({ extra: authored }));
    expect(got).toHaveLength(3);
    expect(got[1]).toBe("criterion SearchOrgsMatch(q: string) of Org = this.name.contains(q)");
  });
});
