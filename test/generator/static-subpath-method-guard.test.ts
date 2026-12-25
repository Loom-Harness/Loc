// A wrong verb on a STATIC sub-path answers 405 with an `Allow` header — not
// the 422 the sibling `{id}` route's identifier validator would give it.
//
// Every router here resolves (method, path). `DELETE /api/customers/by_email`
// finds no DELETE on the static path, matches `DELETE /api/customers/{id}`
// with `id = "by_email"`, and the `{id}` validator then answers `422 Invalid
// UUID` for a path that has no DELETE at all. RFC 9110 §15.5.6 makes 405 the
// answer, and it is the only one that can carry an `Allow` the caller can act
// on. Reported as schemathesis F8 (node, fixed) and F18 (python / java /
// .NET, fixed here).
//
// Registration ORDER already fixes the same-verb case — a static path mounts
// before `/{id}` on every backend.
// Only the WRONG-verb case needs a guard, and the guard has to run BEFORE
// routing on all four: the 422 comes from the matched route's own parameter
// binding, so anything inside the handler is already too late.
//
// ── Measured on booted stacks (this fixture, postgres, `crud` + a named
//    find), `DELETE /api/customers/by_email` ─────────────────────────────────
//
//              before   after   Allow
//   node        405      405    GET     ← F8, already fixed
//   python      422      405    GET
//   .NET        422      405    GET
//   java        422      405    GET
//
// with the guard removed on each, the before column reproduces exactly. The
// java arm additionally fixes F26 — `Allow` was missing from EVERY 405 that
// backend answered, `/health` and `/ready` included, because the advice
// re-wrapped the body and dropped `ErrorResponse.getHeaders()`:
//
//   PATCH /health         405 allow=[]  →  405 allow=[GET]
//   PATCH /api/customers  405 allow=[]  →  405 allow=[POST, GET]
//
// ── The narrowness that matters ────────────────────────────────────────────
// A malformed path IDENTIFIER (`DELETE /api/customers/not-a-uuid`) must STILL
// answer 422 — that is the declared contract `malformed-path-id-status.test.ts`
// pins across all four. Constraining the route to `{id:guid}` would have fixed
// the collision and broken that, which is why the fix is a guard on the known
// static paths rather than a tighter route template. Verified on every booted
// backend: 422 before and after.
//
// Only ONE-segment statics are guarded. `/{id}/history` and `/{id}/can_<op>`
// have a param in front, so nothing shadows them.
//
// ── Explicit routes are guarded too ────────────────────────────────────────
// The static path is usually served by an EXPLICIT route — `getRoute`
// or a routed `queryHandler` mounts `GET /customers/by_email` — not by a
// derived operation.  The table is the derived operations' static sub-paths
// PLUS the explicit routes on one (`explicitStaticSubpaths`), so the fixture
// below has no derived static path at all and every backend must still guard.

import { describe, expect, it } from "vitest";
import {
  contextStaticSubpathRoutes,
  explicitStaticSubpaths,
  staticSubpathMethods,
  staticSubpathRoutes,
} from "../../src/ir/util/api-surface.js";
import { deriveContextOperations } from "../../src/ir/util/derived-operations.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/ir.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const CTX = `
  context Shop has handlers, getHandler(of: ByEmail) {
    aggregate Customer has crud {
      email: string
      name: string
    }
    criterion ByEmail(email: string) of Customer = this.email == email
  }
