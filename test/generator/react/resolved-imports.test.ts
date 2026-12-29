// A reference to a module the generated app does not hold, or to a name the module
// does not export, stops the generation (`src/generator/react/resolved-imports.ts`).

import { describe, expect, it } from "vitest";
import { assertImportsResolve } from "../../../src/generator/react/resolved-imports.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const files = (page: string): Map<string, string> =>
  new Map([
    ["package.json", '{ "dependencies": { "react": "1", "@scope/kit": "1" } }'],
    ["src/lib/a.ts", "export const one = 1;\nexport type Two = 2;\nexport { x as three };\n"],
    ["src/lib/all.ts", 'export * from "./a";\n'],
    ["src/pages/p.tsx", page],
  ]);

describe("every import of the generated app finds its name", () => {
  it.each([
    'import { one, type Two, three as t } from "../lib/a";',
    'import { anything } from "@/lib/all";',
    'import React, { useState } from "react";\nimport { K } from "@scope/kit/deep";',
  ])("accepts %s", (page) => {
    expect(() => assertImportsResolve(files(page))).not.toThrow();
  });

  it.each([
    ['import { four } from "../lib/a";', "'four'"],
    ['import A from "../lib/a";', "'default'"],
    ['import { one } from "../lib/b";', "'../lib/b'"],
    ['import { z } from "zod";', "'zod'"],
  ])("refuses %s", (page, name) => {
    expect(() => assertImportsResolve(files(page))).toThrow(`src/pages/p.tsx uses ${name}`);
  });
});

describe("names of the model that meet the shell's", () => {
  it("a page gives way to what the shell binds, and a frame imports its component", async () => {
    const out = await generateSystemFiles(`
  system S {
    subdomain M { context Sales has handlers { aggregate Order { code: string } } }
    api SalesApi has routes(of: M)
    ui WebApp {
      component Notice() { body: Text { "note" } }
      frame: Frame { banner: { start: Notice {} } }
      page Outlet { route: "/" body: Text { "home" } }
    }
    storage loomDb { type: postgres }
    resource salesState { for: Sales, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [Sales], dataSources: [salesState], serves: SalesApi, port: 3000 }
    deployable web { platform: web, design: shadcn, targets: api, ui: WebApp, port: 3001 }
  }`);
    const app = out.get("web/src/App.tsx")!;
    expect(app).toContain(
      'const OutletPage = pagePerPath(React.lazy(() => import("./pages/outlet")));',
    );
    expect(app).toContain("element={<OutletPage />}");
    expect(app).toContain('import Notice from "./components/Notice";');
    expect(app).toContain("<Notice />");
  });
});
