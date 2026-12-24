// `tenantMembership` is the aggregate-targeted marker macro the tenancy block's
// `membership using H(…)` entry applies: it fills H with the member fields and
// operations and emits the erasure surface as siblings.  These pin that the
// expansion is the same declarations an author would write by hand (printed
// source, member by member), that the host keeps the `tenantMembership` tag, and
// that each form the macro cannot expand — applying it by hand among them — is
// refused with its own code.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { type Aggregate, isAggregate, isBoundedContext } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { CAPABILITIES_TAG } from "../../src/util/capability-tag.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

/** A system whose context holds `body`; with `entry`, the tenancy block binds
 *  `membership using Member(<entry>)`. */
const system = (body: string, entry?: string): string => `
system Mem {
  roles { admin grants [membersManage] }
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  subdomain Core {
    tenancy using Org${entry === undefined ? "" : ` { membership using Member(${entry}) }`}
    sensitivity { pii }
    permissions { membersManage }
    context People {
      aggregate Org has crud { name: string }
      ${body}
      policy { write Org requires currentUser.tenantId == "root" }
    }
  }
}`;

const READER = "policy MemberProfileReader(): bool = currentUser.email != null";

// The expansion, written out: what `membership using Member(manage: …, profileReaders: …)` stands for.
const HAND = `
      ${READER}
      enum MemberStatus { invited active left revoked erased }
      published event MemberInvited is tenantOwned { member: Member id  email: string sensitive(pii)  role: string }
      aggregate Member is tenantOwned {
        user: string?
        role: string
        name: string sensitive(pii) = "" mask unless MemberProfileReader()
        email: string? sensitive(pii) mask unless MemberProfileReader()
        invitedAt: datetime? managed = now()
        derived tenant: string = tenantId
        status: MemberStatus managed = MemberStatus.invited
        create(email: string?, role: string) requires currentUser.isSystem || currentUser.permissions.contains(membersManage) {
          precondition email != null
          email := email
          role := role
          emit MemberInvited { member: id, email: email ?? "", role: role }
        }
        operation changeRole(role: string) requires currentUser.isSystem || currentUser.permissions.contains(membersManage) {
          precondition status == MemberStatus.active || status == MemberStatus.invited
          role := role
        }
        operation revoke() requires currentUser.isSystem || currentUser.permissions.contains(membersManage) {
          precondition status == MemberStatus.active || status == MemberStatus.invited
          status := MemberStatus.revoked
        }
        operation leave() requires user == currentUser.id {
          precondition status == MemberStatus.active
          status := MemberStatus.left
        }
        operation erase() {
          name := ""
          email := null
          status := MemberStatus.erased
        }
      }
      aggregate MemberErasure {
        user: string
        create(user: string) requires user == currentUser.id {
          emit MemberUserErased { erasure: id, user: user }
        }
      }
      event MemberUserErased { erasure: MemberErasure id  user: string }
      criterion MemberOfUser(u: string) of Member = user == u
      criterion ActiveMemberOfUser(u: string) of Member = user == u && status == MemberStatus.active
      projection MyOrg {
        tenant: Org id
        name: string?
        role: string
        from Member as m
        where m.user == currentUser.id && m.status == active
        ignoring tenantOwned
        join Org as o on m.tenantId
        select tenant = m.tenantId, name = o.name, role = m.role
      }
      queryHandler MyMemberships(): MyOrg[] {
        let result = MyOrg.all()
        return result
      }
      command MemberEraseOne { member: Member id }
      commandHandler MemberEraseOneHandler(cmd: MemberEraseOne) {
        let m = Member.get(cmd.member)
        m.erase()
      }
      workflow MemberEraseEverywhere {
        erasure: MemberErasure id
        create(e: MemberUserErased) by e.erasure {
          let rows = Member.all(MemberOfUser(e.user), page: { offset: 0, limit: 1000 }) ignoring tenantOwned
          for m in rows {
            with currentTenant = m.tenantId { send MemberEraseOne { member: m.id } }
          }
        }
      }`;

const MACRO = `
      ${READER}
      aggregate Member is tenantOwned { }`;
const ENTRY = "manage: membersManage, profileReaders: MemberProfileReader";

const sorted = (t: string): string =>
  t
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .sort()
    .join("\n");

/** Every declaration of the context `People`, printed, by `<kind> <name>`. */
async function declarations(source: string): Promise<Map<string, string>> {
  const { model, errors } = await parseString(withPlurals(source, system(HAND)));
  expect(errors).toEqual([]);
  const ctx = [...AstUtils.streamAllContents(model)].find(isBoundedContext)!;
  const out = new Map<string, string>();
  for (const m of ctx.members) {
    const name = (m as { name?: string }).name;
    if (name !== undefined) out.set(`${m.$type} ${name}`, printStructural(m));
  }
  return out;
}