`;

const src = (platform: string): string => `
system Shop {
  subdomain D {
    ${CTX}
  }
  api A has routes(of: D), getRoute(of: ByEmail)
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Shop], dataSources: [shopState], serves: A, port: 4000 }
}
`;

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = [...m.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return m.get(key as string) as string;
}

/** The single lowered context this fixture declares. */
async function shopContext() {
  const model = await buildLoomModel(withPlurals(CTX));
  const ctx = model.contexts.find((c) => c.name === "Shop");
  expect(ctx, "context Shop did not lower").toBeDefined();
  return ctx as NonNullable<typeof ctx>;
}

describe("the shared derivation", () => {
  it("excludes the collection root and every parameterised path", async () => {
    const table = staticSubpathRoutes(deriveContextOperations(await shopContext()));

    // `/api/customers` is a genuine method-mismatch the framework already
    // answers 405 for; claiming it here would replace working behaviour.
    expect(table).not.toHaveProperty("/api/customers");
    // Nothing with a param may enter — `{id}` is what the guard protects
    // AGAINST, and `/{id}/update` has a param in front so nothing shadows it.
    for (const path of Object.keys(table)) expect(path).not.toContain("{");
  });

  it("an explicit route on a static sub-path joins the table", async () => {
    const model = await buildLoomModel(withPlurals(src("node")));
    const ctx = enrichedContexts(model).find((c) => c.name === "Shop");
    expect(ctx, "context Shop did not lower").toBeDefined();
    const shop = ctx as NonNullable<typeof ctx>;
    // Vacuity: the derived operations alone mount no static sub-path here —
    // the explicit route is the guard's only producer.
    expect(staticSubpathRoutes(deriveContextOperations(shop))).toEqual({});
    expect(explicitStaticSubpaths(shop)).toEqual([
      {
        aggregate: "Customer",
        segment: "by_email",
        method: "GET",
        path: "/api/customers/by_email",
      },
    ]);
    expect(contextStaticSubpathRoutes([shop])).toEqual({ "/api/customers/by_email": ["GET"] });
  });

  it("`extra` carries a static path that is not a lifted operation", async () => {
    // An explicit route's static segment is outside `deriveAggregateOperations`.
    // Without this seam it would drop silently out of the guard while still
    // being mounted.
    const ops = deriveContextOperations(await shopContext());
    expect(staticSubpathMethods(ops, [["heavy", "GET"]])).toEqual({ heavy: ["GET"] });
  });
});

describe("each backend mounts the guard ahead of routing", () => {
  it("node — one middleware on the root app, ahead of every router", async () => {
    // Wiring (string tier): the order of registration is what makes the guard
    // run before the `/{id}` param validator, and nothing a booted request
    // answers says which router carried the guard.
    const files = await generateSystemFiles(withPlurals(src("node")));
    const index = fileEndingWith(files, "host/app.ts");
    expect(index).toContain(
      'const staticSubpathMethods: Record<string, string[]> = { "/api/customers/by_email": ["GET"] }',
    );
    const guard = index.indexOf('app.use("/api/*"');
    expect(guard, "the guard is not emitted").toBeGreaterThan(-1);
    // Hono runs handlers in registration order: a guard registered after a
    // router never sees the request that router's `/{id}` route captures.
    for (const mount of [
      'app.route("/api", aRoutes(',
      'app.route("/api/customers", customerRoutes(',
    ]) {
      const at = index.indexOf(mount);
      expect(at, `${mount} is not mounted`).toBeGreaterThan(-1);
      expect(guard).toBeLessThan(at);
    }
    expect(fileEndingWith(files, "/a/customer.routes.ts")).not.toContain("staticSubpathMethods");
  });

  it("python — ASGI middleware, added first so it is innermost", async () => {
    const files = await generateSystemFiles(withPlurals(src("python")));
    const main = fileEndingWith(files, "app/main.py");
    expect(main).toContain('"/api/customers/by_email": ["GET"],');
    expect(main).toContain("async def _static_subpath_method_guard(");
    expect(main).toContain('headers={"Allow": ", ".join(methods)},');
    // Starlette runs LATER-added middleware outermost, so the guard must be
    // registered before the others to end up closest to the router — after
    // auth and observability have seen the request, as hono's does.
    const guard = main.indexOf("_static_subpath_method_guard");
    const transaction = main.indexOf("app.add_middleware(TransactionMiddleware)");
    expect(guard).toBeGreaterThan(-1);
    expect(transaction).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(transaction);
  });
});
