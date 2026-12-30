// `tenancy using <Registry> { … }` in the registry's subdomain: one entry per
// tenancy-wide binding.  An entry applies its kind's macro to the aggregate it
// binds, with the entry's arguments, so `membership using Member(…)` is the
// same model as the capability written out on Member, and writing it by hand is
// refused (`loom.tenant-membership-not-bound`).
//
//   loom.tenancy-block-duplicate           — two blocks in one subdomain;
//   loom.tenancy-registry-duplicate        — two tenancies whose registries share a name;
//   loom.tenancy-block-registry-elsewhere  — the registry lives in another subdomain;
//   loom.tenancy-entry-kind                — an entry kind that is no binding;
//   loom.tenancy-entry-duplicate           — one kind twice;
//   loom.tenancy-entry-unknown-aggregate   — the entry binds no declared aggregate.

import { describe, expect, it } from "vitest";
import { membershipRole } from "../../../src/ir/plan/membership-role.js";
import type { System } from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/print-structural.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { parseString } from "../../_helpers/parse.js";
import { theSystem } from "../../_helpers/system-view.js";

const model = (block: string, opts: { memberWith?: string; extra?: string } = {}) => `
  system S {
    roles { admin grants [membersManage] }
    user { id: string  tenantId: Org id  email: string?  emailVerified: bool?  permissions: string[] }
    subdomain Core {
      permissions { membersManage }
      ${block}
      context People {
        aggregate Org { name: string }
        policy Readers(): bool = currentUser.email != null
        aggregate Member is tenantOwned${opts.memberWith ?? ""} { }
      }
    }
    ${opts.extra ?? ""}
  }`;

const MEMBERSHIP =
  "tenancy using Org { membership using Member(manage: membersManage, profileReaders: Readers) }";

async function codes(src: string): Promise<string[]> {
  const { diagnostics } = await parseString(src, { validate: true });
  return diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => String(d.code ?? ""))
    .filter((c) => c.startsWith("loom.tenancy-"));
}

describe("tenancy using — accepted", () => {
  it("parses in the registry's subdomain and validates clean", async () => {
    const { diagnostics } = await parseString(model(MEMBERSHIP), { validate: true });
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.message)).toEqual([]);
  });

  it("a membership entry applies tenantMembership to the aggregate it binds", async () => {
    const viaEntry = await buildLoomModel(model(MEMBERSHIP));
    const member = viaEntry.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find(
      (a) => a.name === "Member",
    )!;
    expect(member.capabilities).toContain("tenantMembership");
    expect(member.fields.map((f) => f.name)).toEqual(
      expect.arrayContaining(["user", "role", "name", "email", "invitedAt", "status"]),
    );
    expect(theSystem(viaEntry).tenancy?.bindings).toEqual({
      membership: { context: "People", name: "Member" },
    });
  });

  it("the role lookup reads the entry: its aggregate and its invite lifetime", async () => {
    const plan = (src: string) => buildLoomModel(src).then((m) => membershipRole(theSystem(m)));
    expect((await plan(model(MEMBERSHIP)))?.aggregate.name).toBe("Member");
    expect((await plan(model(MEMBERSHIP)))?.bind.ttlDays).toBe(14);
    const ttl = MEMBERSHIP.replace(
      "profileReaders: Readers",
      "profileReaders: Readers, inviteTtl: 3",
    );
    expect((await plan(model(ttl)))?.bind.ttlDays).toBe(3);
  });

  it("applying tenantMembership by hand is refused", async () => {
    const { diagnostics } = await parseString(
      model("tenancy using Org", {
        memberWith: " has tenantMembership(manage: membersManage, profileReaders: Readers)",
      }),
      { validate: true },
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-not-bound");
  });

  it("prints back as written", async () => {
    const { model: ast } = await parseString(model(MEMBERSHIP));
    const sys = ast.members[0] as System;
    const sub = sys.members.find((m) => m.$type === "Subdomain")!;
    expect(printStructural(sub)).toContain(
      "tenancy using Org {\n    membership using Member(manage: membersManage, profileReaders: Readers)\n  }",
    );
  });
});

describe("tenancy using — refused", () => {
  it("two blocks in one subdomain", async () => {
    expect(await codes(model(`${MEMBERSHIP}\n tenancy using Org`))).toContain(
      "loom.tenancy-block-duplicate",
    );
  });

  it("two tenancies whose registries share a name", async () => {
    const src = model(MEMBERSHIP, {
      extra: "subdomain Labs { tenancy using Org context LabDir { aggregate Org { n: string } } }",
    });
    expect(await codes(src)).toContain("loom.tenancy-registry-duplicate");
  });

  it("but a second tenancy of another registry is one more tenancy", async () => {
    const src = model(MEMBERSHIP, {
      extra: "subdomain Labs { tenancy using Lab context LabDir { aggregate Lab { n: string } } }",
    });
    expect(await codes(src)).not.toContain("loom.tenancy-registry-duplicate");
  });

  it("a registry declared in another subdomain", async () => {
    const src = model("", {
      extra: `subdomain Other { ${MEMBERSHIP} context X { aggregate Y { n: string } } }`,
    });
    expect(await codes(src)).toContain("loom.tenancy-block-registry-elsewhere");
  });

  it("an entry kind that is no binding", async () => {
    expect(await codes(model("tenancy using Org { friendship using Member() }"))).toContain(
      "loom.tenancy-entry-kind",
    );
  });

  it("one kind twice", async () => {
    const src = model(
      "tenancy using Org { membership using Member(manage: membersManage, profileReaders: Readers)  membership using Member(manage: membersManage, profileReaders: Readers) }",
    );
    expect(await codes(src)).toContain("loom.tenancy-entry-duplicate");
  });

  it("an entry binding no declared aggregate", async () => {
    expect(await codes(model("tenancy using Org { membership using Nobody() }"))).toContain(
      "loom.tenancy-entry-unknown-aggregate",
    );
  });
});
