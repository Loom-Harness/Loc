// `tenantMembership` is an aggregate-targeted marker macro: it fills the host with
// the member fields and operations and emits the erasure surface as siblings.
// These pin that the expansion is the same declarations an author would write
// by hand (printed source, member by member), that the host keeps the
// `tenantMembership` tag, and that each form the macro cannot expand is refused
// with its own code.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { type Aggregate, isAggregate, isBoundedContext } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { CAPABILITIES_TAG } from "../../src/util/capability-tag.js";
import { parseString } from "../_helpers/parse.js";

// The registry founds an org by raising the event `tenantMembership` listens to.
const ORG = `aggregate Org {
        name: string
        founder: string
        create(name: string, founder: string) {
          requires founder == currentUser.id
          name := name
          emit OrgFounded { org: id, founder: founder }
        }
      }`;

const system = (body: string): string => `
system Mem {
  user { id: string  tenantId: string  email: string? }
  tenancy by user.tenantId of Org
  subdomain Core {
    sensitivity { pii }
    context People {
      ${ORG}
      ${body}
      policy { write Org requires currentUser.tenantId == "root" }
    }
  }
}`;

const READER = "policy MemberProfileReader(): bool = currentUser.email != null";

// The expansion, written out: what `with tenantMembership(profileReaders: …)` stands for.
const HAND = `
      ${READER}
      enum MemberStatus { active left erased }
      aggregate Member with tenantOwned {
        user: string
        role: string
        name: string sensitive(pii) mask unless MemberProfileReader()
        email: string? sensitive(pii) mask unless MemberProfileReader()
        derived org: string = tenantId
        status: MemberStatus managed = MemberStatus.active
        create(user: string, role: string, name: string, email: string?) {
          user := user
          role := role
          name := name
          email := email
        }
        operation leave() {
          requires user == currentUser.id
          precondition status == MemberStatus.active
          status := MemberStatus.left
        }
        operation erase() {
          name := ""
          email := null
          status := MemberStatus.erased
        }
      }
      aggregate MemberErasure crossTenant {
        user: string
        create(user: string) {
          requires user == currentUser.id
          emit MemberUserErased { erasure: id, user: user }
        }
      }
      event MemberUserErased crossTenant { erasure: MemberErasure id  user: string }
      repository Members for Member { }
      criterion MemberOfUser(u: string) of Member = user == u
      criterion ActiveMemberOfUser(u: string) of Member = user == u && status == MemberStatus.active
      queryHandler ListMyMembers(): Member[] {
        let r = Members.all(ActiveMemberOfUser(currentUser.id)) ignoring tenantOwned
        return r
      }
      repository Orgs for Org { }
      criterion OrgWithId(i: Org id) of Org = this.id == i
      event OrgFounded crossTenant { org: Org id  founder: string }
      channel OrgFoundedChannel { carries: OrgFounded  delivery: queue  retention: work }
      workflow MemberFounder {
        org: Org id
        create(e: OrgFounded) by e.org {
          let os = Orgs.all(OrgWithId(e.org)) ignoring *
          for o in os {
            as tenant o { let m = Member.create(user: e.founder, role: "owner", name: "", email: null) }
          }
        }
      }
      workflow MemberEraseEverywhere {
        erasure: MemberErasure id
        create(e: MemberUserErased) by e.erasure {
          let rows = Members.all(MemberOfUser(e.user), page: { offset: 0, limit: 1000 }) ignoring tenantOwned
          for m in rows {
            as tenant m { m.erase() }
          }
        }
      }`;

const MACRO = `
      ${READER}
      aggregate Member with tenantOwned, tenantMembership(profileReaders: MemberProfileReader) { }`;

const sorted = (t: string): string =>
  t
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .sort()
    .join("\n");

/** Every declaration of the context `People`, printed, by `<kind> <name>`. */
async function declarations(source: string): Promise<Map<string, string>> {
  const { model, errors } = await parseString(source);
  expect(errors).toEqual([]);
  const ctx = [...AstUtils.streamAllContents(model)].find(isBoundedContext)!;
  const out = new Map<string, string>();
  for (const m of ctx.members) {
    const name = (m as { name?: string }).name;
    if (name !== undefined) out.set(`${m.$type} ${name}`, printStructural(m));
  }
  return out;
}

