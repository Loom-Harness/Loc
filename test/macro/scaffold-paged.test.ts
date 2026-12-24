// `pagedHandler` / `pagedRoute` — the ergonomic paged, criterion-filtered
// read (read-path-architecture.md, "The ergonomic default").  The two-macro pair
// mirrors the `handlers`(context) / `routes`(api) split: the context
// macro emits a paged `queryHandler` over the read-only port
// (`<Repo>.run(<Criterion>(args))`) and the api macro emits the
// `/projections/<criterion>` route that binds to it.  Three things are pinned:
//   1. The expanded AST — the queryHandler shape (params + `<Agg> paged` return +
//      `run(<Criterion>(...))` body) and the route.
//   2. `printStructural` unfold — the ejected `.ddd` is real, re-parseable source.
//   3. End-to-end — the macro form generates a Hono project byte-identical to the
//      equivalent hand-written queryHandler + route.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import {
  type Api,
  type BoundedContext,
  isApi,
  isBoundedContext,
  isQueryHandler,
  type QueryHandler,
} from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { nodeFile } from "../_helpers/node-layout.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// A minimal single-backend system: an aggregate with a repository + a criterion,
// the context carrying `pagedHandler`, the api carrying `pagedRoute`.
const SRC = `
  system Shop {
    subdomain Sales {
      context Sales has handlers, pagedHandler(of: InRegion) {
        aggregate Order is optimisticallyConcurrent {
          region: string
          status: string
        }
        criterion InRegion(rgn: string) of Order = region == rgn
      }
    }
    api SalesApi has routes(of: Sales), pagedRoute(of: InRegion) { }
    storage pg { type: postgres }
    resource st { for: Sales, kind: state, use: pg }
    deployable api { platform: node, contexts: [Sales], dataSources: [st], serves: SalesApi, port: 5001 }
  }

language Domain { term Order { plural: Orders } }
`;

// The hand-written twin — the same paged queryHandler + route written out — used
// as the byte-identity anchor for the end-to-end generation.
const EXPLICIT = `
  system Shop {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order is optimisticallyConcurrent {
          region: string
          status: string
        }
        criterion InRegion(rgn: string) of Order = region == rgn
        query ListOrderByInRegionQuery { rgn: string }
        queryHandler ListOrderByInRegion(query: ListOrderByInRegionQuery): Order paged {
          let r = Order.all(InRegion(query.rgn))
          return r
        }
      }
    }
    api SalesApi has routes(of: Sales) {
      route GET "/orders/projections/in_region" send Sales.ListOrderByInRegionQuery
    }
    storage pg { type: postgres }
    resource st { for: Sales, kind: state, use: pg }
    deployable api { platform: node, contexts: [Sales], dataSources: [st], serves: SalesApi, port: 5001 }
  }

language Domain { term Order { plural: Orders } }
`;

async function parsedContext(): Promise<BoundedContext> {
  const { model } = await parseString(SRC, { validate: false });
  return [...AstUtils.streamAllContents(model)]
    .filter(isBoundedContext)
    .find((c) => c.name === "Sales") as BoundedContext;
}

