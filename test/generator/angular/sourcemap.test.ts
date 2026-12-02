import { describe, expect, it } from "vitest";
import type { OriginRef } from "../../../src/ir/types/origin.js";
import { generateSystemFiles } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// Angular frontend recording bracket (M8, source-map-debug-kickoff.md).
// Mirrors the react/vue/svelte generator sourcemap tests: a scaffolded page
// must land in `debug/sourcemap.json` under the deployable slug with the
// disambiguated `${ui.name}.<area>.<page>` construct id and a macro origin.
// Angular has no per-component emission today (see `GenerateAngularOptions
// .sourcemap`'s doc comment in src/generator/angular/from-contract.ts), so this test
// covers only the page loop.
// ---------------------------------------------------------------------------

const SOURCE = `
  system Shop {
    subdomain Sales {
      context Orders {
        aggregate Widget {
          name: string
        }
        repository Widgets for Widget { }
      }
    }
    storage primary { type: postgres }
    resource ordersState { for: Orders, kind: state, use: primary }
    api SalesApi from Sales
    ui WebApp with scaffold(subdomains: [Sales]) { framework: angular }
    deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
    deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
  }
`;

describe("angular generator — sourcemap recording", () => {
  it("records the scaffolded list page under the deployable slug with a macro origin", async () => {
    const files = await generateSystemFiles(SOURCE, { sourcemap: true });
    const raw = files.get("debug/sourcemap.json")!;
    const map = JSON.parse(raw) as {
      files: Record<string, { construct?: string; origin: OriginRef }[]>;
    };

    const path = "web/src/app/pages/widget-list.component.ts";
    const regions = map.files[path];
    expect(regions, `no region recorded for ${path}`).toBeDefined();
    expect(regions!.length).toBeGreaterThan(0);
    const region = regions![0]!;
    expect(region.construct).toBe("WebApp.widgets.List");
    expect(region.origin.kind).toBe("macro");
  });

  it("off by default — no sourcemap artifact, page content unaffected", async () => {
    const files = await generateSystemFiles(SOURCE);
    expect(files.has("debug/sourcemap.json")).toBe(false);
    expect(files.has("web/src/app/pages/widget-list.component.ts")).toBe(true);
  });
});
