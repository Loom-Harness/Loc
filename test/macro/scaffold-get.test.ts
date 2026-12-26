// `getHandler` / `getRoute` — the single-row twin of `pagedHandler`.
// The context macro emits a `queryHandler` answering a criterion's first match
// (`if let x = Repo.find(C(args)) { return x } else { notFound "not_found" }`)
// or a declared unique key's row (`let x = Repo.getBy(<col>: …); return x`);
// the api macro mounts it where a declared find's route was
// (`GET /<aggs>/<snake read>`), its params on the query string.  Pinned:
//   1. the expanded AST and its unfold (`printStructural`);
//   2. byte-identity with the hand-written handler + route on all five backends;
//   3. the wire: each backend binds the params from the query string and
//      answers the aggregate's response shape; node and python mount the route
//      ahead of the aggregate's `/{id}`;
//   4. the call-site refusals.
// The booted proof that the route answers what the find answered is the
// `scaffold-get` / `scaffold-get-find` corpus pair
// (`test/behavioral/scaffold-get-wire.test.ts`).

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import {
  type Api,
  type BoundedContext,
  isApi,
  isBoundedContext,
} from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SYS = (platform: string, ctxMacro: string, apiMacro: string, body = "", routes = "") => `
  system Shop {
    subdomain Sales {
      context Sales has handlers${ctxMacro.replace(/^ with /, ", ")} {
        aggregate Order { code: string }
        aggregate Item {
          sku: string
          unique (sku)
        }
        policy Staff(): bool = true
        criterion ByCode(code: string) of Order = this.code == code
        ${body}
      }
    }
    api SalesApi has routes(of: Sales)${apiMacro} {${routes}}
    storage pg { type: postgres }
    resource st { for: Sales, kind: state, use: pg }
    deployable api { platform: ${platformSource(platform)}, contexts: [Sales], dataSources: [st], serves: SalesApi, port: 5001 }
  }

language Domain { term Order { plural: Orders } term Item { plural: Items } }
`;

const MACRO = (platform: string): string =>
  SYS(
    platform,
    ' has getHandler(of: ByCode, requires: Staff), getHandler(of: Item, key: "sku")',
    ', getRoute(of: ByCode), getRoute(of: Item, key: "sku")',
  );

const HAND = (platform: string): string =>
  SYS(
    platform,
    "",
    "",
    `query GetOrderByCode { code: string }
        queryHandler GetOrderByCode(query: GetOrderByCode): Order requires Staff() {
          if let order = Order.find(ByCode(query.code)) {
            return order
          } else {
            notFound "not_found"
          }
        }
        query GetItemBySku { sku: string }
        queryHandler GetItemBySku(query: GetItemBySku): Item {
          let item = Item.getBy(sku: query.sku)
          return item
        }`,
    `
      route GET "/orders/by_code" send Sales.GetOrderByCode
      route GET "/items/by_sku" send Sales.GetItemBySku
    `,
  );

async function parsed(src: string): Promise<{ ctx: BoundedContext; api: Api }> {
  const { model } = await parseString(src, { validate: false });
  const nodes = [...AstUtils.streamAllContents(model)];
  return {
    ctx: nodes.filter(isBoundedContext).find((c) => c.name === "Sales") as BoundedContext,
    api: nodes.filter(isApi)[0] as Api,
  };
}

const BACKENDS = ["node", "python", "java", "dotnet", "elixir"] as const;

