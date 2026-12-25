// ---------------------------------------------------------------------------
// Java backend — `hosts:` fullstack embed (M-T6.5, D-PHOENIX-SURFACE).
//
// A `platform: java` deployable can `hosts:` a separately-declared
// `ui { }` block (which owns its `framework:`), embedding that
// framework's SPA into the Spring project — the dotnet `hosts:` twin.
// This reuses the exact `ui:` embedded-SPA machinery (`uiName` falls back
// to the first hosted ui in lowering), so the emitted Spring surface is
// identical: controllers under /api/*, SpaWebConfig serving UI_DIR with
// an index.html fallback, the SPA under ClientApp/, and a node spa-build
// Dockerfile stage.  The only per-framework difference is the SPA build
// output dir the Dockerfile copies (Vite `dist/`, SvelteKit `build/`).
//
// Before M-T6.5 a `hosts:` binding on java was rejected by
// `loom.java-fullstack-unsupported`; that gate is now removed (dotnet
// never had it), reaching full hosting parity with dotnet.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

/** A java deployable hosting a `framework:`-owning ui block via `hosts:`. */
function src(framework: "react" | "vue" | "svelte" | "angular" | "feliz", design: string): string {
  return bindUiApis(`system JH {
  subdomain D {
    context Shop has handlers {
      aggregate Product is optimisticallyConcurrent, has crud {
        name: string
        price: money
      }
    }
  }
  api A has routes(of: D)
  ui Store {
    framework: ${framework}
    page Products {
      route: "/products"
      title: "Products"
      body: Stack { Heading { "Products", level: 2 } }
    }
  }
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable jhApp {
    platform: java
    contexts: [Shop]
    dataSources: [st]
    serves: A
    hosts: Store
    port: 8081
    design: ${design}
  }
}
`);
}

describe("java generator — hosts: fullstack embed (M-T6.5)", () => {
  it("no longer rejects a hosts: binding (the java-fullstack gate is removed)", async () => {
    const loom = await buildLoomModel(src("react", "mantine"));
    const errors = validateLoomModel(loom).filter(
      (d) => d.code === "loom.java-fullstack-unsupported",
    );
    expect(errors).toEqual([]);
  });

  it("embeds the hosted react SPA under ClientApp/ targeting /api, without project-root files", async () => {
    const files = await generateSystemFiles(src("react", "mantine"));
    expect(files.has("jh_app/ClientApp/package.json")).toBe(true);
    expect(files.has("jh_app/ClientApp/Dockerfile")).toBe(false);
    const api = [...files.keys()].find((k) => k.startsWith("jh_app/ClientApp/src/api/"));
    expect(api).toBeDefined();
  });
});
