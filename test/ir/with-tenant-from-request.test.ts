// The warning of a `with currentTenant` block whose tenant the caller names
// (docs/tenancy.md → "The `with` statement"): it says that any open tenant can be
// named, and which gate holds the caller there.

import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

const model = (body: string, membership = true) => `
system S {
  roles { editor }
  user { id: string  tenantId: Org id  ${membership ? "email: string?  emailVerified: bool?  permissions: string[]" : "role: string"} }
  subdomain Ops {
    ${
      membership
        ? "permissions { manage }  sensitivity { pii }  tenancy using Org { membership using Member(manage: manage, profileReaders: Reads) }"
        : "tenancy using Org"
    }
    context Board has handlers {
      ${membership ? "policy Reads(): bool = currentUser.email != null  aggregate Member is tenantOwned { }" : ""}
      aggregate Org { name: string }
      aggregate Note is tenantOwned { text: string }
      event Posted is tenantOwned { org: Org id }
      ${body}
    }
  }
}`;

const POST = "command PostIn { org: Org id, text: string }";
const handler = (stmts: string) => `${POST}
      commandHandler PostInHandler(cmd: PostIn): int { ${stmts} return 1 }`;
const block = (value: string) =>
  `with currentTenant = ${value} { let n = Note.create(text: cmd.text) }`;

async function warnings(src: string): Promise<string[]> {
  const { diagnostics } = await validate(src);
  return diagnostics
    .filter((d) => d.code === "loom.with-tenant-override" && /PostIn|Follow/.test(d.message))
    .map((d) => d.message);
}

describe("a with block whose tenant comes from the request", () => {
  it.each([
    ["a command field", handler(block("cmd.org"))],
    ["a local over one", handler(`let to = cmd.org ${block("to")}`)],
    [
      "a workflow parameter",
      `workflow PostIn { create(org: Org id, text: string) {
        with currentTenant = org { let n = Note.create(text: text) } } }`,
    ],
  ])("%s: the caller can name any tenant, and the gate goes inside", async (_what, body) => {
    const found = await warnings(model(body));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("can name any open tenant");
    expect(found[0]).toContain("inside the block");
  });

  it("without a membership a gate inside the block is not offered", async () => {
    const [found] = await warnings(model(handler(block("cmd.org")), false));
    expect(found).toContain("can name any open tenant");
    expect(found).toContain("check the value against the tenants the caller may name");
  });

  it("a tenant read from a stored row keeps the general warning", async () => {
    const found = await warnings(model(handler(`let o = Org.get(cmd.org) ${block("o.id")}`)));
    expect(found).toHaveLength(1);
    expect(found[0]).not.toContain("from the request");
  });

  it("an event's field is not what a caller sent", async () => {
    const found = await warnings(
      model(
        `workflow Follow { on(e: Posted) { with currentTenant = e.org { let n = Note.create(text: "x") } } }`,
      ),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).not.toContain("from the request");
  });
});