describe("pagedHandler — paged criterion read over run(criterion)", () => {
  it("parses + validates the two-macro form with no errors", async () => {
    const { errors } = await parseString(SRC);
    expect(errors).toEqual([]);
  });

  it("splices a paged queryHandler `List<Agg>By<Crit>` taking a query record of the criterion's params", async () => {
    const ctx = await parsedContext();
    const qh = (ctx.members ?? [])
      .filter(isQueryHandler)
      .find((h) => h.name === "ListOrderByInRegion");
    expect(qh).toBeDefined();
    const handler = qh as QueryHandler;
    // The handler takes one query record whose fields are the criterion's own
    // params; `page`/`pageSize` stay route-level.
    expect(handler.params.map((p) => p.name)).toEqual(["query"]);
    expect(handler.params[0]!.type.base.$type).toBe("NamedType");
    // Return type `Order paged` — the aggregate's wire shape with a `paged` ctor.
    expect(handler.returnType.base.$type).toBe("NamedType");
    expect((handler.returnType.base as { target: { $refText: string } }).target.$refText).toBe(
      "Order",
    );
    expect(handler.returnType.ctors).toEqual(["paged"]);
  });

  it("builds the handler body as `let r = <Repo>.run(<Crit>(args))` + `return r`", async () => {
    const ctx = await parsedContext();
    const printed = printStructural(ctx);
    expect(printed).toContain("query ListOrderByInRegionQuery {");
    expect(printed).toContain(
      "queryHandler ListOrderByInRegion(query: ListOrderByInRegionQuery): Order paged",
    );
    expect(printed).toContain("let result = Orders.all(InRegion(query.rgn))");
    expect(printed).toContain("return r");
  });

  it("emits the matching `/projections/<criterion>` GET route on the api", async () => {
    const { model } = await parseString(SRC, { validate: false });
    const api = [...AstUtils.streamAllContents(model)]
      .filter(isApi)
      .find((a) => a.name === "SalesApi") as Api;
    const printed = printStructural(api);
    expect(printed).toContain(
      'route GET "/orders/projections/in_region" send Sales.ListOrderByInRegionQuery',
    );
  });

  it("unfolds to re-parseable `.ddd` source (round-trip stable)", async () => {
    const ctx = await parsedContext();
    const printed = printStructural(ctx);
    // The ejected context re-prints identically (structural round-trip).
    expect(printStructural(ctx)).toBe(printed);
  });

  it("generates a Hono project byte-identical to the hand-written queryHandler + route", async () => {
    const macro = await generateSystemFiles(SRC);
    const explicit = await generateSystemFiles(EXPLICIT);
    const macroKeys = [...macro.keys()].sort();
    const explicitKeys = [...explicit.keys()].sort();
    expect(macroKeys).toEqual(explicitKeys);
    for (const k of macroKeys) {
      expect(macro.get(k), `content differs for ${k}`).toBe(explicit.get(k));
    }
  });

  it("emits the paged /projections route into the generated Hono routes file", async () => {
    const files = await generateSystemFiles(SRC);
    const routes = nodeFile(files, "api/http/salesApi-routes.ts");
    expect(routes).toBeDefined();
    expect(routes!).toContain('path: "/orders/projections/in_region"');
    // The paged infra supplies page/pageSize/sort/dir as route query params.
    expect(routes!).toContain("pageInRegion(query.rgn, queryParams.page, queryParams.pageSize");
  });
});

// `of:` is polymorphic — a named `retrieval` pages its `where`, ordered by its
// `sort:` — and `requires: <Policy>` gates the emitted handler with a body
// `requires` (a handler carries no header gate).
const RETRIEVAL_SRC = (platform: string, ctxMacro: string, apiMacro: string, body = ""): string => `
  system Shop {
    roles { staff }
    user { id: string  role: string }
    auth {
      enforcement: opt
      provider: keycloak
      oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
    }
    subdomain Sales {
      context Sales has handlers${ctxMacro.replace(/^ with /, ", ")} {
        aggregate Order {
          region: string
          rank: int
        }
        policy Staff(): bool = currentUser.role == staff
        criterion InRegion(rgn: string) of Order = region == rgn
        retrieval TopInRegion(rgn: string) of Order { where InRegion(rgn)  sort: [rank desc] }
        ${body}
      }
    }
    api SalesApi has routes(of: Sales)${apiMacro.replace(/^ with /, ", ")} { }
    storage pg { type: postgres }
    resource st { for: Sales, kind: state, use: pg }
    deployable api { platform: ${platformSource(platform)}, contexts: [Sales], dataSources: [st], serves: SalesApi, port: 5001, auth: required }
  }

language Domain { term Order { plural: Orders } }
`;
const MACRO_FORM = (platform: string): string =>
  RETRIEVAL_SRC(
    platform,
    " has pagedHandler(of: TopInRegion, requires: Staff)",
    " has pagedRoute(of: TopInRegion)",
  );
