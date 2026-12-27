import { describe, expect, it } from "vitest";
import {
  addComponentImports,
  templateComponents,
} from "../../../src/generator/vue/component-imports.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Route-level code splitting on every static-bundle frontend.
//
// A generated SPA must not ship one chunk holding every page: it grows with
// each page the model adds, and vite warns past 500 kB on a three-aggregate
// model.  So every ROUTED PAGE is a lazy module and only the shell (NotFound,
// the synthetic Home on Angular) is eager:
//
//   React    `const X = React.lazy(() => import("./pages/…"))`, the shell's
//            `<Outlet />` inside a `Suspense` whose fallback is the pack's own
//            loader (`data-testid="route-loading"`), plus an outer one for the
//            routes that mount outside the shell.
//   Vue      `component: () => import("./pages/….vue")`
//   Angular  `loadComponent: () => import("./pages/….component").then(…)`
//   Svelte   SvelteKit's filesystem router already splits per `+page.svelte`;
//            pinned here so nothing starts importing pages into one module.
//
// React on shadcn carries the pages `pages(of:)` writes and hand-written ones;
// every other cell carries hand-written static pages, area pages included.
// ---------------------------------------------------------------------------

/** The routed pages of a ui that calls no api: `<Area><Page>` for the area ones. */
const STATIC_PAGES = `
      page Home { route: "/" body: Card { Heading { "Home" } } }
      area Item {
        page List { route: "/items" body: Card { Heading { "Items" } } }
        page New { route: "/items/new" body: Card { Heading { "New item" } } }
        page Detail(id: string) { route: "/items/:id" body: Card { Heading { "Item" } } }
      }
      area Order {
        page List { route: "/orders" body: Card { Heading { "Orders" } } }
        page New { route: "/orders/new" body: Card { Heading { "New order" } } }
        page Detail(id: string) { route: "/orders/:id" body: Card { Heading { "Order" } } }
      }`;

/** `frontend` is `framework: <fw>, design: …`: the framework goes on the ui,
 *  the rest on the `web` deployable. */
const SRC = (frontend: string) => {
  const [, fw, rest] = /^framework: (\w+)(.*)$/.exec(frontend)!;
  const live = /design: "shadcn@/.test(rest);
  return bindUiApis(`
  system S {
    subdomain Shop { context Cart has handlers {
      aggregate Item has crud { name: string  derived display: string = name }
      aggregate Order has crud { code: string  derived display: string = code }
    } }
    api ShopApi has routes(of: Shop)
    ui Web${live ? " has pages(of: [ShopApi]), home" : ""} {
      framework: ${fw}${live ? "" : STATIC_PAGES}
      page Landing { route: "/landing" body: Stack { Heading { "Welcome" } } }
      page Kiosk { route: "/kiosk" body: Heading { "Kiosk" } }
    }
    storage loomDb { type: postgres }
    resource cartState { for: Cart, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [Cart], dataSources: [cartState], serves: ShopApi, port: 3000 }
    deployable web { platform: web${rest}, targets: api, ui: Web, port: 3001 }
  }
`);
};

async function webFiles(frontend: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [p, c] of await generateSystemFiles(SRC(frontend))) {
    if (p.startsWith("web/")) out.set(p.slice("web/".length), c);
  }
  return out;
}

/** Each React pack and the element its own `Loader()` primitive renders. */
const REACT_PACKS: ReadonlyArray<{ pack: string; loader: string }> = [
  { pack: "mantine@v9", loader: "<Loader />" },
  { pack: "mui@v7", loader: "<CircularProgress />" },
  { pack: "chakra@v3", loader: "<Spinner />" },
  { pack: "shadcn@v4", loader: "<Loader2 " },
];

