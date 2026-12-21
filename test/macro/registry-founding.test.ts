// Where the tenancy binds a membership, the `tenancy using <Registry>` block
// writes the founding: `published event <Registry>Founded { org, owner }`
// beside the registry, and the input-only `owner` on the registry's create,
// which raises the event (#7190).  What the event carries at runtime is the
// `registry-founded` corpus fixture; these pin what `unfold` shows and that an
// authored declaration is kept: spelling no booted tier observes.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isAggregate, isEventDecl } from "../../src/language/generated/ast.js";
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
}`;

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
      "published event OrgFounded {\n  org: Org id,\n  owner: string? sensitive(pii)\n}",
    ]);
    expect(org).toContain("create(name: string, owner: string?) {");
    expect(org).toContain("emit OrgFounded { org: id, owner: owner }");
  });

  it("tags `owner` only when the subdomain's catalogue declares `pii`", async () => {
    const { events } = await printed(model({ pii: false }));
    expect(events).toEqual(["published event OrgFounded {\n  org: Org id,\n  owner: string?\n}"]);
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
        create(name: string, owner: string?) { emit OrgFounded { org: id, owner: owner } }
      }`,
        extra: "published event OrgFounded { org: Org id  owner: string? }",
      }),
    );
    expect(events).toEqual(["published event OrgFounded {\n  org: Org id,\n  owner: string?\n}"]);
    expect(org.match(/owner: string\?/g)).toHaveLength(1);
    expect(org.match(/emit OrgFounded/g)).toHaveLength(1);
  });
});
