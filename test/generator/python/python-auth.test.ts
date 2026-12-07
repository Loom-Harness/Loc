import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../../_helpers/index.js";
import { pyFile } from "../../_helpers/python-layout.js";

// ---------------------------------------------------------------------------
// Python backend — auth gate (plan S16, docs/auth.md).  An
// `auth: required` deployable emits the User dataclass + verifier
// registry + Starlette middleware; a `requires`-guarded operation
// gains a trailing `current_user: User` parameter (threaded from
// `request.state.current_user`, denied with RFC 7807 403), a
// currentUser-scoped criterion read reads the actor into the repository
// predicate, and domain tests inject a synthetic full-access actor.
// Verified live (401 / 403 / 204 / row-level `mine` scoping).
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(
  path.resolve(here, "../../e2e/fixtures/python-build/auth.ddd"),
  "utf8",
);

async function build() {
  return await generateSystemFiles(FIXTURE);
}

describe("python auth gate", () => {
  it("emits the auth trio: user dataclass, verifier registry, middleware", async () => {
    const files = await build();
    const user = pyFile(files, "api/app/auth/user.py")!;
    expect(user).toContain("@dataclass(frozen=True)");
    expect(user).toContain("class User:");
    expect(user).toContain("    role: str");
    expect(user).toContain("    permissions: list[str]");
    const verifier = pyFile(files, "api/app/auth/verifier.py")!;
    expect(verifier).toContain("def register_user_verifier(fn: UserVerifier) -> None:");
    expect(verifier).toContain("async def verify_user_or_throw(request: Request) -> User:");
    expect(verifier).toContain("def assert_user_verifier_registered() -> None:");
    const mw = pyFile(files, "api/app/auth/middleware.py")!;
    // Bypass list matches Hono/.NET exactly — the infra endpoints, plus two
    // surfaces that must be reachable without a principal:
    //   * `/metrics` (F-022): the Prometheus job this same generator writes
    //     carries no credentials, so a gated /metrics 401'd every scrape.
    //   * the dev-only state reset (`src/util/test-reset.ts`), so an
    //     auth-bearing system's e2e suite need not mint a principal just to
    //     empty a table.
    expect(mw).toContain(
      'BYPASS_PREFIXES = ("/health", "/ready", "/metrics", "/openapi.json", "/swagger", "/__test/reset")',
    );
    expect(mw).toContain("request.state.current_user = user");
    // The 401 is RFC 7807 like every other error on this API, and carries the
    // `WWW-Authenticate` challenge RFC 9110 §15.5.2 makes a MUST — this used to
    // be `{"error": "unauthorized"}`, a shape appearing nowhere else, with no
    // challenge at all.
    expect(mw).toContain('"type": "about:blank"');
    expect(mw).toContain('"title": "Unauthorized"');
    expect(mw).toContain('media_type="application/problem+json"');
    expect(mw).toContain("WWW-Authenticate");
    expect(mw).not.toContain('{"error": "unauthorized"}');
    // Stamps the principal id into the RequestContext carrier after verify;
    // the user block's id key is `id`, so it reads user.id.
    expect(mw).toContain("from app.platform.obs.log import set_actor_id");
    expect(mw).toContain("set_actor_id(str(user.id))");
    // Stamped after the principal is set on request.state, before call_next.
    const setIdx = mw.indexOf("request.state.current_user = user");
    const stampIdx = mw.indexOf("set_actor_id(");
    expect(stampIdx).toBeGreaterThan(setIdx);
  });

  it("wires the middleware after CORS and asserts the verifier at boot", async () => {
    const files = await build();
    const main = pyFile(files, "api/app/main.py")!;
    expect(main).toContain("from app.platform.auth.middleware import AuthMiddleware");
    expect(main).toContain("    assert_user_verifier_registered()");
    // Starlette runs later-added middleware first: AuthMiddleware is
    // added BEFORE CORS so CORS stays outermost.
    const authAt = main.indexOf("app.add_middleware(AuthMiddleware)");
    const corsAt = main.indexOf("app.add_middleware(\n    CORSMiddleware");
    expect(authAt).toBeGreaterThan(-1);
    expect(corsAt).toBeGreaterThan(-1);
    expect(authAt).toBeLessThan(corsAt);
  });

  it("the gate is hoisted OUT of the aggregate — the route owns it, the entity takes no actor", async () => {
    const files = await build();
    const domain = pyFile(files, "api/app/domain/order.py")!;
    // Authorization is not an invariant (op-gates.ts): the entity neither
    // evaluates the gate nor takes a principal, so it stays callable without
    // one from a saga / seed / timer.
    expect(domain).toContain("def cancel(self) -> None:");
    expect(domain).not.toContain("raise ForbiddenError(");
    expect(domain).not.toContain("current_user");
    const routes = pyFile(files, "api/app/http/order_routes.py")!;
    expect(routes).toContain("current_user: User = request.state.current_user");
    expect(routes).toContain("raise ForbiddenError(");
    expect(routes).toContain("found.cancel()");
    expect(routes).toContain(
      '403: {"model": ProblemDetails, "description": "Forbidden", "content": PROBLEM_JSON}',
    );
    // The gate reads no row, so it runs before the load (the gate ladder,
    // ir/plan/gate-ladder.ts) and the domain body never runs for an
    // unauthorized caller.
    const load = routes.indexOf("found = await repo.");
    const gate = routes.indexOf("raise ForbiddenError(");
    const call = routes.indexOf("found.cancel()");
    expect(gate).toBeLessThan(load);
    expect(load).toBeLessThan(call);
  });

  it("a currentUser-scoped criterion read reads the actor into the repository predicate", async () => {
    const files = await build();
    const repo = pyFile(files, "api/app/db/repositories/order_repository.py")!;
    expect(repo).toContain("from app.platform.auth.user import require_current_user");
    expect(repo).toContain(
      "async def run_find_all_by_mine(self, offset: int | None = None, limit: int | None = None) -> list[Order]:",
    );
    expect(repo).toContain(
      "select(OrderRow).where((OrderRow.customer_id == require_current_user().customer_id))",
    );
    const handler = pyFile(files, "api/app/application/get_order_by_mine.py")!;
    expect(handler).toContain("await orders.run_find_all_by_mine(limit=1)");
    const routes = pyFile(files, "api/app/http/orders_api_routes.py")!;
    expect(routes).toContain(
      '@router.get("/orders/mine", operation_id="getOrderByMine", responses=',
    );
  });

  it("guarded workflow binds the actor, threads gated op-calls, declares 403", async () => {
    const files = await build();
    const wf = pyFile(files, "api/app/http/workflows_routes.py")!;
    expect(wf).toContain("current_user: User = request.state.current_user");
    // The op's gate is hoisted, so this inline op-call evaluates it HERE
    // rather than inheriting it from the entity — emitting it at every caller
    // is what keeps the hoist enforcement-neutral on the non-HTTP path.
    expect(wf).toContain("o.cancel()");
    expect(wf).not.toContain("o.cancel(current_user)");
    expect(wf).toContain(
      '403: {"model": ProblemDetails, "description": "Forbidden", "content": PROBLEM_JSON}',
    );
    expect(wf).toContain("raise ForbiddenError(");
  });

  it("domain tests call the gated op with no synthetic actor — there is no gate left to satisfy", async () => {
    const files = await build();
    const tests = pyFile(files, "api/tests/test_order.py")!;
    // The method signature no longer takes a principal, so the emitted unit
    // test stops fabricating one; passing the old actor would now be an
    // excess argument and fail `mypy --strict`.
    expect(tests).toContain("o.cancel()");
    expect(tests).not.toContain("SimpleNamespace(id=");
  });

  it("anonymous deployables emit no auth module and stay Noop-shaped", async () => {
    const source = FIXTURE.replace(/\n {4}auth: required\n/, "\n");
    expect(source).not.toMatch(/^\s*auth: required\s*$/m);
    // INVALID ON PURPOSE, and the invalidity is the subject: dropping
    // `auth: required` from a system whose operations carry `requires
    // currentUser…` guards is exactly what `loom.guard-principal-without-auth`
    // refuses.  What this pins is the emitter's behaviour under that refusal —
    // no auth module, Noop-shaped main — so the fixture must stay refused.
    const files = await generateSystemFilesUnchecked(
      source,
      "a `requires currentUser` guard with `auth: required` stripped is what " +
        "loom.guard-principal-without-auth refuses; the no-auth EMISSION is the subject",
    );
    expect(pyFile(files, "api/app/auth/user.py")).toBeUndefined();
    const main = pyFile(files, "api/app/main.py")!;
    expect(main).not.toContain("AuthMiddleware");
    expect(main).not.toContain("assert_user_verifier_registered");
  });
});
