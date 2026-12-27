// Hono reified criteria — repository read path.  A `Repo.find(C)` /
// `Repo.findAll(C)` read narrows by the same module-level predicate function
// (`<name>Criterion`) a `retrieval` does, instead of inlining the predicate.
// A criterion composed of other criteria reifies to ONE function whose body
// inlines the composition (it does not call the parts' functions), so
// behaviour — and cross-backend wire parity — is unchanged; only the code
// organisation differs.  A criterion shared by a read and a retrieval emits
// one function.

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
  context Sales {
    aggregate Customer { active: bool  region: string  name: string }
    criterion CustomersActiveInRegion(r: string) of Customer = ActiveCustomer and InRegion(r)
    criterion ActiveCustomer of Customer = active == true
    criterion InRegion(rgn: string) of Customer = region == rgn
    retrieval ByRegion(rgn: string) of Customer { where InRegion(rgn) sort: [name asc] }
    query GetActive { }
    queryHandler GetActive(q: GetActive): Customer {
      if let x = Customer.find(ActiveCustomer()) { return x } else { notFound "not_found" }
    }
    query GetInRegion { r: string }
    queryHandler GetInRegion(q: GetInRegion): Customer {
      if let x = Customer.find(InRegion(q.r)) { return x } else { notFound "not_found" }
    }
    query ListActiveInRegion { r: string }
    queryHandler ListActiveInRegion(q: ListActiveInRegion): Customer[] {
      let x = Customer.all(CustomersActiveInRegion(q.r))
      return x
    }
  }
`;

describe("typescript generator — reified criteria (repository reads)", () => {
  it("a single-criterion read calls the reified predicate fn", async () => {
    const repo = nodeFile(
      await generateBackendFiles(withPlurals(SRC), "node"),
      "db/repositories/customer-repository.ts",
    )!;

    // Parameterless + parameterised criterion reads reify.
    expect(repo).toMatch(
      /async findActiveCustomer\([\s\S]*?\.where\(activeCustomerCriterion\(\)\)/,
    );
    expect(repo).toMatch(
      /async findInRegion\(rgn: string[\s\S]*?\.where\(inRegionCriterion\(rgn\)\)/,
    );

    // A composed criterion reifies to one fn that inlines its parts.
    expect(repo).toContain(
      "const customersActiveInRegionCriterion = (r: string) => and(eq(schema.customers.active, true), eq(schema.customers.region, r));",
    );
    expect(repo).toMatch(
      /async findActiveInRegion\(r: string[\s\S]*?\.where\(customersActiveInRegionCriterion\(r\)\)/,
    );
  });

  it("a criterion shared by a read and a retrieval emits exactly one fn", async () => {
    const repo = nodeFile(
      await generateBackendFiles(withPlurals(SRC), "node"),
      "db/repositories/customer-repository.ts",
    )!;
    // `InRegion` is read by `GetInRegion` and retrieval `ByRegion` — one fn.
    const decls = repo.match(/const inRegionCriterion = /g) ?? [];
    expect(decls.length).toBe(1);
    expect(repo).toMatch(
      /async findByRegion\(rgn: string[\s\S]*?\.where\(inRegionCriterion\(rgn\)\)/,
    );
  });
});
