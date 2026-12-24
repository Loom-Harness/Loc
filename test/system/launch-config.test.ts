import { describe, expect, it } from "vitest";
import { DOTNET_TFM } from "../../src/generator/dotnet/emit/program.js";
import { dotnetFile } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";

// ---------------------------------------------------------------------------
// M26 — `.vscode/launch.json` fan-out across every debuggable backend
// (node/coreclr/java) via `PlatformSurface.debugLaunch()`.
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/dap-node-debug.md is the design record; `src/system/launch-config.ts` is
// the renderer under test indirectly (through `generateSystems`).
// ---------------------------------------------------------------------------

// Deployable names run through `serviceSlug` (camelCase -> snake_case,
// src/system/index.ts) before becoming the output path prefix / launch
// config `cwd`/`program` slug.
const SLUG_FOR: Record<string, string> = {
  node: "hono_api",
  dotnet: "dotnet_api",
  java: "java_api",
};

// A context belongs to exactly one deployable, so each debuggable backend
// hosts its own context (and serves its own subdomain's api).
const THREE_BACKEND_SOURCE = `
system Debug {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent {
        code: string
      }
    }
  }
  subdomain Finance {
    context Billing has handlers {
      aggregate Invoice is optimisticallyConcurrent {
        code: string
      }
    }
  }
  subdomain Logistics {
    context Shipping has handlers {
      aggregate Parcel is optimisticallyConcurrent {
        code: string
      }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  resource billingState { for: Billing, kind: state, use: pg }
  resource shippingState { for: Shipping, kind: state, use: pg }
  api OrdersApi has routes(of: Sales)
  api BillingApi has routes(of: Finance)
  api ShippingApi has routes(of: Logistics)
  deployable honoApi   { platform: node   contexts: [Orders] dataSources: [ordersState] serves: OrdersApi port: 3000 }
  deployable dotnetApi { platform: dotnet contexts: [Billing] dataSources: [billingState] serves: BillingApi port: 8080 }
  deployable javaApi   { platform: java   contexts: [Shipping] dataSources: [shippingState] serves: ShippingApi port: 8081 }
}
`;

const NO_DEBUGGABLE_BACKEND_SOURCE = `
system Debug2 {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent {
        code: string
      }
    }
  }
  subdomain Finance {
    context Billing has handlers {
      aggregate Invoice is optimisticallyConcurrent {
        code: string
      }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  resource billingState { for: Billing, kind: state, use: pg }
  api OrdersApi has routes(of: Sales)
  api BillingApi has routes(of: Finance)
  ui SalesUi has scaffold(subdomains: [Sales], api: [OrdersApi]) { }
  ui FinanceUi has scaffold(subdomains: [Finance], api: [BillingApi]) { }
  deployable pyApi      { platform: python contexts: [Orders] dataSources: [ordersState] serves: OrdersApi port: 8000 }
  deployable phoenixApi { platform: elixir design: coreComponents contexts: [Billing] dataSources: [billingState] ui: FinanceUi { BillingApi: phoenixApi } port: 4000 serves: BillingApi }
  deployable webApp     { platform: web design: mantine targets: pyApi ui: SalesUi { OrdersApi: pyApi } port: 3001 }
}
`;

async function filesFor(
  src: string,
  options: { sourcemap?: boolean } = {},
): Promise<Map<string, string>> {
  return generateSystemFiles(src, options);
}

function findFile(files: Map<string, string>, suffix: string): string {
  {
    const text = dotnetFile(files, suffix);
    if (text !== undefined) return text;
  }
  throw new Error(`no file ending in ${suffix} among:\n${[...files.keys()].join("\n")}`);
}

