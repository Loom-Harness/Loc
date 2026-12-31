// The reads of a base in the middle of a shared table: which rows they answer, whose
// gates they ask, and which targets refuse to route them.  What the routes answer is the
// corpus fixture `base-reference`'s.

import { describe, expect, it } from "vitest";
import { baseReadFor, polymorphicReadFor } from "../../src/ir/enrich/read-scope.js";
import { polymorphicReadGates, polymorphicReadOperations } from "../../src/ir/plan/index.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/ir.js";

const source = (
  platform: string,
  {
    api = "has routes(of: Core)",
    layout = "",
    rest = "",
  }: { api?: string; layout?: string; rest?: string } = {},
): string => `
system R {
  roles { clerk }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    context Crm has handlers {
      abstract aggregate Party { name: string }
      aggregate Person extends Party { nick: string  create(name: string, nick: string) { name := name  nick := nick } }
      abstract aggregate Company extends Party { size: int }
      aggregate Firm extends Company { vat: string  create(name: string, size: int, vat: string) { name := name  size := size  vat := vat } }
      policy { read Firm requires currentUser.role == clerk }
    }
  }
  api A ${api}
  storage pg { type: postgres }
  resource st { for: Crm, kind: state, use: pg${layout} }
  deployable d { platform: ${platform}, contexts: [Crm], resources: [st], serves: A, port: 3000, auth: required }
  ${rest}
}
`;

const refusals = async (src: string): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(src))
    .filter((d) => d.code === "loom.target-frozen-unsupported" && /in the middle/.test(d.message))
    .map((d) => d.message);

describe("the reads of a base in the middle of a shared table", () => {
  it("answers the concretes below it, under their gates", async () => {
    const ctx = enrichedContexts(await buildLoomModel(source("node")))[0]!;
    const company = ctx.aggregates.find((a) => a.name === "Company")!;
    expect(polymorphicReadFor(company, ctx.aggregates)).toBeUndefined();
    const read = baseReadFor(company, ctx.aggregates)!;
    expect(read.variants.map((v) => v.aggregate)).toEqual(["Firm"]);
    expect(read.variants[0]!.scope.restrictions.map((r) => r.kind)).toContain("discriminator");
    expect(polymorphicReadGates(company, ctx).map((g) => g.aggregate)).toEqual(["Firm"]);
    expect(polymorphicReadOperations(company, ctx).map((o) => o.path)).toEqual([
      "/api/company/{id}",
      "/api/company",
    ]);
  });

  it("is refused on a frozen backend where something asks for it", async () => {
    const test = (call: string): string => `test e2e "t" against d { let x = A.${call} }`;
    const written = (record: string): string =>
      `{ route GET "/${record.slice(4).toLowerCase()}" send Crm.${record} }`;
    for (const asks of [
      { api: written("ListCompany") },
      { rest: test("listCompany()") },
      { rest: test('getCompanyById(id: "00000000-0000-4000-8000-000000000001")') },
    ]) {
      expect(await refusals(source("node", asks))).toEqual([]);
      for (const platform of ["dotnet", "java", "python"])
        expect(await refusals(source(platform, asks)), platform).toHaveLength(1);
    }
    for (const fine of [
      {},
      { api: written("ListFirm") },
      { rest: test("listParty()") },
      // Each concrete has its own table, and the frozen backends read the base from them.
      { rest: test("listCompany()"), layout: ", inheritanceUsing: { Party: ownTable }" },
    ])
      expect(await refusals(source("java", fine))).toEqual([]);
  });
});
