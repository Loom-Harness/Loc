// The generated Prometheus config must be able to scrape the generated app.
//
// Both halves come out of this tool, from one model: the scrape job in
// `monitoring/prometheus.yml` and the backend's own auth middleware.  On an
// `auth: required` deployable `/metrics` must get past sign-in, so it is on
// every backend's sign-in-free list beside `/health`.  On a live backend (node)
// it answers only the scrape token instead (`SCRAPE_TOKEN`): the compose
// service sets it and the scrape job sends the same value.  A frozen backend
// leaves it open and its job sends no credentials (docs/observability.md).
//
// Wiring nothing boots in the fast suite (a config file and a list), so these
// are string assertions; the node obs leg (test/e2e/observability-events)
// drives the token on a booted app.
//
// Non-vacuity is the last `it`: the sign-in-free list must NOT have swallowed
// the API surface or the session probe along with it.

import { describe, expect, it } from "vitest";
import { DEV_SCRAPE_TOKEN } from "../../src/util/runtime-wire-names.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { fileAt } from "../_helpers/java-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** One `auth: required` backend on `platform`, with a system `user {}` block
 *  (without one no backend emits an auth middleware at all). */
const system = (platform: string) => `
system Shop {
  user { id: guid  role: string }
  auth { enforcement: opt, oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain Sales {
    context Orders {
      aggregate Order with crudish { total: int }
      repository Orders for Order { }
    }
  }
  api OrdersApi from Sales
  storage primary { type: postgres }
  resource st { for: Orders, kind: state, use: primary }
  deployable api { platform: ${platformSource(platform)} contexts: [Orders] serves: OrdersApi dataSources: [st] port: 8080 auth: required }
}`;

async function filesFor(platform: string): Promise<Map<string, string>> {
  // Through the checked helper: it asserts phases ① / ④ / ⑦ on the fixture, so
  // an assertion below can never be judging output composed from a model the
  // product itself refuses.
  return generateSystemFiles(system(platform));
}

describe("a generated Prometheus job can actually scrape the generated app", () => {
  // Each backend's bypass list, located by the FILE that declares it and
  // sliced to the declaration itself — not grepped for `/metrics` across the
  // project, which the routes file alone would satisfy.
  const BYPASS_SITES: Record<string, { file: string; from: string; to: string }> = {
    node: { file: "api/platform/auth/middleware.ts", from: "ANONYMOUS_ROUTES", to: "]);" },
    dotnet: { file: "api/Auth/UserMiddleware.cs", from: "BypassPrefixes", to: "};" },
    java: {
      file: "api/src/main/java/com/loom/api/auth/UserFilter.java",
      from: "BYPASS_PREFIXES",
      to: "};",
    },
    python: { file: "api/app/host/auth_middleware.py", from: "BYPASS", to: ")" },
  };

  for (const [platform, site] of Object.entries(BYPASS_SITES)) {
    it(`${platform}: /metrics is on the auth-bypass list beside /health`, async () => {
      const files = await filesFor(platform);
      const content = fileAt(files, site.file);
      expect(content, `${platform} emits ${site.file}`).toBeDefined();
      const start = content!.indexOf(site.from);
      expect(start, `${site.file} declares ${site.from}`).toBeGreaterThanOrEqual(0);
      const list = content!.slice(start, content!.indexOf(site.to, start));
      // The list is the one that already bypasses the probes…
      expect(list, `${site.file}: sliced the bypass list`).toContain("/health");
      // …and it must let the scrape through.
      expect(list, `${site.file}: /metrics must get past sign-in`).toContain("/metrics");
    });
  }

  it("elixir serves /metrics outside the authenticated :api pipeline", async () => {
    const files = await filesFor("elixir");
    const router = [...files.entries()].find(([p]) => p.endsWith("router.ex"))![1];
    // The `/metrics` scope pipes through nothing, exactly like `/health`.
    const scope = router.slice(router.indexOf('scope "/metrics"'));
    expect(scope.slice(0, scope.indexOf("end"))).not.toContain("pipe_through");
  });

  it("the node job sends the scrape token the compose service sets", async () => {
    const files = await filesFor("node");
    const cfg = files.get("monitoring/prometheus.yml")!;
    expect(cfg).toContain("metrics_path: /metrics");
    expect(cfg).toContain(
      `    authorization:\n      type: Bearer\n      credentials: ${JSON.stringify(DEV_SCRAPE_TOKEN)}`,
    );
    expect(files.get("docker-compose.yml")).toContain(
      `      SCRAPE_TOKEN: ${JSON.stringify(DEV_SCRAPE_TOKEN)}`,
    );
  });

  it("a frozen backend's job sends no credentials, and its service sets no token", async () => {
    const files = await filesFor("dotnet");
    const cfg = files.get("monitoring/prometheus.yml")!;
    expect(cfg).toContain("metrics_path: /metrics");
    expect(cfg).not.toContain("authorization:");
    expect(files.get("docker-compose.yml")).not.toContain("SCRAPE_TOKEN");
  });

  // --- non-vacuity: the bypass did not open the app ------------------------

  it("the API surface and the session probe stay gated", async () => {
    const files = await filesFor("node");
    const middleware = [...files.entries()].find(([p]) =>
      p.endsWith("platform/auth/middleware.ts"),
    )![1];
    const list = middleware.slice(
      middleware.indexOf("ANONYMOUS_ROUTES"),
      middleware.indexOf("]);", middleware.indexOf("ANONYMOUS_ROUTES")),
    );
    expect(list).toContain("/metrics");
    // The two that would make the bypass a hole rather than a scrape door.
    expect(list).not.toContain('"/api"');
    expect(list).not.toContain("/auth/me");
  });
});
