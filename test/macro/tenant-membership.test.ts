// `tenantMembership` is the aggregate-targeted marker macro the tenancy block's
// `membership using H(…)` entry applies: it fills H with the member fields and
// operations and emits the erasure surface as siblings.  These pin that the
// expansion is the same declarations an author would write by hand (printed
// source, member by member), that the host keeps the `tenantMembership` tag, and
// that each form the macro cannot expand — applying it by hand among them — is
// refused with its own code.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { anonymousRoutes, entrySurface } from "../../src/ir/plan/entry-surface.js";
import type { BoundedContextIR, SystemIR } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { type Aggregate, isAggregate, isBoundedContext } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { CAPABILITIES_TAG } from "../../src/util/capability-tag.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";
import { SYNTHETIC_NODES } from "../_helpers/synthetic-nodes.js";
import { theSystem } from "../_helpers/system-view.js";

/** A system whose context holds `body`; with `entry`, the tenancy block binds
 *  `membership using Member(<entry>)`. */
const system = (body: string, entry?: string): string => `
system Mem {
  roles { admin grants [membersManage] }
  user { id: string  tenantId: Org id  email: string?  emailVerified: bool?  permissions: string[] }
  subdomain Core {
    tenancy using Org${entry === undefined ? "" : ` { membership using Member(${entry}) }`}
    sensitivity { pii }
    permissions { membersManage }
    context People {
      aggregate Org has crud { name: string }
      ${body}
      policy { write Org requires currentUser.tenantId == "00000000-0000-4000-8000-000000000129" }
    }
  }
}`;

const READER = "policy MemberProfileReader(): bool = currentUser.email != null";

