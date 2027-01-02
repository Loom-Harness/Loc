// The list reads of an inheritance hierarchy, as a client sees them: a subtype's
// answers a page whichever table it has, and the base's is published like every
// other list (the name of its handler, the tag of its api).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const source = (
  platform: string,
  more = "",
  route = "",
  api = "PeopleApi has routes(of: People)",
) => `
system S {
  subdomain People {
    context People has handlers {
      abstract aggregate Party { name: string }
      aggregate Customer extends Party has crud { email: string }
      aggregate Supplier extends Party has crud { code: string }
      ${more}
    }
  }
  api ${api} { ${route} }
  storage pg { type: postgres }
  resource st { for: People, kind: state, use: pg, inheritanceUsing: { Party: ownTable, Customer: ownTable, Supplier: ownTable } }
  deployable d { platform: ${platform} contexts: [People] resources: [st] serves: PeopleApi port: 4000 }
}
language Domain { term Party { plural: Parties } term Customer { plural: Customers } term Supplier { plural: Suppliers } }
`;

interface Operation {
  operationId: string;
  tags: string[];
  parameters?: { name: string }[];
  responses: Record<string, { content: Record<string, { schema: { $ref?: string } }> }>;
}

const gets = async (src: string) => {
  const files = await generateSystemFiles(src);
  const { paths } = JSON.parse(files.get("contracts/d.openapi.json")!) as {
    paths: Record<string, { get: Operation }>;
  };
  return { files, get: (path: string): Operation => paths[`/api/${path}`]!.get };
};
const answer = (op: Operation) => op.responses["200"]!.content["application/json"]!.schema;

describe("the list of a subtype with its own table", () => {
  it("answers a page and takes the paging controls", async () => {
    const { get } = await gets(source("node"));
    const op = get("customers");
    expect(answer(op).$ref).toBe("#/components/schemas/CustomerPaged");
    expect(op.parameters?.map((p) => p.name)).toEqual(["page", "pageSize", "sort", "dir"]);
  });

  it("stays whole where a frozen backend hosts the context", async () => {
    const { get } = await gets(source("java"));
    expect(answer(get("customers"))).toMatchObject({ type: "array" });
  });
});

describe("the list of an abstract base", () => {
  /** The operationIds and tags node's base router declares. */
  const mounted = (files: Map<string, string>) => {
    const router = [...files].find(([path]) => path.endsWith("/party.routes.ts"))![1];
    return [...router.matchAll(/(?:tags|operationId): (.*),/g)].map((m) => JSON.parse(m[1]!));
  };

  it("is called listParties, under the api's tag, in the contract and on the route", async () => {
    const { files, get } = await gets(source("node"));
    expect(get("parties")).toMatchObject({ operationId: "listParties", tags: ["PeopleApi"] });
    expect(mounted(files)).toEqual([["PeopleApi"], "listParties"]);
  });

  it("takes the name of the handler the author writes", async () => {
    const { files, get } = await gets(
      source(
        "node",
        "query Everyone { }  queryHandler Everyone(q: Everyone): Party paged { let r = Party.all()  return r }",
        'route GET "/parties" send People.Everyone',
      ),
    );
    expect(get("parties").operationId).toBe("everyone");
    expect(mounted(files)).toEqual([["PeopleApi"], "everyone"]);
  });

  it.each([
    [
      "an api with written routes alone",
      source("node", "", 'route GET "/customers" send People.ListCustomers', "PeopleApi"),
    ],
    [
      "routes(of:) over a context with no handler for the base",
      source("node").replace("has handlers {", "has handlers(of: Customer) {"),
    ],
  ])("is served only where its route is written: %s", async (_, src) => {
    const files = await generateSystemFiles(src);
    const { paths } = JSON.parse(files.get("contracts/d.openapi.json")!);
    expect(paths).toHaveProperty(["/api/customers"]);
    expect(paths).not.toHaveProperty(["/api/parties"]);
    const router = [...files].find(([path]) => path.endsWith("/party.routes.ts"))?.[1];
    expect(router ?? "").not.toContain("createRoute(");
  });
});