describe("route-level code splitting — React", () => {
  it.each(REACT_PACKS)("$pack: every routed page is React.lazy behind a Suspense", async ({
    pack,
    loader,
  }) => {
    const app = (await webFiles(`framework: react, design: "${pack}"`)).get("src/App.tsx")!;

    // No page module is imported statically — that is what put every page in
    // the entry chunk.
    expect(app).not.toMatch(/^import \w+ from "\.\/pages\//m);

    // Every routed component except the shell's own NotFound is a lazy binding.
    const routed = [...app.matchAll(/element=\{<(\w+) \/>\}/g)]
      .map((m) => m[1]!)
      .filter((c) => c !== "NotFound" && !c.endsWith("Layout") && c !== "RouteLoading");
    expect(routed).toEqual(
      expect.arrayContaining(["ItemList", "ItemDetail", "OrderList", "Landing", "Kiosk"]),
    );
    for (const c of routed) {
      expect(app).toMatch(
        new RegExp(
          `^const ${c} = (?:pagePerPath\\()?React\\.lazy\\(\\(\\) => import\\("\\./pages/`,
          "m",
        ),
      );
    }

    // The shell's outlet sits directly inside a Suspense, and one more wraps
    // <Routes> for the routes that mount outside the shell.
    const outlets = app.match(/<Outlet \/>/g) ?? [];
    expect(outlets).toHaveLength(1);
    expect(
      app.match(/<React\.Suspense fallback=\{ ?<RouteLoading \/> ?\}>\n\s*<Outlet \/>/g),
    ).toHaveLength(1);
    expect(app).toMatch(/<React\.Suspense fallback=\{<RouteLoading \/>\}>\n\s*<Routes>/);

    // The fallback is the pack's own loader, findable by the smoke spec.
    const fallback = app.slice(
      app.indexOf("function RouteLoading()"),
      app.indexOf("function NotFound()"),
    );
    expect(fallback).toContain('data-testid="route-loading"');
    expect(fallback).toContain('role="status"');
    expect(fallback).toContain(loader);
  });
});

describe("route-level code splitting — Vue", () => {
  it.each([
    "vuetify@v3",
    "shadcnVue@v1",
  ])("%s: every page route is a lazy component", async (pack) => {
    const router = (await webFiles(`framework: vue, design: "${pack}"`)).get("src/router.ts")!;
    // Only the shell's NotFound is a static import.
    const staticPages = [...router.matchAll(/^import \w+ from "(\.\/pages\/[^"]+)";$/gm)].map(
      (m) => m[1],
    );
    expect(staticPages).toEqual(["./pages/NotFound.vue"]);
    const lazy = router.match(/component: \(\) => import\("\.\/pages\/[^"]+\.vue"\)/g) ?? [];
    // 2 areas × list/new/detail + Landing + Kiosk + Home.
    expect(lazy.length).toBeGreaterThanOrEqual(9);
    expect(router).not.toMatch(/component: (?!\(\) => import|NotFound|DefaultLayout|\w+Layout)\w+/);
  });
});

// A library registered app-wide lands in the entry chunk whatever the routes
// do, so Vuetify is never registered wholesale: each SFC imports the components
// its own template renders and those ride its lazy chunk.
describe("route-level code splitting — Vuetify components are imported per SFC", () => {
  it("registers no component library in theme.ts", async () => {
    const files = await webFiles(`framework: vue, design: "vuetify@v3"`);
    const theme = files.get("src/theme.ts")!;
    expect(theme).toContain("createVuetify(");
    expect(theme).not.toMatch(/from "vuetify\/(components|directives)"/);
    for (const [p, c] of files) {
      expect(c, `${p} imports the whole component library`).not.toMatch(
        /import \* as \w+ from "vuetify\/(components|directives)"/,
      );
    }
  });

  it("every <v-*> tag an SFC renders is imported by that SFC", async () => {
    const files = await webFiles(`framework: vue, design: "vuetify@v3"`);
    let checked = 0;
    for (const [p, sfc] of files) {
      if (!p.endsWith(".vue")) continue;
      const markup = sfc.slice(sfc.indexOf("<template"), sfc.lastIndexOf("</template>"));
      const rendered = new Set(
        [...markup.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(v-[a-z0-9-]+)[\s/>]/g)].map((m) =>
          m[1]!
            .split("-")
            .map((s) => s[0]!.toUpperCase() + s.slice(1))
            .join(""),
        ),
      );
      const imported = new Set(
        (/import \{ ([^}]+) \} from "vuetify\/components";/.exec(sfc)?.[1] ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
      for (const name of rendered) expect(imported, `${p} renders ${name}`).toContain(name);
      // ... and imports nothing it does not render (the chunk carries no dead weight).
      for (const name of imported) expect(rendered, `${p} imports unused ${name}`).toContain(name);
      if (rendered.size > 0) checked++;
    }
    // The shell + 2 areas × list/new/detail + Landing/Kiosk/Home all render Vuetify.
    expect(checked).toBeGreaterThanOrEqual(8);
  });

  it("leaves a pack without the opt-in (shadcnVue) untouched", async () => {
    const files = await webFiles(`framework: vue, design: "shadcnVue@v1"`);
    for (const [p, c] of files) expect(c, p).not.toContain('from "vuetify/components"');
  });
});

describe("route-level code splitting — Angular", () => {
  it.each([
    "angularMaterial@v1",
    "primeng@v1",
    "spartanNg@v1",
  ])("%s: every page route uses loadComponent", async (pack) => {
    const routes = (await webFiles(`framework: angular, design: "${pack}"`)).get(
      "src/app/app.routes.ts",
    )!;
    expect(routes).not.toMatch(/^import .* from "\.\/pages\//m);
    const lazy =
      routes.match(
        /loadComponent: \(\) => import\("\.\/pages\/[\w-]+\.component"\)\.then\(\(m\) => m\.\w+Component\)/g,
      ) ?? [];
    expect(lazy.length).toBeGreaterThanOrEqual(8);
    // Only the shell's own NotFound (and a synthetic Home) stay eager.
    const eager = [...routes.matchAll(/component: (\w+)/g)].map((m) => m[1]);
    expect(eager.every((c) => c === "NotFoundComponent" || c === "HomeComponent")).toBe(true);
  });
});

describe("route-level code splitting — Svelte", () => {
  it.each([
    "shadcnSvelte@v1",
    "flowbite@v1",
  ])("%s: pages are SvelteKit filesystem routes, never imported into one module", async (pack) => {
    const files = await webFiles(`framework: svelte, design: "${pack}"`);
    const pages = [...files.keys()].filter((p) => /^src\/routes\/.*\+page\.svelte$/.test(p));
    expect(pages.length).toBeGreaterThanOrEqual(8);
    for (const [p, c] of files) {
      expect(c, `${p} imports a +page.svelte`).not.toMatch(/from ["'][^"']*\+page\.svelte["']/);
    }
  });
});

describe("per-SFC component imports — the derivation itself", () => {
  const SPEC = { tagPrefix: "v-", from: "vuetify/components" };

  it("maps kebab tags to export names, skipping comments and non-library tags", () => {
    const sfc = `<script setup lang="ts"></script>
<template>
  <!-- a <v-snackbar> host lives in App.vue -->
  <v-card><v-card-text>hi</v-card-text><div><v-btn /></div><router-link to="/" /></v-card>
</template>`;
    expect(templateComponents(sfc, SPEC)).toEqual(["VBtn", "VCard", "VCardText"]);
  });

  it("opens a <script setup> when the SFC has none; leaves library-free SFCs untouched", () => {
    const files = new Map([
      ["a.vue", "<template><v-alert /></template>\n"],
      ["b.vue", "<template><p>plain</p></template>\n"],
    ]);
    addComponentImports(files, SPEC);
    expect(files.get("a.vue")).toBe(
      '<script setup lang="ts">\nimport { VAlert } from "vuetify/components";\n</script>\n<template><v-alert /></template>\n',
    );
    expect(files.get("b.vue")).toBe("<template><p>plain</p></template>\n");
  });
});
