// The reads of a base in the middle of a shared table: which rows they answer, whose
// gates they ask, and which targets refuse to route them.  What the routes answer is the
// corpus fixture `base-reference`'s.

import { describe, expect, it } from "vitest";
import { baseReadFor, polymorphicReadFor } from "../../src/ir/enrich/read-scope.js";
import { polymorphicReadGates, polymorphicReadOperations } from "../../src/ir/plan/index.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/ir.js";

const source = (platform: string, api = "has routes(of: Core)", layout = ""): string => `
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

  it("is refused on a frozen backend that routes it, and only there", async () => {
    expect(await refusals(source("node"))).toEqual([]);
    for (const platform of ["dotnet", "java", "python"]) {
      const found = await refusals(source(platform));
      expect(found, platform).toHaveLength(1);
      expect(found[0]).toContain("'Crm.Company'");
      expect(
        await refusals(source(platform, `{ route GET "/firm" send Crm.ListFirm }`)),
        platform,
      ).toEqual([]);
      expect(
        await refusals(source(platform, `{ route GET "/company" send Crm.ListCompany }`)),
        platform,
      ).toHaveLength(1);
      // Each concrete has its own table, and the frozen backends read the base from them.
      expect(
        await refusals(source(platform, undefined, ", inheritanceUsing: { Party: ownTable }")),
      ).toEqual([]);
    }
  });
});
