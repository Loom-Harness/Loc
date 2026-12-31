import { describe, expect, it } from "vitest";
import { validate } from "../../_helpers/versioned.js";

async function routeFindings(page: string, design = "shadcn"): Promise<string[]> {
  const { diagnostics } = await validate(`system S {
  subdomain D { context C { aggregate Order { code: string } } }
  api A { }
  ui Web { ${page} }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] resources: [st] serves: A port: 4000 }
  deployable w { platform: web targets: d ui: Web design: ${design} port: 3000 }
}`);
  return diagnostics
    .filter((d) => d.code?.startsWith("loom.page-route-"))
    .map((d) => `${d.code}: ${d.message}`);
}

const page = (head: string, route: string): string =>
  `page ${head} { route: "${route}" body: Text { "a" } }`;

describe("a page route", () => {
  it.each([
    ["/orders/{id}", "/orders/:id"],
    ["orders/:id", "/orders/:id"],
  ])("%s is refused with the spelling that works", async (route, wanted) => {
    expect(await routeFindings(page("P(id: string)", route))).toEqual([
      `loom.page-route-invalid: The page is never reached at \`"${route}"\`. Write \`route: "${wanted}"\`.`,
    ]);
  });

  it.each(["/orders/no-:id", "/orders?id=1", "/a b"])("%s has no such spelling", async (route) => {
    expect((await routeFindings(page("P(id: string)", route))).join()).toContain(
      "A page route starts with `/`",
    );
  });

  it("sets every parameter of the page, and each one once", async () => {
    expect(await routeFindings(page("P(id: string, tab: string)", "/p/:id"))).toEqual([
      "loom.page-route-params: Page 'P' takes 'tab', which its route \"/p/:id\" never sets. Put each in the route, written `:name`, or remove the parameter.",
    ]);
    expect((await routeFindings(page("P(id: string)", "/p/:id/:id"))).length).toBe(1);
    expect(await routeFindings(page("P(id: string, tab: string)", "/p/:id/:tab"))).toEqual([]);
  });

  it("names a parameter the page declares, where the scaffold declares its own", async () => {
    expect(await routeFindings(page("P", "/p/:id"))).toEqual([
      "loom.page-route-params: The route \"/p/:id\" sets 'id', which page 'P' does not declare. Declare it: `page P(id: …)`.",
    ]);
    expect(await routeFindings(page("P", "/p/:id"), "mantine")).toEqual([]);
  });
});

describe("a page without a route", () => {
  it("is refused with the route to write, because nothing could open it", async () => {
    const { diagnostics } = await validate(
      `system S { ui Web { page OneOrder(id: string) { body: Text { "x" } } } }`,
    );
    expect(diagnostics.map((d) => `${d.code}: ${d.message}`)).toContain(
      "loom.page-missing-route: Page 'OneOrder' has no 'route:', so nothing can open it. Write one: `route: \"/one_order/:id\"`.",
    );
  });
});

describe("a page without a body", () => {
  const codes = async (ui: string): Promise<(string | undefined)[]> =>
    (await validate(`system S { ui Web { ${ui} } }`)).diagnostics
      .map((d) => d.code)
      .filter((c) => c === "loom.page-missing-body");

  it("is refused, because no page would be generated", async () => {
    expect(await codes('page P { route: "/p" title: "P" }')).toEqual(["loom.page-missing-body"]);
    expect(await codes('page P { route: "/p" title: "P" body: "p" }')).toEqual([]);
  });
});
