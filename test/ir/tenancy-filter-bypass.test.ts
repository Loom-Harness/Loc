// F-005 — `ignoring tenantOwned` / `ignoring *` is a one-word cross-tenant
// read bypass, and before `loom.tenancy-filter-bypass` it was SILENT in the
// language-default `auth { enforcement: opt }` mode: the emitted projection
// route carried no tenant predicate at all and answered with every tenant's
// rows.  `enforcement: denyByDefault` catches only the ABSENCE of a gate, and
// `requires true` satisfies that while leaking exactly as hard — so the gate
// here is about the tenancy bypass itself, in every enforcement mode.
//
// The other half of the test is NON-VACUITY: a warning that fired on every
// `ignoring` would be useless noise.  `ignoring softDeletable`, `ignoring *`
// on an untenanted aggregate, and a plain unbypassed read must all stay
// silent.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.tenancy-filter-bypass";

async function diagnose(source: string): Promise<{ errors: string[]; bypass: string[] }> {
  const { model } = await parseString(source, { validate: false });
  const diags = validateLoomModel(enrichLoomModel(lowerModel(model)));
  return {
    errors: diags.filter((d) => d.severity === "error").map((d) => `${d.code}: ${d.message}`),
    bypass: diags.filter((d) => d.code === CODE).map((d) => d.message),
  };
}

/** The repro shape: a tenant-owned aggregate, a tenancy declaration, and one
 *  read whose `ignoring` clause (if any) is the variable under test. */
function sys(opts: {
  enforcement?: string;
  /** e.g. ` ignoring tenantOwned` — the projection's bypass clause. */
  projectionIgnoring?: string;
  /** e.g. ` ignoring *` — an inline repository read's bypass clause. */
  findIgnoring?: string;
  /** extra capabilities on the tenant-owned aggregate. */
  caps?: string;
  /** extra declarations in the context. */
  members?: string;
}): string {
  return `
system S {
  roles { admin }
  user { id: guid  orgId: Org id  role: string }
  auth { enforcement: ${opts.enforcement ?? "opt"}  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain Ops { tenancy using Org context Work has handlers {
    aggregate Org is optimisticallyConcurrent, has crud { name: string }
    aggregate WorkOrder is tenantOwned${opts.caps ?? ""}, crud, optimisticallyConcurrent { ref: string  amount: money }
    criterion ByRef(ref: string) of WorkOrder = this.ref == ref
    query ListByRef { ref: string }
    queryHandler ListByRef(q: ListByRef): WorkOrder[] {
      let r = WorkOrder.all(ByRef(q.ref))${opts.findIgnoring ?? ""}
      return r
    }
    projection PlatformRevenue {
      revenue: money
      from WorkOrder as w${opts.projectionIgnoring ?? ""}
      select revenue = sum(w.amount)
    }
    ${opts.members ?? ""}
    policy { write Org requires currentUser.role == admin }
  } }
  api Api has routes(of: Ops)
  storage pg { type: postgres }
  resource st { for: Work, kind: state, use: pg }
  deployable api { platform: node contexts: [Work] resources: [st] serves: Api port: 3000 auth: required tenant: user.orgId }
}`;
}