// The expansion, written out: what `membership using Member(manage: …, profileReaders: …)` stands for.
const HAND = `
      ${READER}
      enum MemberStatus { invited active left revoked erased }
      published event MemberInvited is tenantOwned { member: Member id  email: string sensitive(pii) of member  role: string }
      aggregate Member is tenantOwned {
        user: string?
        role: string
        name: string sensitive(pii) of this = "" mask unless MemberProfileReader()
        email: string? sensitive(pii) of this mask unless MemberProfileReader()
        invitedAt: datetime? managed = now()
        status: MemberStatus managed = MemberStatus.invited
        stamp onCreate { invitedAt := now() }
        create(email: string?, role: string) requires currentUser.isSystem or currentUser.permissions.contains(membersManage) {
          precondition emailMustBeGiven: email != null and email.matches("\\\\S")
          precondition emailMustBeAnAddress: email == null or currentUser.isSystem or email.matches("^[^@\\\\s]+@[^@\\\\s]+$")
          precondition roleMustBeDeclared: role.matches("^(admin)$")
          email := email
          role := role
          emit MemberInvited { member: id, email: email ?? "", role: role }
        }
        operation changeRole(role: string) requires currentUser.isSystem or currentUser.permissions.contains(membersManage) {
          precondition status == MemberStatus.active or status == MemberStatus.invited
          precondition newRoleMustBeDeclared: role.matches("^(admin)$")
          role := role
        }
        operation revoke() requires currentUser.isSystem or currentUser.permissions.contains(membersManage) {
          precondition status == MemberStatus.active or status == MemberStatus.invited
          status := MemberStatus.revoked
        }
        operation leave() requires user == currentUser.id {
          precondition status == MemberStatus.active
          status := MemberStatus.left
        }
        operation erase() requires currentUser.isSystem or currentUser.permissions.contains(membersManage) {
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
      event MemberEraseDue { user: string  tenant: Org id }
      criterion MemberOfUser(u: string) of Member = user == u
      criterion ActiveMemberOfUser(u: string) of Member = user == u and status == MemberStatus.active
      projection MyOrg requires not currentUser.isSystem {
        tenant: Org id
        name: string?
        role: string
        from Member as m
        where m.user == currentUser.id and m.status == active
        ignoring tenantOwned
        join Org as o on m.tenant
        select tenant = m.tenant, name = o.name, role = m.role
      }
      query MyMemberships { }
      queryHandler MyMemberships(query: MyMemberships): MyOrg[] requires not currentUser.isSystem {
        let result = MyOrg.all()
        return result
      }
      command MemberEraseOne { member: Member id }
      commandHandler MemberEraseOneHandler(cmd: MemberEraseOne) {
        let m = Member.get(cmd.member)
        m.erase()
      }
      workflow MemberEraseEverywhere requires false {
        erasure: MemberErasure id
        create(e: MemberUserErased) by e.erasure {
          let rows = Member.all(MemberOfUser(e.user), page: { offset: 0, limit: 1000 }) ignoring tenantOwned
          for m in rows {
            emit MemberEraseDue { user: e.user, tenant: m.tenant }
          }
        }
      }
      workflow MemberEraseInTenant {
        on(e: MemberEraseDue) {
          with currentTenant = e.tenant {
            let rows = Member.all(MemberOfUser(e.user), page: { offset: 0, limit: 1000 })
            for m in rows { send MemberEraseOne { member: m.id } }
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
    if (name !== undefined && !SYNTHETIC_NODES.has(m.$type))
      out.set(`${m.$type} ${name}`, printStructural(m));
  }
  return out;
}

describe("`membership using` — the `tenantMembership` macro", () => {
  it("expands to the hand-written declarations", async () => {
    const hand = await declarations(system(HAND));
    const macro = await declarations(system(MACRO, ENTRY));
    // The membership's own read names each row's tenant, so only a bound membership's
    // `tenant` is on the wire; by hand it stays `internal`.
    hand.set(
      "Aggregate Member",
      hand.get("Aggregate Member")!.replace("unchecked internal", "unchecked managed"),
    );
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
      // (tenant, its stamp and filter) ahead of the macro's, where a hand-written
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

/** A `membership using` system under `enforcement: denyByDefault`: the author
 *  writes an empty `Member`, the read policy of their own two aggregates, and
 *  nothing for what the entry generates. */
const DENY_BY_DEFAULT = `
system Mem {
  auth { provider: keycloak  enforcement: denyByDefault  oidc { issuer: env("I")  clientId: env("C")  audience: env("A") } }
  roles { admin grants [membersManage] owner grants [membersManage] }
  user { id: string  tenantId: Org id  email: string?  emailVerified: bool?  permissions: string[] }
  subdomain Core {
    tenancy using Org { membership using Member(manage: membersManage, founderRole: owner) }
    sensitivity { pii }
    permissions { membersManage }
    context People has handlers {
      aggregate Org { name: string }
      aggregate Member is tenantOwned { }
      policy {
        read Org requires not currentUser.isSystem
        read Member requires currentUser.isSystem or currentUser.permissions.contains(membersManage)
      }
    }
  }
  api MemApi has routes(of: Core)
  storage primary { type: postgres }
  resource state { for: People, kind: state, use: primary }
  deployable d { platform: node  contexts: [People]  dataSources: [state]  serves: MemApi  port: 4000  auth: required  tenant: user.tenantId }
}`;

describe("`membership using` under denyByDefault", () => {
  it("compiles: every member it generates carries its gate", async () => {
    const loom = await buildLoomModel(withPlurals(DENY_BY_DEFAULT));
    const diags = validateLoomModel(loom);
    expect(diags.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
    // The erasure request's reads stay refused until a `policy` line opens them.
    expect(
      diags.filter((d) => d.source?.startsWith("People/MemberErasure")).map((d) => d.code),
    ).toEqual(["loom.default-deny-by-id-ungated", "loom.default-deny-list-ungated"]);
  });

  // The job runs as the system principal, so a gate that refuses it would leave
  // the person's rows in place with nothing but a log line.
  it.each([
    ["a read gate", "read Member requires currentUser.isSystem or ", "read Member requires "],
    [
      "an authored erase()",
      "aggregate Member is tenantOwned { }",
      "aggregate Member is tenantOwned { operation erase() requires currentUser.role == owner { status := MemberStatus.erased } }",
    ],
  ])("refuses %s that stops the erase-everywhere job", async (_name, from, to) => {
    expect(DENY_BY_DEFAULT).toContain(from);
    const loom = await buildLoomModel(withPlurals(DENY_BY_DEFAULT.replace(from, to)));
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors.map((d) => [d.code, d.source])).toEqual([
      ["loom.tenant-membership-erase-gate", "People/MemberEraseInTenant"],
    ]);
  });

  it("answers the own-memberships feed and the registry search to signed-in callers only", async () => {
    const loom = await buildLoomModel(withPlurals(DENY_BY_DEFAULT));
    const sys = theSystem(loom) as SystemIR;
    const contexts: BoundedContextIR[] = sys.subdomains.flatMap((s) => s.contexts);
    const surface = entrySurface({ deployable: sys.deployables[0]!, contexts, sys });
    const paths = surface.entries.flatMap((e) =>
      e.trigger.via === "http" ? [e.trigger.path] : [],
    );
    expect(paths).toEqual(expect.arrayContaining(["/api/me/memberships", "/api/orgs/search"]));
    expect(anonymousRoutes(surface).filter((r) => /member|org/i.test(r))).toEqual([]);
  });
});

describe("an authored unnamed `create` on the member aggregate", () => {
  const authored = `aggregate Member is tenantOwned {
    create(email: string?, role: string) requires currentUser.isSystem { email := email  role := role }
  }`;

  it("replaces the generated invite", async () => {
    const decls = await declarations(system(authored, "manage: membersManage"));
    const member = decls.get("Aggregate Member")!;
    expect(member.match(/create\(/g)).toHaveLength(1);
    expect(member).toContain("requires currentUser.isSystem {");
    expect(member).not.toContain("emit MemberInvited");
  });

  it("does not let a second macro's `create` drop the invite", async () => {
    const { diagnostics } = await parseString(
      withPlurals(system("aggregate Member is tenantOwned has crud { }", "manage: membersManage")),
      { validate: true },
    );
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.message)).toContainEqual(
      expect.stringContaining("more than one canonical"),
    );
  });
});
