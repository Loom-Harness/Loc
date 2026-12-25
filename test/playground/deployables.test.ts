import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeDeployables,
  frontendApiTarget,
  unsupportedPlatformOf,
} from "../../web/src/build/deployables.js";
import type { VirtualFile } from "../../web/src/build/protocol.js";
import { generateSystemFiles } from "../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Which generated deployables the playground bundles + boots.
//
// The browser runtime boots every Hono backend, one worker each.  `SHOP`
// with its two `.NET` deployables switched to `platform: node` generates three
// Hono backends; the playground boots all three, the one the React frontend
// targets first (the default request target).
// ---------------------------------------------------------------------------

const ACME = readFileSync(path.resolve(__dirname, "../../web/src/examples/acme.ddd"), "utf8");

/** Three backends — `api` and `catalogApi` on .NET, `catalogWeb` on node — each
 *  hosting its own context (a context belongs to exactly one deployable), and a
 *  React frontend scaffolding the subdomain of the backend it targets. */
const SHOP = `system Shop {
  subdomain Sales { context Orders has handlers { aggregate Order is optimisticallyConcurrent, has crud { code: string } } }
  subdomain Pricing { context Prices has handlers { aggregate PriceList is optimisticallyConcurrent, has crud { name: string } } }
  subdomain Catalog { context Products has handlers { aggregate Product is optimisticallyConcurrent, has crud { sku: string } } }
  storage primarySql { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primarySql }
  resource pricesState { for: Prices, kind: state, use: primarySql }
  resource productsState { for: Products, kind: state, use: primarySql }
  api SalesApi has routes(of: Sales)
  api PricingApi has routes(of: Pricing)
  api CatalogApi has routes(of: Catalog)
  ui WebApp has scaffold(subdomains: [Sales], api: [SalesApi]) { }
  deployable api { platform: dotnet, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 8080 }
  deployable catalogApi { platform: dotnet, contexts: [Prices], dataSources: [pricesState], serves: PricingApi, port: 8081 }
  deployable catalogWeb { platform: node, contexts: [Products], dataSources: [productsState], serves: CatalogApi, port: 3000 }
  deployable webApp { platform: web design: mantine, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
}`;

/** The generated tree as the build worker hands it over: path-sorted. */
async function tree(source: string): Promise<VirtualFile[]> {
  const files = await generateSystemFiles(source);
  return [...files]
    .map(([p, content]) => ({ path: p, content, size: content.length }) as VirtualFile)
    .sort((a, b) => a.path.localeCompare(b.path));
}

describe("analyzeDeployables", () => {
  it("a system switched to all-node boots every Hono backend, the targeted one first", async () => {
    const allNode = SHOP.replaceAll("platform: dotnet", "platform: node");
    expect(allNode).not.toContain("platform: dotnet");
    const out = analyzeDeployables(await tree(allNode));
    expect(out.backends).toEqual([
      "api/host/app.ts",
      "catalog_api/host/app.ts",
      "catalog_web/host/app.ts",
    ]);
    expect(out.frontends).toEqual([
      { slug: "web_app", entry: "web_app/src/main.tsx", framework: "react", apiTarget: "api" },
    ]);
    expect(out.unsupported).toEqual([]);
  });

  it("prefers the Hono backend the React frontend targets over path order", async () => {
    // The frontend scaffolds `catalogWeb`'s Catalog so it can read every page
    // from it, then targets it.
    const source = SHOP.replaceAll("platform: dotnet", "platform: node")
      .replace(
        "scaffold(subdomains: [Sales], api: [SalesApi])",
        "scaffold(subdomains: [Catalog], api: [CatalogApi])",
      )
      .replace("targets: api", "targets: catalogWeb")
      .replace("{ SalesApi: api }", "{ CatalogApi: catalogWeb }");
    expect(source).toContain("targets: catalogWeb");
    expect(source).toContain("scaffold(subdomains: [Catalog], api: [CatalogApi])");
    const out = analyzeDeployables(await tree(source));
    expect(out.backends).toEqual([
      "catalog_web/host/app.ts",
      "api/host/app.ts",
      "catalog_api/host/app.ts",
    ]);
    expect(out.unsupported).toEqual([]);
  });

  it("the shipped Acme boots no Hono backend and lists its one .NET backend", async () => {
    const out = analyzeDeployables(await tree(ACME));
    expect(out.backends).toEqual([]);
    expect(out.unsupported).toEqual([{ slug: "api", platform: "dotnet" }]);
  });

  it("a mixed system boots its only Hono backend and lists the .NET ones", async () => {
    const out = analyzeDeployables(await tree(SHOP));
    expect(out.backends).toEqual(["catalog_web/host/app.ts"]);
    expect(out.unsupported).toEqual([
      { slug: "api", platform: "dotnet" },
      { slug: "catalog_api", platform: "dotnet" },
    ]);
  });
});

