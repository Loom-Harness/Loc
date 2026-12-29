// Two schemathesis root causes on the ROUTE boundary of the Hono emitter,
// gated structurally (the fuzzer that found them runs nightly).
//
// F6 — a route that PARSES a request part answers 422 on a parse failure, and
// until this gate only the BODY-carrying kinds said so.  `GET /<aggs>/{id}`
// published `[200, 404]`, `DELETE /<aggs>/{id}` published `[204, 404, 409]` and
// the paged collection GET published `[200]` alone, while every one of them
// answers 422 for a malformed `{id}` or an out-of-range `?page=`.  The fix is
// the shared matrix, so the gate checks BOTH the positive (a validated route
// declares it) and the negative (a param-less route parses nothing and
// declares nothing — the flag is derived from the route's shape, not stamped
// on the kind).
//
// F8 — a wrong verb on a STATIC sub-path was captured by the sibling `/{id}`
// route: `DELETE /api/orders/heavy` matched `delete /{id}` with
// `id = "heavy"` and the param validator answered `422 Invalid UUID` for a
// path that has no DELETE at all.  The discrimination has to run BEFORE that
// validator, so it is a router-level middleware — and it has to be registered
// under hono's `ALL` method, or the root router's `allowedFor` probe (which
// skips `ALL`) would start counting it and change `app.notFound`'s answers.
//
// Register: https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/schemathesis-findings-2026-08.md (F6, F8).

import { describe, expect, it } from "vitest";
import { writeOutRefusals } from "../../_helpers/declared-refusals.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Acme {
  subdomain Sales {
    context S has handlers, pagedHandler(of: OrdersByQty) {
      aggregate Order is optimisticallyConcurrent, has crud {
        qty: int
        note: string
        placedAt: datetime = now()
      }
      criterion OrdersByQty(min: int) of Order = this.qty >= min
      aggregate Tag is optimisticallyConcurrent, has crud {
        label: string
      }
      query Heavy { }
      queryHandler Heavy(q: Heavy): int { return 1 }
    }
  }
  api SalesApi has routes(of: Sales), pagedRoute(of: OrdersByQty) {
    route GET "/orders/heavy" send S.Heavy
  }
  storage primarySql { type: postgres }
  resource sState { for: S, kind: state, use: primarySql }
  deployable api {
    platform: node
    contexts: [S]
    dataSources: [sState]
    serves: SalesApi
    port: 3001
  }
}