describe("getHandler — the expanded source", () => {
  it("parses + validates with no errors", async () => {
    const { errors } = await parseString(MACRO("node"));
    expect(errors).toEqual([]);
  });

  it("splices the guarded criterion read and the unique-key read", async () => {
    const printed = printStructural((await parsed(MACRO("node"))).ctx);
    expect(printed).toMatch(
      /queryHandler GetOrderByCode\(query: GetOrderByCode\): Order requires Staff\(\) \{\s*if let order = Orders\.find\(ByCode\(query\.code\)\) \{\s*return order\s*\} else \{\s*notFound "not_found"\s*\}\s*\}/,
    );
    expect(printed).toMatch(
      /queryHandler GetItemBySku\(query: GetItemBySku\): Item \{\s*let item = Items\.getBy\(sku: query\.sku\)\s*return item\s*\}/,
    );
  });

  it("requires the key, also where the field is optional", async () => {
    const src = MACRO("node").replace("sku: string", "sku: string?");
    expect((await parseString(src)).errors).toEqual([]);
    expect(printStructural((await parsed(src)).ctx)).toMatch(
      /query GetItemBySku \{\s*sku: string\s*\}/,
    );
  });

  it("mounts each read where a find of the same name had its route", async () => {
    const printed = printStructural((await parsed(MACRO("node"))).api);
    expect(printed).toContain('route GET "/orders/by_code" send Sales.GetOrderByCode');
    expect(printed).toContain('route GET "/items/by_sku" send Sales.GetItemBySku');
  });
});

/** Each backend's query-string binding of the read's param on the routed GET. */
const QUERY_BINDING: Record<(typeof BACKENDS)[number], string[]> = {
  node: [
    'request: { query: z.object({ code: z.string().refine((s: string) => !s.includes("\\u0000")) }) }',
    "const query = { code: queryParams.code };",
  ],
  python: ["async def get_order_by_code_route(code: WireStr, session: SessionDep)"],
  java: ['@GetMapping("/api/orders/by_code")', "@RequestParam String code"],
  dotnet: [
    '[HttpGet("/api/orders/by_code")]',
    "GetOrderByCode([FromQuery] [Microsoft.AspNetCore.Mvc.ModelBinding.BindRequired] string code)",
  ],
  // Phoenix merges the query string into `params`; the handler destructures it.
  elixir: ['get "/orders/by_code", SalesApiRoutesController, :get_order_by_code'],
};

describe("getHandler — generated on every backend", () => {
  for (const platform of BACKENDS) {
    it(`${platform}: byte-identical to the hand-written handlers + routes`, async () => {
      const macro = await generateSystemFiles(MACRO(platform));
      const hand = await generateSystemFiles(HAND(platform));
      expect([...macro.keys()].sort()).toEqual([...hand.keys()].sort());
      for (const [k, v] of macro) expect(v, `content differs for ${k}`).toBe(hand.get(k));
    });

    it(`${platform}: binds the read's param from the query string`, async () => {
      const all = [...(await generateSystemFiles(MACRO(platform))).values()].join("\n");
      for (const needle of QUERY_BINDING[platform]) expect(all).toContain(needle);
    });
  }

  it("elixir: a key read's miss answers the find-absence detail, not the generic one", async () => {
    // The context's `get_by_<key>` answers a bare `{:error, :not_found}`, which
    // the routes controller renders as "Resource not found"; the find's route
    // answered the `not_found` token, so the handler tags the miss with it.
    const files = await generateSystemFiles(MACRO("elixir"));
    const handler = files.get("api/lib/api/sales/handlers/get_item_by_sku.ex") as string;
    expect(handler).toContain('{:error, :not_found} -> {:error, {:not_found, "not_found"}}');
    const controller = files.get(
      "api/lib/api_web/sales_api/sales_api_routes_controller.ex",
    ) as string;
    expect(controller).toContain("def respond(conn, {:error, {:not_found, detail}})");
  });

  it("node: mounts the explicit routes ahead of the aggregate's `/{id}`", async () => {
    const index = (await generateSystemFiles(MACRO("node"))).get("api/host/app.ts") as string;
    const explicit = index.indexOf('app.route("/api", salesApiRoutes(db, events));');
    const orders = index.indexOf('app.route("/api/orders", orderRoutes(');
    expect(explicit).toBeGreaterThan(-1);
    expect(orders).toBeGreaterThan(explicit);
  });

  it("python: includes the explicit router ahead of the aggregate routers", async () => {
    const main = (await generateSystemFiles(MACRO("python"))).get("api/app/main.py") as string;
    const explicit = main.indexOf("app.include_router(sales_api_routes_router");
    const orders = main.indexOf("app.include_router(sales_api_router");
    expect(explicit).toBeGreaterThan(-1);
    expect(orders).toBeGreaterThan(explicit);
  });
});