describe("analyzeDeployables lists every frontend", () => {
  it("previews each React, Vue, SvelteKit and Angular frontend against the backend its targets: names", async () => {
    const source = `system Shop {
  subdomain Core {
    context Sales has handlers {
      aggregate Item is optimisticallyConcurrent, has crud { title: string }
    }
  }
  subdomain Back {
    context Stock has handlers {
      aggregate Bin is optimisticallyConcurrent, has crud { label: string }
    }
  }
  ui WebApp has scaffold(subdomains: [Core]) { }
  ui ShopApp has scaffold(subdomains: [Back]) { framework: vue }
  ui KioskApp has scaffold(subdomains: [Back]) { framework: svelte }
  ui OpsApp has scaffold(subdomains: [Core]) { framework: angular }
  storage primary { type: postgres }
  resource st { for: Sales, kind: state, use: primary }
  resource bt { for: Stock, kind: state, use: primary }
  api CoreApi has routes(of: Core)
  deployable writer { platform: node, contexts: [Sales], dataSources: [st], port: 3000, serves: CoreApi
}
  api BackApi has routes(of: Back)
  deployable reader { platform: node, contexts: [Stock], dataSources: [bt], port: 3002, serves: BackApi
}
  deployable shopWeb { platform: web design: vuetify, targets: reader, ui: ShopApp, port: 3003 }
  deployable adminWeb { platform: web design: mantine, targets: writer, ui: WebApp, port: 3001 }
  deployable kiosk { platform: web design: shadcnSvelte, targets: reader, ui: KioskApp, port: 3004 }
  deployable ops { platform: web design: angularMaterial, targets: writer, ui: OpsApp, port: 3005 }
}`;
    const out = analyzeDeployables(await tree(source));
    expect(out.frontends).toEqual([
      {
        slug: "admin_web",
        entry: "admin_web/src/main.tsx",
        framework: "react",
        apiTarget: "writer",
      },
      { slug: "kiosk", entry: "kiosk/src/app.html", framework: "svelte", apiTarget: "reader" },
      { slug: "ops", entry: "ops/src/main.ts", framework: "angular", apiTarget: "writer" },
      { slug: "shop_web", entry: "shop_web/src/main.ts", framework: "vue", apiTarget: "reader" },
    ]);
    // The first frontend's backend leads the boot order (the console's
    // default target).
    expect(out.backends).toEqual(["writer/host/app.ts", "reader/host/app.ts"]);
    expect(out.unsupported).toEqual([]);
  });
});

describe("frontendApiTarget", () => {
  const compose = [
    "services:",
    "  api:",
    "    build: ./api",
    "  web_app:",
    "    environment:",
    '      VITE_API_PROXY_TARGET: "http://catalog_web:3000"',
    "  other:",
    '      VITE_API_PROXY_TARGET: "http://api:3000"',
  ].join("\n");

  it("reads the proxy target inside the frontend's own service block", () => {
    expect(frontendApiTarget(compose, "web_app")).toBe("catalog_web");
  });

  it("does not read past the frontend's block into the next service", () => {
    expect(frontendApiTarget(compose, "api")).toBeNull();
  });
});

describe("analyzeDeployables names every toolchain the browser does not run", () => {
  it("lists Java, Python, Feliz and Flutter deployables as files-only", async () => {
    const source = `system Shop {
  subdomain Core {
    context Sales has handlers {
      aggregate Item is optimisticallyConcurrent, has crud { title: string }
    }
  }
  subdomain Back {
    context Stock has handlers {
      aggregate Bin is optimisticallyConcurrent, has crud { label: string }
    }
  }
  ui WebApp has scaffold(subdomains: [Core]) { }
  ui BackApp has scaffold(subdomains: [Back]) { }
  storage primary { type: postgres }
  resource st { for: Sales, kind: state, use: primary }
  resource bt { for: Stock, kind: state, use: primary }
  api CoreApi has routes(of: Core)
  deployable jvApi { platform: java, contexts: [Sales], dataSources: [st], port: 3000, serves: CoreApi
}
  api BackApi has routes(of: Back)
  deployable pyApi { platform: python, contexts: [Stock], dataSources: [bt], port: 3002, serves: BackApi
}
  deployable fzWeb { platform: feliz design: corporate, targets: jvApi, ui: WebApp, port: 3001 }
  deployable flWeb { platform: flutter, targets: pyApi, ui: BackApp, port: 3003 }
}`;
    const out = analyzeDeployables(await tree(source));
    expect(out.backends).toEqual([]);
    expect(out.frontends).toEqual([]);
    expect(out.unsupported).toEqual([
      { slug: "fl_web", platform: "flutter" },
      { slug: "fz_web", platform: "feliz" },
      { slug: "jv_api", platform: "java" },
      { slug: "py_api", platform: "python" },
    ]);
  });
});

describe("unsupportedPlatformOf", () => {
  it("finds a multi-word files-only deployable by its declared name (Targets drawer note)", async () => {
    const { unsupported } = analyzeDeployables(await tree(SHOP));
    expect(unsupported.map((d) => d.slug)).toContain("catalog_api");
    expect(unsupportedPlatformOf(unsupported, "catalogApi")).toBe("dotnet");
    expect(unsupportedPlatformOf(unsupported, "api")).toBe("dotnet");
    expect(unsupportedPlatformOf(unsupported, "catalogWeb")).toBeNull();
  });
});
