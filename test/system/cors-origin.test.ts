import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// C8 — backends no longer emit a blanket wildcard CORS.  They read a
// `CORS_ORIGIN` allowlist (the compose stack pins it to the frontend origins
// the topology declares) and fall back to permissive `*` ONLY for an auth-less
// system; an auth-bearing one denies cross-origin by default (session cookie +
// `*` is unsafe).

const backend = (platform: string, auth: boolean) =>
  bindUiApis(`
system Shop {
  ${auth ? "user { id: string\n    role: string\n    permissions: string[] }\n  auth { provider: keycloak  enforcement: opt }" : ""}
  subdomain Sales {
    context Orders has handlers {
      aggregate Order {
        code: string
      }
    }
  }
  api OrdersApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api {
    platform: ${platformSource(platform)}
    contexts: [Orders]
    dataSources: [ordersState]
    serves: OrdersApi
    port: 8000
    ${auth ? "auth: required" : ""}
  }
}
`);

// Node backend + a separate-origin React frontend (so compose has a frontend
// origin to pin, and the topology exercises the CORS wiring end to end).
const nodeWithFrontend = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { code: string }
    }
  }
  ui Web has pages(of: [OrdersApi]), home {
  }
  api OrdersApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api {
    platform: node
    contexts: [Orders]
    dataSources: [ordersState]
    serves: OrdersApi
    port: 8080
  }
  deployable web {
    platform: web
    design: shadcn
    targets: api
    ui: Web { OrdersApi: api }
    port: 5173
  }
}
`;

async function filesFor(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

function findFile(files: Map<string, string>, suffix: string): string {
  for (const [p, c] of files) if (p.endsWith(suffix)) return c;
  throw new Error(`no generated file ending in ${suffix}`);
}

describe("CORS origin hardening (C8)", () => {
  it("compose pins CORS_ORIGIN to the frontend origin for the backend service", async () => {
    const files = await filesFor(nodeWithFrontend);
    const compose = findFile(files, "docker-compose.yml");
    expect(compose).toContain('CORS_ORIGIN: "http://localhost:5173"');
  });

  it("hono reads CORS_ORIGIN and, without auth, allows the permissive fallback", async () => {
    const http = findFile(await filesFor(nodeWithFrontend), "host/app.ts");
    expect(http).toContain("process.env.CORS_ORIGIN");
    expect(http).toContain('if (allowedOrigins.length === 0) return origin || "*";');
    expect(http).not.toContain('app.use("*", cors());');
  });

  it("hono denies the permissive fallback when the system requires auth", async () => {
    const http = findFile(await filesFor(backend("node", true)), "host/app.ts");
    expect(http).toContain(
      "origin: (origin) => (allowedOrigins.includes(origin) ? origin : null),",
    );
  });

  it("python reads CORS_ORIGIN; fallback is ['*'] without auth, [] with auth", async () => {
    const noAuth = findFile(await filesFor(backend("python", false)), "app/main.py");
    expect(noAuth).toContain('os.environ.get("CORS_ORIGIN"');
    expect(noAuth).toContain('allow_origins=_cors_allowlist or ["*"]');
    expect(noAuth).not.toContain('allow_origins=["*"]');

    const withAuth = findFile(await filesFor(backend("python", true)), "app/main.py");
    expect(withAuth).toContain("allow_origins=_cors_allowlist or []");
  });

  it("dotnet reads CORS_ORIGIN; AllowAnyOrigin fallback only without auth", async () => {
    const noAuth = findFile(await filesFor(backend("dotnet", false)), "Program.cs");
    expect(noAuth).toContain('builder.Configuration["CORS_ORIGIN"]');
    expect(noAuth).toContain("WithOrigins(corsOrigins).AllowCredentials()");
    expect(noAuth).toContain("p.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod();");

    const withAuth = findFile(await filesFor(backend("dotnet", true)), "Program.cs");
    expect(withAuth).not.toContain("p.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod();");
    expect(withAuth).toContain("WithOrigins(corsOrigins).AllowCredentials()");
  });
});