describe("loom.tenancy-filter-bypass — the tenancy escape hatch is loud", () => {
  it("fires on `ignoring tenantOwned` under the DEFAULT enforcement: opt", async () => {
    const { errors, bypass } = await diagnose(
      sys({ enforcement: "opt", projectionIgnoring: " ignoring tenantOwned" }),
    );
    expect(errors).toEqual([]);
    expect(bypass).toHaveLength(1);
    expect(bypass[0]).toContain("PlatformRevenue");
    expect(bypass[0]).toContain("Work.WorkOrder");
    expect(bypass[0]).toContain("whichever tenant the caller operates in");
  });

  it("fires under denyByDefault too — the mode is not consulted", async () => {
    const { bypass } = await diagnose(
      sys({ enforcement: "denyByDefault", projectionIgnoring: " ignoring tenantOwned" }),
    );
    expect(bypass).toHaveLength(1);
  });

  it("fires on `ignoring *` over a tenant-owned aggregate", async () => {
    const { bypass } = await diagnose(sys({ findIgnoring: " ignoring *" }));
    expect(bypass).toHaveLength(1);
    expect(bypass[0]).toContain("QueryHandler 'ListByRef' inline read 'r'");
  });

  // Each reads in a body of its own kind and depth; one warning per read.
  it.each([
    [
      "a domain service",
      "DomainService 'Refs.first' read 'WorkOrder.all(…)'",
      `domainService Refs { operation first(): string {
        let r = WorkOrder.all(ByRef("a")) ignoring tenantOwned
        return r.first().ref } }`,
    ],
    [
      "a branch of a domain service",
      "DomainService 'Refs.first' read 'WorkOrder.all(…)'",
      `domainService Refs { operation first(b: bool): string {
        if b { let r = WorkOrder.all(ByRef("a")) ignoring *  return r.first().ref }
        return "" } }`,
    ],
    [
      "a single-row read of a domain service",
      "DomainService 'Refs.one' read 'WorkOrder.find(…)'",
      `domainService Refs { operation one(): bool {
        let r = WorkOrder.find(ByRef("a")) ignoring tenantOwned
        return r != null } }`,
    ],
    [
      "a block of a reactor",
      "Workflow 'sweep' inline read 'r'",
      `event Go { at: datetime }
       workflow sweep { on(e: Go) { for o in Org.all() { with currentTenant = o.id {
         let r = WorkOrder.all(ByRef("a")) ignoring tenantOwned } } } }`,
    ],
  ])("fires in %s", async (_what, site, members) => {
    const { errors, bypass } = await diagnose(sys({ members }));
    expect(errors).toEqual([]);
    expect(bypass.map((m) => m.split(" on aggregate")[0])).toEqual([site]);
  });

  // The rows of an abstract base are its subtypes' rows.
  const PARTY = "abstract aggregate Party is optimisticallyConcurrent { n: string }";
  const CUST = "tenantOwned { v: int  create(n: string, v: int) { n := n  v := v } }";
  const WIDE = "projection Wide { t: string  from Party as p ignoring *  select t = p.n }";
  it.each([
    ["a tenant's subtype", `${PARTY}  aggregate Cust extends Party is ${CUST}`],
    [
      "a tenant's subtype of an abstract subtype",
      `${PARTY}  abstract aggregate Buyer extends Party { b: string? }
       aggregate Cust extends Buyer is ${CUST}`,
    ],
  ])("fires on `ignoring *` over a shared base with %s", async (_what, aggregates) => {
    const { errors, bypass } = await diagnose(sys({ members: `${aggregates}  ${WIDE}` }));
    expect(errors).toEqual([]);
    expect(bypass).toHaveLength(1);
    expect(bypass[0]).toContain("Query-time projection 'Wide' on aggregate 'Work.Party'");
  });

  it("stays silent on `ignoring *` over a shared base with shared subtypes", async () => {
    const { bypass } = await diagnose(
      sys({ members: `${PARTY}  aggregate Cust extends Party has crud { v: int }  ${WIDE}` }),
    );
    expect(bypass).toEqual([]);
  });

  it("warns, never errors — the platform-admin cross-tenant report still compiles", async () => {
    const { model } = await parseString(sys({ projectionIgnoring: " ignoring tenantOwned" }), {
      validate: false,
    });
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.code === CODE,
    );
    expect(diags.map((d) => d.severity)).toEqual(["warning"]);
  });

  // The tenant's capability sits on a subtype, and the read names the base.  Only a
  // projection widens such a read: a handler's read of a base takes no `ignoring`.
  describe("over an abstract base", () => {
    const wide = (select: string, from = "Party") =>
      `projection Wide { ${select.startsWith("t") ? "t: string" : "n: int"}  from ${from} as p ignoring *  select ${select} }`;
    const party = (below: string) =>
      `abstract aggregate Party is optimisticallyConcurrent { n: string }  ${below}`;
    const CUST = "aggregate Cust extends Party is tenantOwned { v: int }";
    const MID = `abstract aggregate Mid extends Party is tenantOwned { m: string }
      aggregate Cust extends Mid { v: int }`;
    const floorOfCust = "bypasses the 'tenantOwned' tenant floor of 'Cust',";

    it.each([
      ["a subtype under a tenant-owned base in the middle", party(MID), wide("t = p.n")],
      ["a count", party(CUST), wide("n = count()")],
    ])("fires for %s", async (_what, declared, read) => {
      const { errors, bypass } = await diagnose(sys({ members: `${declared} ${read}` }));
      expect(errors).toEqual([]);
      expect(bypass).toEqual([expect.stringContaining(floorOfCust)]);
      expect(bypass[0]).toContain("on aggregate 'Work.Party'");
    });

    it("fires for a projection in another context", async () => {
      const { bypass } = await diagnose(
        sys({ members: party(CUST) }).replace(
          "  api Api",
          `  subdomain Reports { context Rep has handlers { ${wide("t = p.n", "Work.Party")} } }\n  api Api`,
        ),
      );
      expect(bypass).toEqual([expect.stringContaining(floorOfCust)]);
    });
  });

  // --- non-vacuity ---------------------------------------------------------

  it("stays silent on a read with no `ignoring` clause at all", async () => {
    const { errors, bypass } = await diagnose(sys({}));
    expect(errors).toEqual([]);
    expect(bypass).toEqual([]);
  });

  it("stays silent on `ignoring softDeletable` — that bypass keeps the tenant floor", async () => {
    const { errors, bypass } = await diagnose(
      sys({ caps: ", softDeletable", findIgnoring: " ignoring softDeletable" }),
    );
    expect(errors).toEqual([]);
    expect(bypass).toEqual([]);
  });

  it("stays silent on `ignoring *` over an aggregate with no tenancy filter", async () => {
    const { errors, bypass } = await diagnose(`
system S {
  roles { admin }
  user { id: guid  orgId: Org id }
  auth { enforcement: opt  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain Ops { tenancy using Org context Work has handlers {
    aggregate Org is optimisticallyConcurrent, has crud { name: string }
    aggregate Catalog is softDeletable, optimisticallyConcurrent has crud { sku: string }
    criterion CatalogsBySku(sku: string) of Catalog = this.sku == sku
    policy { write Org requires currentUser.isSystem }
  } }
  api Api has routes(of: Ops)
  storage pg { type: postgres }
  resource st { for: Work, kind: state, use: pg }
  deployable api { platform: node contexts: [Work] resources: [st] serves: Api port: 3000 auth: required tenant: user.orgId }
}`);
    expect(errors).toEqual([]);
    expect(bypass).toEqual([]);
  });

  it("stays silent on a system that declares no tenancy at all", async () => {
    const { errors, bypass } = await diagnose(`
system S {
  subdomain Ops { context Work has handlers {
    aggregate WorkOrder is softDeletable, optimisticallyConcurrent has crud { ref: string }
    criterion WorkOrdersByRef(ref: string) of WorkOrder = this.ref == ref
  } }
  api Api has routes(of: Ops)
  storage pg { type: postgres }
  resource st { for: Work, kind: state, use: pg }
  deployable api { platform: node contexts: [Work] resources: [st] serves: Api port: 3000 }
}`);
    expect(errors).toEqual([]);
    expect(bypass).toEqual([]);
  });
});