describe("`with tenantMembership` macro", () => {
  it("expands to the hand-written declarations", async () => {
    const hand = await declarations(system(HAND));
    const macro = await declarations(system(MACRO));
    expect([...macro.keys()].sort()).toEqual([...hand.keys()].sort());
    for (const [key, text] of hand) {
      // Only the host's `with` clause differs: the marker macro stays on it.
      const got = macro
        .get(key)!
        .replace(", tenantMembership(profileReaders: MemberProfileReader)", "");
      // The host's members are the same set; `tenantOwned` splices its own
      // (tenantId, its stamp and filter) ahead of the macro's, where a hand-written
      // body would hold them after.
      const norm = (t: string): string => (key === "Aggregate Member" ? sorted(t) : t);
      expect(norm(got), key).toEqual(norm(text));
    }
  });

  it("keeps the `tenantMembership` tag on the host", async () => {
    const { model } = await parseString(system(MACRO));
    const member = [...AstUtils.streamAllContents(model)]
      .filter(isAggregate)
      .find((a): a is Aggregate => a.name === "Member")!;
    expect((member as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG]).toContain(
      "tenantMembership",
    );
  });

  it("is refused without a `tenancy by`", async () => {
    const { diagnostics } = await parseString(`
context C {
  ${READER}
  aggregate Member with tenantOwned, tenantMembership(profileReaders: MemberProfileReader) { }
}`);
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-no-tenancy");
  });

  it("is refused on an aggregate that is not `tenantOwned`", async () => {
    const { diagnostics } = await parseString(
      system(`${READER}
      aggregate Member with tenantMembership(profileReaders: MemberProfileReader) { }`),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-not-tenant-owned");
  });

  it("is refused without `profileReaders`", async () => {
    const { diagnostics } = await parseString(
      system("aggregate Member with tenantOwned, tenantMembership { }"),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-no-readers");
  });

  it('gives the founder the `founderRole` it names, "owner" otherwise', async () => {
    const named = await declarations(
      system(`${READER}
      aggregate Member with tenantOwned, tenantMembership(profileReaders: MemberProfileReader, founderRole: "steward") { }`),
    );
    const founder = named.get("Workflow MemberFounder")!;
    expect(founder).toContain('role: "steward"');
    expect(founder).not.toContain('"owner"');
    expect((await declarations(system(MACRO))).get("Workflow MemberFounder")).toContain(
      'role: "owner"',
    );
  });

  it("refuses an empty `founderRole`", async () => {
    const { diagnostics } = await parseString(
      system(`${READER}
      aggregate Member with tenantOwned, tenantMembership(profileReaders: MemberProfileReader, founderRole: "") { }`),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.tenant-membership-founder-role-empty");
  });

  it("refuses a `founderRole` that is not a string literal", async () => {
    const { diagnostics } = await parseString(
      system(`${READER}
      aggregate Member with tenantOwned, tenantMembership(profileReaders: MemberProfileReader, founderRole: Steward) { }`),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.macro-arg-kind-mismatch");
  });

  it("reuses the registry's repository instead of emitting a second one", async () => {
    const decls = await declarations(
      system(`${READER}
      repository Organisations for Org { }
      aggregate Member with tenantOwned, tenantMembership(profileReaders: MemberProfileReader) { }`),
    );
    expect(decls.has("Repository Orgs")).toBe(false);
    expect(decls.get("Workflow MemberFounder")).toContain("Organisations.all(");
  });
});

/** The IR-level refusals of a system the macro expanded. */
async function irCodes(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
}

const NOT_FOUNDING = "loom.tenant-membership-registry-not-founding";
const MEMBER = `${READER}
      aggregate Member with tenantOwned, tenantMembership(profileReaders: MemberProfileReader) { }`;

describe("`tenantMembership` needs a registry that founds orgs", () => {
  it("accepts a registry whose create raises the founding event", async () => {
    expect(await irCodes(system(MEMBER))).not.toContain(NOT_FOUNDING);
  });

  it("refuses a registry with no create at all", async () => {
    const source = system(MEMBER).replace(ORG, "aggregate Org { name: string }");
    expect(await irCodes(source)).toContain(NOT_FOUNDING);
  });

  it("refuses a `crudish` registry whose create raises nothing", async () => {
    const source = system(MEMBER).replace(ORG, "aggregate Org with crudish { name: string }");
    expect(await irCodes(source)).toContain(NOT_FOUNDING);
  });

  it("refuses a registry create that raises some other event", async () => {
    const source = system(`${MEMBER}
      event OrgOpened { org: Org id  founder: string }`).replace(
      "emit OrgFounded",
      "emit OrgOpened",
    );
    expect(await irCodes(source)).toContain(NOT_FOUNDING);
  });
});
