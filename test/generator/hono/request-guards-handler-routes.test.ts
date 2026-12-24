// The request guards on the positions no `test e2e` body can reach: a DSL
// string literal spells no U+0000, and a `test e2e` call reaches no
// hand-written route.  Booted behaviour of the aggregate routes is
// `test/behavioral/node-data-safety.ddd`.

import { beforeAll, describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system S {
  subdomain D { context Shop has handlers {
    aggregate Item has crud { code: string  note: string?  tags: string[] }
    criterion Coded(c: string) of Item = this.code == c
    queryHandler Some(c: string): Item paged { let r = Item.all(Coded(c))  return r }
    commandHandler Rename(a: Item id, n: string, m: string?) { let i = Item.get(a) }
  }}
  api A has routes(of: D) {
    route GET "/some" -> Shop.Some
    route POST "/rename" -> Shop.Rename
  }
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable api { platform: node, contexts: [Shop], dataSources: [st], serves: A, port: 3000 }
}
`;

const NUL_GUARD = '.refine((s: string) => !s.includes("\\u0000"))';

let routes: string;
let items: string;
beforeAll(async () => {
  const files = await generateSystemFiles(withPlurals(SRC));
  routes = files.get("api/a/routes.ts") ?? "";
  items = files.get("api/a/item.routes.ts") ?? "";
}, 120_000);

describe("node: request guards", () => {
  it("refuses U+0000 in an optional string and in a string list", () => {
    expect(items).toContain(`note: z.string()${NUL_GUARD}.nullish()`);
    expect(items).toContain(`tags: z.array(z.string()${NUL_GUARD})`);
  });

  it("refuses U+0000 in a handler route's body", () => {
    expect(routes).toContain(`n: z.string()${NUL_GUARD}, m: z.string()${NUL_GUARD}.nullish()`);
  });

  it("refuses an unknown sort or dir on a paged handler route", () => {
    expect(routes).toContain('sort: z.enum(["id", "code", ""]).default("id")');
    expect(routes).toContain('dir: z.enum(["asc", "desc"]).default("asc")');
  });
});