language Domain { term Order { plural: Orders } term Tag { plural: Tags } }
`;

/** The per-aggregate routers, and the api's routed reads, from one generation.
 *  The explicit route `GET /orders/heavy` gives `Order`'s router its static
 *  `heavy` segment. */
async function routers(): Promise<{ order: string; tag: string; api: string; index: string }> {
  const files = await generateSystemFiles(SRC);
  const pick = (suffix: string): string => {
    const hit = [...files.entries()].find(([p]) => p.endsWith(suffix))?.[1];
    expect(hit, suffix).toBeDefined();
    return writeOutRefusals(hit as string);
  };
  return {
    order: pick("/order.routes.ts"),
    tag: pick("/tag.routes.ts"),
    api: pick("sales-api/routes.ts"),
    index: pick("host/app.ts"),
  };
}

/** One `serve(app, createRoute({ … }))` block, sliced by its declared
 *  `method:` + `path:` pair.  Slicing to the NEXT `serve(app,` keeps a
 *  `not.toContain` assertion meaningful — a whole-file search would read the
 *  neighbouring route's declarations as this one's. */
function routeBlock(src: string, method: string, path: string): string {
  const marker = `      method: "${method}",\n      path: "${path}",`;
  const start = src.indexOf(marker);
  expect(start, `${method.toUpperCase()} ${path} route`).toBeGreaterThan(-1);
  const next = src.indexOf("  serve(app,", start);
  return next === -1 ? src.slice(start) : src.slice(start, next);
}

describe("hono declared responses — 422 rides every parsed request part (F6)", () => {
  it("the by-id read and the destroy declare the 422 their param validator answers", async () => {
    const { api } = await routers();
    for (const [method, path] of [
      ["get", "/orders/{id}"],
      ["delete", "/orders/{id}"],
    ] as const) {
      const block = routeBlock(api, method, path);
      // The validator that PRODUCES the 422 …
      expect(block, `${method} ${path} parses {id}`).toContain(
        "request: { params: z.object({ id: UuidString }) },",
      );
      // … and the declaration that admits it.
      expect(block, `${method} ${path} declares 422`).toContain(
        '422: { description: "Unprocessable Entity", content: { "application/problem+json": { schema: ProblemDetails } } },',
      );
    }
  });

  it("a paged collection GET declares 422 — its page controls are parsed even with no declared params", async () => {
    const { api } = await routers();
    const all = routeBlock(api, "get", "/orders");
    // The bound that produces it: `?page=0` is refused by the emitted min(1).
    expect(all).toContain("request: { query: z.object({ page: z.coerce.number().int().min(1)");
    expect(all).toContain('422: { description: "Unprocessable Entity"');
  });

  // A routed read WITH query params (here `pagedRoute`'s
  // `GET /orders/projections/orders_by_qty?min=…`) parses its query — an
  // out-of-range `?min=` answers the validator's 422 — so it declares it.
  it("a routed read WITH query params declares 422", async () => {
    const { api } = await routers();
    const byQty = routeBlock(api, "get", "/orders/projections/orders_by_qty");
    expect(byQty).toContain(
      'request: { query: z.object({ min: z.preprocess((v) => (v === "" ? Number.NaN : v), z.coerce.number({ error: "Expected an integer." }).int({ error: "Expected an integer." })',
    );
    expect(byQty).toContain('422: { description: "Unprocessable Entity"');
  });
});

describe("hono static sub-paths — a wrong verb answers 405, not the {id} validator's 422 (F8)", () => {
  it("the guard is emitted, lists each static segment's real methods, and runs first", async () => {
    const { index, order } = await routers();
    expect(index).toContain(
      'const staticSubpathMethods: Record<string, string[]> = { "/api/orders/heavy": ["GET"] };',
    );
    expect(index).toContain('app.use("/api/*", async (c, next) => {');
    expect(index).toContain('allow: allow.join(", ")');
    expect(index).toContain("frameworkProblemFields(405,");
    // BEFORE every router: the `@hono/zod-openapi` param validator runs inside
    // the matched route's own handler chain, so a guard registered after the
    // router holding `/{id}` has already lost — the 422 is on the wire.
    const guardAt = index.indexOf('app.use("/api/*"');
    const firstMount = index.indexOf('  app.route("/api');
    expect(firstMount, "the app mounts at least one router").toBeGreaterThan(-1);
    expect(guardAt, "the guard must precede every router").toBeLessThan(firstMount);
    expect(order, "the aggregate router carries no guard of its own").not.toContain(
      "staticSubpathMethods",
    );
  });

  it("the guard is registered under method ALL, which the root probe skips", async () => {
    const { index } = await routers();
    // `app.use` (not `app.on`/`app.all` with named verbs): the root router's
    // `allowedFor` builds its 405 probe from `app.routes` and SKIPS `ALL`
    // entries, so registering named verbs here would silently change what
    // `app.notFound` reports for every path.
    const from = index.indexOf("const staticSubpathMethods");
    // Anchored: without this, dropping the guard makes the slice empty and the
    // `not.toMatch` below passes on nothing.
    expect(from, "the guard block must exist to be checked").toBeGreaterThan(-1);
    const guard = index.slice(from, index.indexOf("  app.route(", from));
    expect(guard).toContain("app.use(");
    expect(guard).not.toMatch(/app\.(all|on|delete|put|patch)\(/);
  });

  it("the path lookup is own-key only — a prototype member is not an `allow` list", async () => {
    // The path is CALLER-supplied, so a bare `staticSubpathMethods[path]`
    // reaches `Object.prototype` and threw on `.includes` — a 500 from an
    // ordinary URL.  Pinned as BOTH halves: the guarded read is present, and
    // the unguarded index is gone.
    const { index } = await routers();
    expect(index).toContain("Object.hasOwn(staticSubpathMethods, c.req.path)");
    expect(index, "a bare index on a caller-supplied path reaches Object.prototype").not.toMatch(
      /staticSubpathMethods\[c\.req\.path\]\s*\?/,
    );

    // …and the emitted middleware really does answer `undefined` for an
    // inherited key.  Executed, not just grepped: run the emitted lookup over
    // the emitted table.
    const table = /const staticSubpathMethods: Record<string, string\[\]> = (\{.*\});/.exec(
      index,
    )?.[1];
    expect(table, "the guard table must exist to be exercised").toBeDefined();
    const lookup = new Function(
      "path",
      `const staticSubpathMethods = ${table}; return Object.hasOwn(staticSubpathMethods, path) ? staticSubpathMethods[path] : undefined;`,
    ) as (path: string) => string[] | undefined;
    for (const polluted of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(lookup(polluted), `${polluted} must not resolve to an allow list`).toBeUndefined();
    }
    // The real path still resolves — the guard narrows nothing legitimate.
    expect(lookup("/api/orders/heavy")).toEqual(["GET"]);
  });

  it("an aggregate with no static sub-path emits no guard — nothing to discriminate", async () => {
    const { tag, api } = await routers();
    expect(tag, "Tag has no static sub-path").not.toContain("staticSubpathMethods");
    // …and it still gets the F6 declaration, so the two fixes are independent.
    expect(routeBlock(api, "get", "/tags/{id}")).toContain(
      '422: { description: "Unprocessable Entity"',
    );
  });
});
