// A handler that reads an abstract base (`ir/plan/base-reads.ts`): the
// written route at the base's slot is served by the base reader, and any other
// shape of base read is refused.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { withPlurals } from "../_helpers/plurals.js";

const model = (body: string, route: string): string =>
  withPlurals(`
system S {
  subdomain D {
    context C has handlers {
      abstract aggregate Party { name: string }
      aggregate Customer extends Party { email: string }
      ${body}
    }
  }
  api A has routes(of: D) { ${route} }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
  deployable d { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 4000 }
}
`);

const EVERYONE =
  "query Everyone { }  queryHandler Everyone(q: Everyone): Party paged { let r = Party.all()  return r }";

describe("a handler reading an abstract base", () => {
  it("is served by the base reader: the written routes emit no route or handler of their own", async () => {
    const files = await generateSystemFiles(model("", ""));
    const of = (suffix: string): string => {
      const hit = [...files].find(([path]) => path.endsWith(suffix));
      expect(hit, suffix).toBeDefined();
      return hit![1];
    };
    expect(of("d/a/routes.ts")).not.toContain('path: "/parties"');
    expect(of("d/c/dispatch.ts")).not.toContain("GetPartyByIdQuery");
    expect(of("d/a/party.routes.ts")).toContain('path: "/{id}"');
  });

  it("accepts the two reads the refusal names, at the base's slots", async () => {
    const body = `${EVERYONE}
      query One { id: Party id }
      queryHandler One(q: One): PartyResponse { let r = Party.get(q.id)  return r }`;
    const route = `route GET "/parties" send C.Everyone  route GET "/parties/{id}" send C.One`;
    const found = validateLoomModel(await buildLoomModel(model(body, route)));
    expect(found.filter((d) => d.severity === "error")).toEqual([]);
  });

  it.each([
    ["a route off the base's slot", EVERYONE, 'route GET "/everyone" send C.Everyone'],
    [
      "a second step",
      "query Both { }  queryHandler Both(q: Both): Party paged { let a = Customer.all()  let r = Party.all()  return r }",
      "",
    ],
  ])("refuses %s", async (_name, body, route) => {
    const found = validateLoomModel(await buildLoomModel(model(body, route))).map((d) => d.code);
    expect(found).toContain("loom.repository-base-read");
  });
});
