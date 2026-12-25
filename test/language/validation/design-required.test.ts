// `design:` is required, with no default, on every deployable that renders a
// ui (loom.design-required).  Generators never pick a pack either, and the
// target facts carry no pack name to fall back to.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { requireDesign } from "../../../src/generator/_packs/require-design.js";
import { TARGET_FACTS } from "../../../src/platform/target-facts.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { parseString } from "../../_helpers/parse.js";

const src = (deployables: string, uiFramework = "") =>
  bindUiApis(`
system S {
  subdomain Sales { context Orders has handlers { aggregate Order { total: int } } }
  api SalesApi has routes(of: Sales)
  ui Web has pages(of: [SalesApi]), home {${uiFramework ? ` framework: ${uiFramework}` : ""} }
  storage primary { type: postgres }
  resource st { for: Orders, kind: state, use: primary }
  ${deployables}
}`);

async function required(source: string) {
  const { diagnostics } = await parseString(source);
  return diagnostics.filter((d) => d.code === "loom.design-required");
}

const API =
  "deployable api { platform: node contexts: [Orders] dataSources: [st] port: 3000  serves: none }";

describe("loom.design-required", () => {
  it.each([
    ["react", "web", ""],
    ["vue", "web", "vue"],
    ["svelte", "web", "svelte"],
    ["angular", "web", "angular"],
    ["feliz", "feliz", "feliz"],
  ])("a %s frontend without design: is refused", async (_n, platform, fw) => {
    const d = await required(
      src(`${API} deployable web { platform: ${platform} targets: api ui: Web port: 3001 }`, fw),
    );
    expect(d).toHaveLength(1);
    expect(d[0].message).toContain("'web'");
  });

  it("lists the packs valid for the framework", async () => {
    const d = await required(
      src(`${API} deployable web { platform: web targets: api ui: Web port: 3001 }`),
    );
    expect(d[0].message).toContain("mantine");
    expect(d[0].message).not.toContain("vuetify");
  });

  it("refuses an elixir host and a backend embedding a ui", async () => {
    const lv = await required(
      src(
        "deployable app { platform: elixir contexts: [Orders] dataSources: [st] ui: Web port: 4000  serves: none }",
        "phoenixLiveView",
      ),
    );
    expect(lv).toHaveLength(1);
    const dn = await required(
      src(
        "deployable app { platform: dotnet contexts: [Orders] dataSources: [st] ui: Web port: 8080  serves: none }",
      ),
    );
    expect(dn).toHaveLength(1);
  });

  it("is satisfied by a stated design, and never asked of a deployable that renders no ui", async () => {
    expect(
      await required(
        src(
          `${API} deployable web { platform: web targets: api ui: Web design: shadcn port: 3001 }`,
        ),
      ),
    ).toEqual([]);
    expect(await required(src(API))).toEqual([]);
    expect(
      await required(
        src(
          "deployable app { platform: dotnet contexts: [Orders] dataSources: [st] port: 8080  serves: none }",
        ),
      ),
    ).toEqual([]);
    expect(
      await required(
        src(
          `${API} deployable app2 { platform: flutter targets: api ui: Web port: 3006 }`,
          "flutter",
        ),
      ),
    ).toEqual([]);
  });
});

describe("no fallback pack (census)", () => {
  it("a generator never defaults a missing design", () => {
    expect(() => requireDesign({ deployable: "web" })).toThrow(/loom\.design-required/);
    expect(requireDesign({ deployable: "web", design: "shadcn" })).toBe("mantine@v9");
  });

  it("the target facts name no pack", () => {
    for (const facts of Object.values(TARGET_FACTS)) {
      expect(Object.keys(facts)).not.toContain("defaultDesignPack");
    }
    const text = fs.readFileSync("src/platform/target-facts.ts", "utf8");
    expect(text).not.toMatch(/staticBundlePack|defaultDesignPack/);
  });

  it("no emitter or lowerer picks a pack with `design ?? <pack>`", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith(".ts") && /design\s*\?\?\s*["`A-Z_]/.test(fs.readFileSync(p, "utf8")))
          hits.push(p);
      }
    };
    walk("src");
    expect(hits).toEqual([]);
  });
});
