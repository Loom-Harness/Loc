// What an aggregate is stored as does not reach its list's wire: a document, an
// embedded and an event-sourced one answer the page every other list answers.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const source = (platform: string) => `
system S {
  subdomain Shop {
    context Shop has handlers {
      aggregate Cart has crud { name: string }
      aggregate Wish has crud { name: string }
      aggregate Account persistedAs: eventLog {
        owner: string
        create(owner: string) { emit Opened { account: id, owner: owner } }
        apply(e: Opened) { owner := e.owner }
      }
      event Opened { account: Account id, owner: string }
    }
  }
  api ShopApi has routes(of: Shop)
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg, shape: { Cart: document, Wish: embedded } }
  resource ev { for: Shop, kind: eventLog, use: pg }
  deployable d { platform: ${platform} contexts: [Shop] resources: [st, ev] serves: ShopApi port: 4000 }
}
language Domain { term Cart { plural: Carts } term Wish { plural: Wishes } term Account { plural: Accounts } }
`;

interface Operation {
  parameters?: { name: string }[];
  responses: Record<
    string,
    { content: Record<string, { schema: { $ref?: string; type?: string } }> }
  >;
}

const lists = async (platform: string) => {
  const files = await generateSystemFiles(source(platform));
  const { paths } = JSON.parse(files.get("contracts/d.openapi.json")!) as {
    paths: Record<string, { get: Operation }>;
  };
  return ["carts", "wishes", "accounts"].map((p) => {
    const op = paths[`/api/${p}`]!.get;
    const schema = op.responses["200"]!.content["application/json"]!.schema;
    return { answer: schema.$ref ?? schema.type, controls: op.parameters?.map((x) => x.name) };
  });
};

describe("the list of a document, an embedded and an event-sourced aggregate", () => {
  it("answers a page and takes the paging controls", async () => {
    const controls = ["page", "pageSize", "sort", "dir"];
    expect(await lists("node")).toEqual(
      ["Cart", "Wish", "Account"].map((a) => ({
        answer: `#/components/schemas/${a}Paged`,
        controls,
      })),
    );
  });

  it("stays whole where a frozen backend hosts the context", async () => {
    expect((await lists("python")).map((l) => l.answer)).toEqual(["array", "array", "array"]);
  });
});
