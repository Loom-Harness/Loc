import { describe, expect, it } from "vitest";
import { dotnetFile, dotnetHas } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Fullstack `platform: dotnet, ui: WebApp` mode.
//
// A single .NET deployable that BOTH serves an API AND hosts a React
// SPA from wwwroot/.  Mirrors the proven phoenix fullstack
// shape: one project, one container, one compose service.  The .NET
// project's controllers move to `/api/*` so the SPA's path namespace
// stays free for client-side routing; Program.cs gains
// `UseStaticFiles` + `MapFallbackToFile`; the Dockerfile becomes
// multi-stage (build React under ClientApp/ → copy dist to wwwroot/
// → run .NET).
//
// Backend-only dotnet (no `ui:`) keeps working unchanged — the
// fullstack branch only fires when `deployable.uiName` is set.
// ---------------------------------------------------------------------------

const FULLSTACK_SOURCE = `
system FullstackDemo {
  subdomain Sales { context T has handlers {
    aggregate Order is optimisticallyConcurrent {
      name: string
      derived display: string = name
    }
  } }
  api SalesApi has routes(of: Sales)
  ui WebApp has pages(of: [SalesApi]), home { }
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg }
  deployable app { platform: dotnet design: shadcn, contexts: [T], dataSources: [tState], ui: WebApp { SalesApi: app }, port: 8080, serves: SalesApi
}
}

language Domain { term Order { plural: Orders } }
`;

const BACKEND_ONLY_SOURCE = `system BackendOnly {
  subdomain Sales {
    context T has handlers {
      aggregate Order is optimisticallyConcurrent {
        name: string
        derived display: string = name
      }
    }
  }

  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg }
  deployable app {
    platform: dotnet
    contexts: [T]
    dataSources: [tState]
    port: 8080
    serves: none
}
}

language Domain { term Order { plural: Orders } }
`;

describe("fullstack dotnet — emits an embedded SPA alongside the API", () => {
  it("generates ClientApp/ next to Program.cs when 'ui:' is declared", async () => {
    const files = await generateSystemFiles(FULLSTACK_SOURCE);
    expect(dotnetHas(files, "app/Program.cs")).toBe(true);
    expect(files.has("app/ClientApp/src/main.tsx")).toBe(true);
    expect(files.has("app/ClientApp/package.json")).toBe(true);
    expect(files.has("app/ClientApp/vite.config.ts")).toBe(true);
    expect(files.has("app/ClientApp/index.html")).toBe(true);
  });

  it("wires UseStaticFiles + MapFallbackToFile in Program.cs", async () => {
    const files = await generateSystemFiles(FULLSTACK_SOURCE);
    const program = dotnetFile(files, "app/Program.cs")!;
    expect(program).toMatch(/app\.UseDefaultFiles\(\);/);
    expect(program).toMatch(/app\.UseStaticFiles\(\);/);
    expect(program).toMatch(/app\.MapFallbackToFile\("index\.html"\);/);
  });

  it("prefixes controller routes with /api/ to disambiguate from SPA routes", async () => {
    const files = await generateSystemFiles(FULLSTACK_SOURCE);
    const controller = dotnetFile(files, "app/Api/OrdersController.cs")!;
    expect(controller).toMatch(/\[Route\("api\/orders"\)\]/);
  });

  it("threads apiBaseUrl: '/api' into the SPA's api/config.ts", async () => {
    const files = await generateSystemFiles(FULLSTACK_SOURCE);
    const config = files.get("app/ClientApp/src/api/config.params.ts")!;
    expect(config).toMatch(/"\/api"/);
  });

  it("uses a multi-stage Dockerfile that builds the SPA and copies dist into wwwroot/", async () => {
    const files = await generateSystemFiles(FULLSTACK_SOURCE);
    const dockerfile = files.get("app/Dockerfile")!;
    expect(dockerfile).toMatch(/FROM node:24-alpine AS spa-build/);
    expect(dockerfile).toMatch(/cd ClientApp|WORKDIR \/spa/);
    expect(dockerfile).toMatch(/COPY --from=spa-build \/spa\/dist \.\/wwwroot/);
    expect(dockerfile).toMatch(/COPY --from=dotnet-build \/app\/publish/);
  });

  it("drops files the .NET project owns (Dockerfile / e2e / certs) from ClientApp/", async () => {
    const files = await generateSystemFiles(FULLSTACK_SOURCE);
    expect(files.has("app/ClientApp/Dockerfile")).toBe(false);
    expect(files.has("app/ClientApp/.dockerignore")).toBe(false);
    expect(files.has("app/ClientApp/certs/.gitkeep")).toBe(false);
    expect([...files.keys()].some((p) => p.startsWith("app/ClientApp/e2e/"))).toBe(false);
  });
});

describe("fullstack dotnet — backend-only mode stays untouched", () => {
  it("does NOT emit ClientApp/ when 'ui:' is absent", async () => {
    const files = await generateSystemFiles(BACKEND_ONLY_SOURCE);
    expect([...files.keys()].some((p) => p.startsWith("app/ClientApp/"))).toBe(false);
  });

  it("does NOT inject the SPA static-files block into Program.cs", async () => {
    const files = await generateSystemFiles(BACKEND_ONLY_SOURCE);
    const program = dotnetFile(files, "app/Program.cs")!;
    expect(program).not.toMatch(/UseStaticFiles/);
    expect(program).not.toMatch(/MapFallbackToFile/);
  });

  it("serves controller routes under /api (uniform with every backend)", async () => {
    const files = await generateSystemFiles(BACKEND_ONLY_SOURCE);
    const controller = dotnetFile(files, "app/Api/OrdersController.cs")!;
    expect(controller).toMatch(/\[Route\("api\/orders"\)\]/);
  });

  it("uses the single-stage .NET-only Dockerfile", async () => {
    const files = await generateSystemFiles(BACKEND_ONLY_SOURCE);
    const dockerfile = files.get("app/Dockerfile")!;
    expect(dockerfile).not.toMatch(/spa-build/);
    expect(dockerfile).not.toMatch(/wwwroot/);
  });
});