describe("`membership using` — the `tenantMembership` macro", () => {
  it("expands to the hand-written declarations", async () => {
    const hand = await declarations(system(HAND));
    const macro = await declarations(system(MACRO, ENTRY));
    // The tenancy block, not this macro, writes the founding (`OrgFounded` and
    // the registry create's `owner`) and the registry's search once a
    // membership exists: `test/macro/registry-founding.test.ts` pins them.
    for (const key of [
      "EventDecl OrgFounded",
      "Aggregate Org",
      "PayloadDecl SearchOrgs",
      "Criterion SearchOrgsMatch",
      "QueryHandler SearchOrgs",
    ]) {
      hand.delete(key);
      macro.delete(key);
    }
    expect([...macro.keys()].sort()).toEqual([...hand.keys()].sort());
    for (const [key, text] of hand) {
      const got = macro.get(key)!;
      // The host's members are the same set; `tenantOwned` splices its own
      // (tenantId, its stamp and filter) ahead of the macro's, where a hand-written
      // body would hold them after.
      // A hand-written read prints as authored (`Member.all`); the macro builds the
      // repository spelling directly (`Members.all`) — the same read.
      const spelled = (t: string): string => t.replaceAll("Members.all(", "Member.all(");
      const norm = (t: string): string => spelled(key === "Aggregate Member" ? sorted(t) : t);
      expect(norm(got), key).toEqual(norm(text));
    }
  });

  it("keeps the `tenantMembership` tag on the host", async () => {
    const { model } = await parseString(withPlurals(system(MACRO, ENTRY)));
    const member = [...AstUtils.streamAllContents(model)]
      .filter(isAggregate)
      .find((a): a is Aggregate => a.name === "Member")!;
    expect((member as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG]).toContain(
      "tenantMembership",
    );
  });

  it("is refused without a tenancy", async () => {
    const { diagnostics } = await parseString(
      withPlurals(`
context C {
  ${READER}
  aggregate Member is tenantOwned has tenantMembership(profileReaders: MemberProfileReader) { }
}`),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-no-tenancy");
  });

  it("is refused when applied by hand: membership is a binding of the tenancy", async () => {
    const { diagnostics } = await parseString(
      withPlurals(
        system(`${READER}
      aggregate Member is tenantOwned has tenantMembership(manage: membersManage) { }`),
      ),
    );
    const refusal = diagnostics.find((d) => d.code === "loom.tenant-membership-not-bound");
    expect(refusal?.message).toContain("membership using Member(manage: <permission>)");
  });

  it("is refused on an aggregate that is not tenant data", async () => {
    const { diagnostics } = await parseString(
      withPlurals(
        system(
          `${READER}
      aggregate Member { }`,
          ENTRY,
        ),
      ),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-not-tenant-owned");
  });

  it("accepts an aggregate of a `has multitenancy` context as tenant data", async () => {
    const src = system("", ENTRY).replace(
      "    context People {",
      `    context Members has multitenancy {
      ${READER}
      aggregate Member { }
    }
    context People {`,
    );
    const { diagnostics } = await parseString(withPlurals(src), { validate: true });
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.message)).toEqual([]);
  });

  it("publishes the invite event, so the registry's own context can listen to it", async () => {
    // The registry lives in a context without `has multitenancy`, the members
    // in one with it; a listener in the registry's context takes the invite.
    const src = system("", ENTRY)
      .replace(
        "    context People {",
        `    context Members has multitenancy {
      ${READER}
      aggregate Member { }
    }
    context People {`,
      )
      .replace(
        "      policy { write Org",
        `      aggregate InviteLog has crud { email: string }
      workflow RecordInvite {
        member: Members.Member id
        create(e: Members.MemberInvited) by e.member {
          let l = InviteLog.create(email: e.email)
        }
      }
      policy { write Org`,
      );
    const { diagnostics } = await parseString(src, { validate: true });
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.message)).toEqual([]);
  });

  it("is refused without `manage`", async () => {
    const { diagnostics } = await parseString(
      withPlurals(system("aggregate Member is tenantOwned { }", "")),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-no-manage");
  });

  it("is refused on a principal without a verified e-mail", async () => {
    const { diagnostics } = await parseString(
      withPlurals(
        system("aggregate Member is tenantOwned { }", "manage: membersManage").replace(
          "  emailVerified: bool?",
          "",
        ),
      ),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-user-fields");
  });

  it("takes `founderRole:` as a catalogue role name", async () => {
    const codes = async (role: string) =>
      (
        await parseString(
          withPlurals(
            system(
              "aggregate Member is tenantOwned { }",
              `manage: membersManage, founderRole: ${role}`,
            ),
          ),
        )
      ).diagnostics.map((d) => d.code);
    expect(await codes("admin")).toEqual([]);
    expect(await codes("owner")).toContain("loom.macro-arg-unresolved-ref");
    expect(await codes('"admin"')).toContain("loom.macro-arg-kind-mismatch");
  });

  it("refuses an `inviteTtl:` below one day", async () => {
    const { diagnostics } = await parseString(
      withPlurals(
        system("aggregate Member is tenantOwned { }", "manage: membersManage, inviteTtl: 0"),
      ),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-invite-ttl");
  });

  it("masks the profile from everyone without `profileReaders`", async () => {
    const decls = await declarations(
      system("aggregate Member is tenantOwned { }", "manage: membersManage"),
    );
    expect(decls.get("Aggregate Member")).toContain("mask unless false");
  });
});
