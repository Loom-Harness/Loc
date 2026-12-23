import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// `Stack {[ a, b ]}` is the documented spelling (docs/page-metamodel.md) of
// `Stack { a, b }`: both render the same page.  An equivalence claim, so no
// compile or booted tier can make it.

const src = (children: string) => `
  system S {
    subdomain M { context C { } }
    ui W { page P { route: "/p"  body: Stack ${children} } }
    deployable api { platform: node, contexts: [C], port: 3000, serves: none }
    deployable web { platform: web design: shadcn, targets: api, ui: W, port: 3001 }
  }
`;

const page = async (children: string) =>
  (await generateSystemFiles(src(children))).get("web/src/pages/p.tsx");

describe("a list literal as a container's children", () => {
  it("renders the same page as the flat spelling", async () => {
    const flat = await page('{ Heading { "A" }, Text { "B" } }');
    expect(flat).toBeDefined();
    expect(await page('{[ Heading { "A" }, Text { "B" } ]}')).toEqual(flat);
  });
});