describe("getHandler — the aggregate's read gate", () => {
  // A declared find's route enforced `policy { read <Agg> requires … }`; the
  // handler gets the same gate from enrichment (`applyHandlerReadGates`), not
  // from the macro, so the expanded source stays free of it.
  const GATED = (platform: string): string =>
    MACRO(platform)
      .replace(
        "system Shop {",
        "system Shop { roles { agent }\n    user { id: guid  role: string }",
      )
      .replace(
        "policy Staff(): bool = true",
        "policy Staff(): bool = true\n        policy { read Order requires currentUser.role == agent }",
      )
      .replace("port: 5001 }", "port: 5001, auth: required }")
      .replace(
        "role: string }",
        "role: string }\n    auth { provider: keycloak  enforcement: opt }",
      );

  it("leaves the read gate to enrichment: only `requires:` is spliced", async () => {
    const printed = printStructural((await parsed(GATED("node"))).ctx);
    expect(printed).toMatch(
      /queryHandler GetOrderByCode\(query: GetOrderByCode\): Order requires Staff\(\) \{\s*if let order/,
    );
    // The ungated aggregate's read carries no gate.
    expect(printed).toMatch(
      /queryHandler GetItemBySku\(query: GetItemBySku\): Item \{\s*let item = Items/,
    );
  });

  for (const platform of BACKENDS) {
    it(`${platform}: answers the gate's 403 before the read`, async () => {
      const files = await generateSystemFiles(GATED(platform));
      const all = [...files.values()].join("\n");
      const gateAt = all.search(
        /Forbidden: read Order requires currentUser\.role == \\?"agent\\?"/,
      );
      expect(gateAt, "gate rendered").toBeGreaterThan(-1);
      expect(all.slice(gateAt).search(/ByCode|by_code/), "read after the gate").toBeGreaterThan(0);
    });
  }
});

describe("getHandler — call-site refusals", () => {
  const refusal = async (ctxMacro: string): Promise<string> => {
    const { errors } = await parseString(SYS("node", ctxMacro, ""));
    return errors.join("\n");
  };

  it("an aggregate without `key:`", async () => {
    expect(await refusal(" has getHandler(of: Item)")).toContain("needs 'key:'");
  });

  it("`key:` beside a criterion", async () => {
    expect(await refusal(' has getHandler(of: ByCode, key: "code")')).toContain(
      "'key:' names a unique key of an aggregate",
    );
  });

  it("a key column the aggregate does not declare", async () => {
    expect(await refusal(' has getHandler(of: Item, key: "nope")')).toContain(
      "'nope' is not a field of 'Item'",
    );
  });

  it("an event-log or document aggregate", async () => {
    // `persistedAs:` is written on the header; `shape:` on the context's binding.
    for (const shape of ["persistedAs: eventLog", "shape: document"]) {
      const base = SYS("node", " has getHandler(of: ByCode)", "");
      const src = shape.startsWith("persistedAs")
        ? base.replace("aggregate Order {", `aggregate Order ${shape} {`)
        : base.replace(
            "resource st { for: Sales, kind: state, use: pg }",
            "resource st { for: Sales, kind: state, use: pg, shape: { Order: document } }",
          );
      const { errors } = await parseString(src);
      expect(errors.join("\n")).toContain(`'Order' is ${shape}`);
    }
  });

  it("a policy that takes parameters", async () => {
    const src = MACRO("node").replace(
      "policy Staff(): bool = true",
      'policy Staff(r: string): bool = r == "x"',
    );
    const { errors } = await parseString(src);
    expect(errors.join("\n")).toContain("getHandler can only call a parameterless policy");
  });
});