describe(".vscode/launch.json", () => {
  it("is absent without --sourcemap", async () => {
    const files = await filesFor(THREE_BACKEND_SOURCE);
    expect(files.has(".vscode/launch.json")).toBe(false);
  });

  it("is absent when every deployable's platform has no debugLaunch (python/elixir/frontend)", async () => {
    const files = await filesFor(NO_DEBUGGABLE_BACKEND_SOURCE, { sourcemap: true });
    expect(files.has(".vscode/launch.json")).toBe(false);
  });

  it("emits one configuration per debuggable deployable, in deployable order", async () => {
    const files = await filesFor(THREE_BACKEND_SOURCE, { sourcemap: true });
    const launchJson = JSON.parse(findFile(files, ".vscode/launch.json")) as {
      version: string;
      configurations: Array<Record<string, unknown>>;
    };
    expect(launchJson.version).toBe("0.2.0");
    expect(launchJson.configurations).toHaveLength(3);
    const [nodeCfg, dotnetCfg, javaCfg] = launchJson.configurations;
    expect(nodeCfg!.type).toBe("node");
    expect(nodeCfg!.name).toBe("Debug honoApi (node --enable-source-maps)");
    expect(dotnetCfg!.type).toBe("coreclr");
    expect(dotnetCfg!.name).toBe("Debug dotnetApi (.NET)");
    expect(javaCfg!.type).toBe("java");
    expect(javaCfg!.name).toBe("Debug javaApi (Java)");
  });

  it("node config launches the host entry, host/index.ts", async () => {
    const files = await filesFor(THREE_BACKEND_SOURCE, { sourcemap: true });
    const launchJson = JSON.parse(findFile(files, ".vscode/launch.json")) as {
      configurations: Array<Record<string, unknown>>;
    };
    const nodeCfg = launchJson.configurations[0];
    const slug = SLUG_FOR.node;
    expect(nodeCfg).toEqual({
      type: "node",
      request: "launch",
      name: "Debug honoApi (node --enable-source-maps)",
      program: `\${workspaceFolder}/${slug}/host/index.ts`,
      cwd: `\${workspaceFolder}/${slug}`,
      runtimeArgs: ["--enable-source-maps"],
      outFiles: [`\${workspaceFolder}/${slug}/**/*.ts`],
      resolveSourceMapLocations: [`\${workspaceFolder}/${slug}/**`, "!**/node_modules/**"],
      skipFiles: ["<node_internals>/**"],
      console: "integratedTerminal",
    });
  });

  it("coreclr program path names the SAME assembly the emitted .csproj does", async () => {
    const files = await filesFor(THREE_BACKEND_SOURCE, { sourcemap: true });
    const slug = SLUG_FOR.dotnet;
    // The runnable project is `<slug>/Host/Host.csproj`; read the assembly
    // name off ITS `<AssemblyName>` rather than re-deriving pascal-casing here.
    const csproj = files.get(`${slug}/Host/Host.csproj`);
    expect(csproj, `no Host project under ${slug}/`).toBeDefined();
    const assembly = /<AssemblyName>([^<]+)<\/AssemblyName>/.exec(csproj!)?.[1];
    expect(assembly).toBeDefined();

    const launchJson = JSON.parse(findFile(files, ".vscode/launch.json")) as {
      configurations: Array<Record<string, unknown>>;
    };
    const dotnetCfg = launchJson.configurations[1] as { program: string; cwd: string };
    expect(dotnetCfg.program).toBe(
      `\${workspaceFolder}/${slug}/Host/bin/Debug/${DOTNET_TFM}/${assembly}.dll`,
    );
    expect(dotnetCfg.cwd).toBe(`\${workspaceFolder}/${slug}/Host`);
  });

  it("java mainClass/projectName match the emitted Application.java package + gradle settings artifactId", async () => {
    const files = await filesFor(THREE_BACKEND_SOURCE, { sourcemap: true });
    const slug = SLUG_FOR.java;

    const appPath = [...files.keys()].find(
      (p) => p.startsWith(`${slug}/`) && p.endsWith("Application.java"),
    );
    expect(appPath, `no Application.java under ${slug}/`).toBeDefined();
    const appContent = files.get(appPath!)!;
    const pkgMatch = /^package\s+([\w.]+);/m.exec(appContent);
    expect(pkgMatch, "Application.java has no package declaration").not.toBeNull();
    const pkg = pkgMatch![1];

    const settingsPath = [...files.keys()].find(
      (p) =>
        p.startsWith(`${slug}/`) && /^settings\.gradle(\.kts)?$/.test(p.slice(slug.length + 1)),
    );
    expect(settingsPath, `no settings.gradle(.kts) under ${slug}/`).toBeDefined();
    const settingsContent = files.get(settingsPath!)!;
    const artifactMatch = /rootProject\.name\s*=\s*"([^"]+)"/.exec(settingsContent);
    expect(artifactMatch, "settings.gradle has no rootProject.name").not.toBeNull();
    const artifactId = artifactMatch![1];

    const launchJson = JSON.parse(findFile(files, ".vscode/launch.json")) as {
      configurations: Array<Record<string, unknown>>;
    };
    const javaCfg = launchJson.configurations[2] as {
      mainClass: string;
      projectName: string;
      cwd: string;
    };
    expect(javaCfg.mainClass).toBe(`${pkg}.Application`);
    expect(javaCfg.projectName).toBe(artifactId);
    expect(javaCfg.cwd).toBe(`\${workspaceFolder}/${slug}`);
  });
});