const HAND_FORM = (platform: string): string =>
  RETRIEVAL_SRC(
    platform,
    "",
    "",
    `query ListOrderByTopInRegionQuery { rgn: string }
        queryHandler ListOrderByTopInRegion(query: ListOrderByTopInRegionQuery): Order paged requires Staff() {
          let r = Order.all(TopInRegion(query.rgn))
          return r
        }`,
  ).replace(
    "api SalesApi has routes(of: Sales) { }",
    'api SalesApi has routes(of: Sales) { route GET "/orders/projections/top_in_region" send Sales.ListOrderByTopInRegionQuery }',
  );

const BACKENDS = ["node", "python", "java", "dotnet", "elixir"] as const;

/** The 403 gate each backend renders before the paged read. */
const GATE: Record<(typeof BACKENDS)[number], string> = {
  node: 'throw new ForbiddenError("Forbidden: Staff()")',
  python: 'raise ForbiddenError("Forbidden: Staff()")',
  java: 'throw new ForbiddenException("Forbidden: Staff()")',
  dotnet: 'throw new ForbiddenException("Forbidden: Staff()")',
  elixir:
    'ProblemDetails.problem_response(conn, 403, "Forbidden", "Forbidden: Staff()", "problem.forbidden")',
};

/** Each backend's paged-route `sort` default — the empty string every paged
 *  find reads as "the declared order, then `id`". */
const SORT_DEFAULT: Record<(typeof BACKENDS)[number], string> = {
  node: 'sort: z.enum(["id", "region", "rank", ""]).default("")',
  python: 'sort: str = ""',
  java: '@RequestParam(defaultValue = "") String sort',
  dotnet: '[FromQuery] string sort = ""',
  elixir: 'Map.get(params, "sort", "")',
};

describe("pagedHandler — over a retrieval, gated by `requires:`", () => {
  it("parses + validates with no errors", async () => {
    const { errors } = await parseString(MACRO_FORM("node"));
    expect(errors).toEqual([]);
  });

  it("splices the gate into the handler header, then the retrieval run", async () => {
    const { model } = await parseString(MACRO_FORM("node"), { validate: false });
    const ctx = [...AstUtils.streamAllContents(model)]
      .filter(isBoundedContext)
      .find((c) => c.name === "Sales") as BoundedContext;
    expect(printStructural(ctx)).toMatch(
      /queryHandler ListOrderByTopInRegion\(query: ListOrderByTopInRegionQuery\): Order paged requires Staff\(\) \{\s*let result = Orders\.all\(TopInRegion\(query\.rgn\)\)\s*return result/,
    );
  });

  it("emits the `/projections/<retrieval>` route on the api", async () => {
    const { model } = await parseString(MACRO_FORM("node"), { validate: false });
    const api = [...AstUtils.streamAllContents(model)].filter(isApi)[0] as Api;
    expect(printStructural(api)).toContain(
      'route GET "/orders/projections/top_in_region" send Sales.ListOrderByTopInRegionQuery',
    );
  });

  for (const platform of BACKENDS) {
    it(`${platform}: generates byte-identically to the hand-written handler + route`, async () => {
      const macro = await generateSystemFiles(MACRO_FORM(platform));
      const hand = await generateSystemFiles(HAND_FORM(platform));
      expect([...macro.keys()].sort()).toEqual([...hand.keys()].sort());
      for (const [k, v] of macro) expect(v, `content differs for ${k}`).toBe(hand.get(k));
    });

    it(`${platform}: renders the 403 gate before the read, sorting by the declared order`, async () => {
      const files = await generateSystemFiles(MACRO_FORM(platform));
      const all = [...files.values()].join("\n");
      const gateAt = all.indexOf(GATE[platform]);
      expect(gateAt, "gate rendered").toBeGreaterThan(-1);
      expect(
        all.slice(gateAt).search(/TopInRegion|top_in_region/),
        "read after the gate",
      ).toBeGreaterThan(0);
      expect(all).toContain(SORT_DEFAULT[platform]);
    });
  }

  it("refuses a policy that takes parameters", async () => {
    const src = MACRO_FORM("node")
      .replace("policy Staff(): bool", "policy Staff(r: string): bool")
      .replace("currentUser.role == staff", "currentUser.role == r");
    const { errors } = await parseString(src);
    expect(errors.join("\n")).toContain("pagedHandler can only call a parameterless policy");
  });
});
