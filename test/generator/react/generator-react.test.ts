import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model } from "../../../src/language/generated/ast.js";
import { onBackend } from "../../_helpers/backend-system.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { diagText } from "../../_helpers/diagnostics.js";
import { generateSystemFiles, generateSystemFilesFromProject } from "../../_helpers/generate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

const buildFiles = (file: string): Promise<Map<string, string>> =>
  generateSystemFilesFromProject(path.join(repoRoot, file));

/** A Mantine ui of static pages: the shell and the theme module are the pack's own,
 *  and a frozen pack renders no api call. */
const MANTINE_SHELL = (theme = ""): string => `
  system Shell {
    ${theme}
    subdomain M {
      context C has handlers {
        aggregate Thing is optimisticallyConcurrent { name: string }
      }
    }
    api MApi has routes(of: M)
    ui WebApp {
      page Orders { route: "/orders"  body: Heading { "Orders" } }
      page Reports { route: "/reports"  body: Heading { "Reports" } }
    }
    storage loomDb { type: postgres }
    resource cState { for: C, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
    deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
  }
`;

const ACME_THEME = `theme {
      primary: "#3b82f6"
      neutral: "#64748b"
      radius: "md"
      fontFamily: "Inter, system-ui, sans-serif"
    }`;

describe("react generator", () => {
  it("emits a Vite + React + RQ + Zod + shadcn shell for a react deployable", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const keys = [...files.keys()];

    // Project shell.
    expect(keys).toContain("web_app/package.json");
    expect(keys).toContain("web_app/vite.config.ts");
    expect(keys).toContain("web_app/index.html");
    expect(keys).toContain("web_app/Dockerfile");
    expect(keys).toContain("web_app/.dockerignore");
    expect(keys).toContain("web_app/src/main.tsx");
    expect(keys).toContain("web_app/src/App.tsx");
    expect(keys).toContain("web_app/src/api/client.ts");
    expect(keys).toContain("web_app/src/api/config.ts");

    // Deps include the libraries the generator hooks against.
    const pkg = JSON.parse(files.get("web_app/package.json")!);
    expect(pkg.dependencies.react).toBeTruthy();
    expect(pkg.dependencies["@tanstack/react-query"]).toBeTruthy();
    expect(pkg.dependencies["@radix-ui/react-slot"]).toBeTruthy();
    expect(pkg.dependencies.zod).toBeTruthy();
    expect(pkg.dependencies["react-hook-form"]).toBeTruthy();
    expect(pkg.dependencies["@hookform/resolvers"]).toBeTruthy();
    expect(pkg.dependencies["@mantine/core"]).toBeFalsy();
    // `.npmrc` pins `legacy-peer-deps` so `npm install` stays deterministic
    // against `@hookform/resolvers` 5.x's contradictory optional-peer graph.
    expect(files.get("web_app/.npmrc")).toContain("legacy-peer-deps=true");
  });

  it("inherits the target's modules, so pages cover both Catalog and Sales", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const keys = [...files.keys()];
    // From Catalog.
    expect(keys).toContain("web_app/src/api/product.ts");
    expect(keys).toContain("web_app/src/pages/products/list.tsx");
    expect(keys).toContain("web_app/src/pages/products/detail.tsx");
    expect(keys).toContain("web_app/src/pages/products/new.tsx");
    // From Sales (transitively, since `api` includes both modules).
    expect(keys).toContain("web_app/src/api/order.ts");
    expect(keys).toContain("web_app/src/pages/orders/list.tsx");
  });

  it("emits typed React Query hooks per HTTP route", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const orderApi = files.get("web_app/src/api/order.ts")!;
    expect(orderApi).toMatch(/export function useOrderList/);
    expect(orderApi).toMatch(/export function useOrderById/);
    expect(orderApi).toMatch(/export function useCreateOrder/);
    // One hook per public DSL operation.
    expect(orderApi).toMatch(/export function useAddLine/);
    expect(orderApi).toMatch(/export function useConfirmOrder/);
  });

  it("Zod schemas mirror the wire shape — request + response", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const orderApi = files.get("web_app/src/api/order.ts")!;
    expect(orderApi).toMatch(/CreateOrderRequest = z\.object/);
    expect(orderApi).toMatch(/OrderResponse = z\.object/);
    expect(orderApi).toMatch(/customerId: z\.string\(\)/);
    expect(orderApi).toMatch(/lines: z\.array\(OrderLineResponse\)/);
    expect(orderApi).toMatch(/OrderListResponse = z\.array\(OrderResponse\)/);
  });

  it("react-hook-form wires to mutations and surfaces notifications", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const newOrder = files.get("web_app/src/pages/orders/new.tsx")!;
    expect(newOrder).toMatch(/from "react-hook-form"/);
    expect(newOrder).toMatch(/from "(\.\.\/)+lib\/zod-resolver"/);
    expect(newOrder).toMatch(/zodResolver\(CreateOrderRequest\)/);
    expect(newOrder).toMatch(/sonnerToast\.success\(/);
    expect(newOrder).toMatch(/useCreateOrder/);
    // One form library, and no `as never` cast.
    expect(newOrder).not.toMatch(/@mantine\//);
    expect(newOrder).not.toMatch(/as never/);
  });

  it("datetime fields use native input at minute precision (datetime-local without step)", async () => {
    // A native control takes Playwright's `.fill()`; a picker rendered as a button
    // does not.
    //
    // A `<input type="datetime-local">` with no `step` is
    // MINUTE-precision: Chromium rejects a value carrying seconds
    // (`YYYY-MM-DDTHH:mm:ss`) as "Malformed value", so the page object
    // must fill 16 chars (`YYYY-MM-DDTHH:mm`), NOT 19.
    const files = await buildFiles("examples/acme.ddd");
    const newOrder = files.get("web_app/src/pages/orders/new.tsx")!;
    expect(newOrder).toMatch(
      /<FormLabel>\{ t\("Orders\.Order\.field\.placedAt", "Placed At"\) \}<\/FormLabel>\s*<FormControl>\s*<DateTimeInput data-testid="orders-new-input-placedAt"/,
    );
    const dateTimeInput = files.get("web_app/src/components/ui/datetime-input.tsx")!;
    expect(dateTimeInput).toMatch(/type="datetime-local"/);
    expect(dateTimeInput).not.toMatch(/step=/);
    const orderPo = files.get("web_app/e2e/pages/order.ts")!;
    // Page object fills minute precision (the input's accepted format).
    expect(orderPo).toMatch(/\.slice\(0, 16\)/);
    expect(orderPo).not.toMatch(/\.slice\(0, 19\)/);
    expect(orderPo).not.toMatch(/formatPickerValue/);
    expect(files.get("web_app/e2e/pages/_helpers.ts")).toBeFalsy();
  });

  it("page object clicks the testid'd option for X id params", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const orderPo = files.get("web_app/e2e/pages/order.ts")!;
    expect(orderPo).toMatch(
      /getByTestId\(`orders-op-addLine-input-productId-option-\$\{input\.productId!\}`\)/,
    );
    // Old `.fill()` against the input is gone for X id fields.
    expect(orderPo).not.toMatch(/getByTestId\("orders-op-addLine-input-productId"\)\.fill/);
  });

  it("bakes the relative /api base and proxies it to the target port in dev", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const config = files.get("web_app/src/api/config.params.ts")!;
    // Same-origin relative base; docker-compose overrides via env, and
    // `vite dev` proxies it to the backend (so no CORS in local dev).
    expect(config).toMatch(/"\/api"/);
    // `webApp` targets `api` on port 8080 — the proxy points there, but the
    // target is env-overridable (VITE_API_PROXY_TARGET) so `vite preview` in
    // compose can retarget the backend SERVICE.  BOTH `server` (vite dev) and
    // `preview` (the compose runtime) proxy `/api` — preview is the one that
    // was previously missing, breaking same-origin under docker compose.
    const vite = files.get("web_app/vite.config.ts")!;
    expect(vite).toContain('VITE_API_PROXY_TARGET ?? "http://localhost:8080"');
    expect(vite.match(/proxy: \{ "\/api":/g)?.length).toBe(2);
    expect(vite).toMatch(/server: \{.*proxy:/);
    expect(vite).toMatch(/preview: \{.*proxy:/);
  });

  it("value-object fieldsets render as tinted grouped sub-forms", async () => {
    const files = await buildFiles("examples/acme.ddd");
    // Product.unitPrice is a Money value object — `new` form wraps
    // its inputs in one bordered, tinted group under the field's label.
    const productNew = files.get("web_app/src/pages/products/new.tsx")!;
    expect(productNew).toMatch(
      /<div data-testid="products-new-input-price" className="[^"]*rounded-lg border bg-muted\/30[^"]*">\s*<p className="[^"]*">\{ t\("Products\.Product\.field\.price", "Price"\) \}<\/p>/,
    );
    // The component inputs render inside the group.
    expect(productNew).toMatch(
      /products-new-input-price"[\s\S]*data-testid="products-new-input-price-amount"[\s\S]*data-testid="products-new-input-price-currency"/,
    );
  });

  it("emits Playwright page-object classes per aggregate under e2e/pages/", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const orderPo = files.get("web_app/e2e/pages/order.ts")!;
    expect(orderPo).toMatch(/from "@playwright\/test"/);
    expect(orderPo).toMatch(/export class OrderListPage/);
    expect(orderPo).toMatch(/export class OrderNewPage/);
    expect(orderPo).toMatch(/export class OrderDetailPage/);
    // Typed input contract.
    expect(orderPo).toMatch(/Partial<CreateOrderRequest>/);
    expect(orderPo).toMatch(/AddLineRequest/);
    // One method per public op.
    expect(orderPo).toMatch(/async addLine\(input: AddLineRequest\)/);
    expect(orderPo).toMatch(/async confirm\(\): Promise<this>/);
    // Locator helper for the contained collection's rows (assert via
    // toHaveCount).
    expect(orderPo).toMatch(/linesRows\(\): Locator/);
    // Field accessor returns a Locator (web-first assertions), typed off
    // the response shape.
    expect(orderPo).toMatch(/field<K extends keyof OrderResponse>\(name: K\): Locator/);
  });

  it("emits playwright.config.ts and a smoke spec under e2e/", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const config = files.get("web_app/e2e/playwright.config.ts")!;
    expect(config).toMatch(/E2E_BASE_URL/);
    expect(config).toMatch(/http:\/\/localhost:3001/);
    const smoke = files.get("web_app/e2e/smoke.spec.ts")!;
    // Smoke navigates by ROUTE per param-less page (no page-object imports
    // — those broke on uis with custom/partial pages, see smokeSpec).
    expect(smoke).toMatch(/OrderList loads/);
    expect(smoke).toMatch(/ProductList loads/);
    expect(smoke).toMatch(/await page\.goto\("\/orders"\)/);
    expect(smoke).toMatch(/await page\.goto\("\/products"\)/);
    // Parameterised detail pages (`/orders/:id`) are excluded from the smoke.
    expect(smoke).not.toMatch(/:id/);
    // No coupling to e2e/pages/* — the old shape imported <Agg>ListPage.
    expect(smoke).not.toMatch(/from "\.\/pages\//);
    // e2e package.json is independent so the runtime image stays slim.
    const e2ePkg = JSON.parse(files.get("web_app/e2e/package.json")!);
    expect(e2ePkg.devDependencies["@playwright/test"]).toBeTruthy();
    const webPkg = JSON.parse(files.get("web_app/package.json")!);
    expect(webPkg.devDependencies["@playwright/test"]).toBeUndefined();
  });

  it("emits a certs/ directory + Dockerfile that copies it (proxy-CA escape hatch)", async () => {
    const files = await buildFiles("examples/acme.ddd");
    expect(files.has("web_app/certs/.gitkeep")).toBe(true);
    expect(files.has("api/certs/.gitkeep")).toBe(true);
    const reactDocker = files.get("web_app/Dockerfile")!;
    expect(reactDocker).toMatch(/COPY certs\//);
    const dotnetDocker = files.get("api/Dockerfile")!;
    expect(dotnetDocker).toMatch(/COPY certs\//);
    // acme's one backend, re-targeted at Hono.
    const acme = readFileSync(path.join(repoRoot, "examples/acme.ddd"), "utf8");
    const honoFiles = await generateSystemFiles(onBackend(acme, "api", "node"));
    expect(honoFiles.has("api/certs/.gitkeep")).toBe(true);
    const honoDocker = honoFiles.get("api/Dockerfile")!;
    expect(honoDocker).toMatch(/COPY certs\//);
  });

  it("docker-compose service has VITE_API_BASE_URL and no DB connection", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const compose = files.get("docker-compose.yml")!;
    expect(compose).toMatch(/web_app:\s*\n\s*build: \.\/web_app/);
    expect(compose).toMatch(/VITE_API_BASE_URL/);
    // The webApp section should not declare a DATABASE_URL or
    // ConnectionStrings__Default.
    // Same-origin: compose points the preview proxy at the backend SERVICE
    // (compose-network host, not localhost), so the bundle's relative `/api`
    // reaches it through `vite preview`.  Only the web_app service carries it.
    expect(compose).toMatch(/VITE_API_PROXY_TARGET: "http:\/\/\w[\w-]*:\d+"/);
    const webAppBlock = compose.match(/web_app:[\s\S]*?(?=\n\s*\w[\w_]*:|$)/)![0];
    expect(webAppBlock).not.toMatch(/DATABASE_URL/);
    expect(webAppBlock).not.toMatch(/ConnectionStrings__Default/);
    // No CREATE DATABASE for the frontend.
    const dbInit = files.get("db-init/00-create-databases.sql")!;
    expect(dbInit).not.toMatch(/CREATE DATABASE web_app/);
  });

  describe("app shell and sidebar", () => {
    it("mantine mounts AppShell.Navbar with Burger toggle + NavLinks", async () => {
      const files = await generateSystemFiles(MANTINE_SHELL());
      const app = files.get("web/src/App.tsx")!;
      // AppShell carries a navbar config.
      expect(app).toMatch(
        /navbar=\{\{ width: 240, breakpoint: "sm", collapsed: \{ mobile: !opened \} \}\}/,
      );
      // Burger toggle in header.
      expect(app).toMatch(/<Burger\s+opened=\{opened\}/);
      expect(app).toMatch(/data-testid="nav-burger"/);
      // Sidebar Stack uses Mantine NavLinks (not bare Anchors); the
      // navbar carries an accessible name so the <nav> landmark is
      // distinguishable.  The label is pack chrome, bound through
      // `t("chrome.primaryNav", …)`.
      expect(app).toMatch(
        /<AppShell\.Navbar p="md" aria-label=\{t\("chrome\.primaryNav", "Primary navigation"\)\}>/,
      );
      expect(app).toMatch(/data-testid="nav-sidebar"/);
      expect(app).toMatch(/from "@mantine\/core"[\s\S]*?NavLink/);
      // The error boundary's heading is pack-chrome too — Mantine spells it as a
      // `title=` PROP on <Alert>, so it binds in ATTRIBUTE form.
      expect(app).toContain(
        `<Alert color="red" title={t("chrome.somethingWentWrong", "Something went wrong")}>`,
      );
    });

    // Bypass-blocks skip link + named landmarks.
    it("mantine's App.tsx emits a skip link targeting the <main> landmark", async () => {
      const files = await generateSystemFiles(MANTINE_SHELL());
      const app = files.get("web/src/App.tsx")!;
      // Skip link is present and points at the main-content anchor.  The label
      // is pack chrome, bound through `t("chrome.skipToContent", …)`.
      expect(app).toMatch(
        /<a href="#main-content" className="app-skip-link">\{t\("chrome\.skipToContent", "Skip to content"\)\}<\/a>/,
      );
      // The <main> region carries the matching id (AppShell.Main renders <main>).
      expect(app).toMatch(/<AppShell\.Main id="main-content" style=\{\{ minWidth: 0 \}\}>/);
      // Focus-reveal style for the otherwise-offscreen link.
      expect(app).toMatch(/\.app-skip-link:focus/);
    });

    it("shadcn's frame carries the skip link, the <main> landmark and the nav toggle", async () => {
      const files = await buildFiles("examples/acme.ddd");
      const app = files.get("web_app/src/App.tsx")!;
      expect(app).toContain(`skipLabel={ t("chrome.skipToContent", "Skip to content") }`);
      expect(app).toMatch(
        /<nav aria-label=\{ t\("chrome\.primaryNav", "Primary navigation"\) \} data-testid="nav-sidebar">/,
      );
      const frame = files.get("web_app/src/components/ui/frame.tsx")!;
      expect(frame).toMatch(/<a\s+href="#main-content"\s+className="sr-only focus:not-sr-only/);
      expect(frame).toContain('<main id="main-content"');
      expect(frame).toContain('data-testid="nav-burger"');
      expect(app).toContain(
        `<AlertTitle>{t("chrome.somethingWentWrong", "Something went wrong")}</AlertTitle>`,
      );
    });

    it("sidebar groups pages under their context's name, with active highlighting", async () => {
      const files = await buildFiles("examples/acme.ddd");
      const app = files.get("web_app/src/App.tsx")!;
      // Headings and labels read through their catalog keys.
      // The context `Orders` is named like its aggregate's plural, so the heading shares that key.
      expect(app).toContain(`<NavSection label={<>{t("Orders.Order.name.other", "Orders")}</>}>`);
      // The workflow entries stand under their context's heading.
      expect(app).not.toMatch(/section\.\w+", "(Aggregates|Workflows)"/);
      expect(app).toContain(
        `<NavLink to="/orders" data-testid="nav-orders">{ t("Orders.Order.name.other", "Orders") }</NavLink>`,
      );
      // The index link matches exactly, so /workflows is not marked current on
      // /workflows/<slug>.
      expect(app).toMatch(
        /<NavLink to="\/workflows" exact data-testid="nav-workflows">\{ t\("[\w.]+", "All workflows"\) \}/,
      );
      // The link to the current page is marked, through the router's location.
      const frame = files.get("web_app/src/components/ui/frame.tsx")!;
      expect(frame).toMatch(/const \{ pathname \} = useLocation\(\)/);
      expect(frame).toContain('aria-current={active ? "page" : undefined}');
    });

    it("sidebar omits a section when the deployable has no entries of that kind", async () => {
      // Single aggregate, no workflows.
      const files = await generateSystemFiles(
        `
        system Plain {
          subdomain M {
            context C has handlers {
              aggregate Thing is optimisticallyConcurrent { name: string  derived display: string = name }
            }
          }
          ui WebApp has pages(of: [MApi]), home { }
          storage loomDb { type: postgres }
          resource cState { for: C, kind: state, use: loomDb }
          api MApi has routes(of: M)
          deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi
}
          deployable web { platform: web design: shadcn, targets: api, ui: WebApp { MApi: api }, port: 3001 }
        }
      `,
      );
      const app = files.get("web/src/App.tsx")!;
      expect(app).toMatch(
        /<NavSection label=\{<>\{t\("WebApp\.frame\.navSection\.\w+", "C"\)\}<\/>\}>/,
      );
      // No workflows section emitted.
      expect(app.match(/<NavSection /g)).toHaveLength(1);
      expect(app).not.toMatch(/data-testid="nav-workflows"/);
    });
  });

  it("App.tsx wraps Routes in an error boundary and registers a 404 catch-all", async () => {
    const files = await buildFiles("examples/acme.ddd");
    const app = files.get("web_app/src/App.tsx")!;
    // Class component error boundary at the App level.
    expect(app).toMatch(/class AppErrorBoundary extends React\.Component/);
    expect(app).toMatch(/static getDerivedStateFromError/);
    expect(app).toMatch(/<AppErrorBoundary>/);
    // 404 catch-all route after every aggregate route.
    expect(app).toMatch(/function NotFound\(\) \{/);
    expect(app).toMatch(/<Route path="\*" element=\{ <NotFound \/> \} \/>/);
  });

  describe("explicit page routing", () => {
    // Inline DSL mirrors `examples/acme.ddd`'s minimum shape — one
    // module + api + ui + react deployable + hono deployable — so
    // the react generator runs end-to-end.  Each test adds one
    // explicit page under test.
    const buildSrc = (page: string): string =>
      bindUiApis(`
        system Acme {
          subdomain Sales {
            context S has handlers {
              aggregate Order { name: string }
            }
          }
          api SalesApi has routes(of: Sales)
          ui WebApp has pages(of: [SalesApi]), home {
            ${page}
          }
          storage primarySql { type: postgres }
          resource sState { for: S, kind: state, use: primarySql }
          deployable api {
            platform: node
            contexts: [S] dataSources: [sState]
            serves: SalesApi
            port: 3001
          }
          deployable web_app {
            platform: web
            design: shadcn
            targets: api
            ui: WebApp
            port: 5173
          }
        }
      `);

    it("emits the AppShell layout-route with a lazy outlet inside the error boundary", async () => {
      const { generateSystemFiles } = await import("../../_helpers/index.js");
      const files = await generateSystemFiles(
        buildSrc(`page Kiosk {
              route: "/kiosk"
              body: Heading { "Kiosk" }
            }`),
      );
      const app = files.get("web_app/src/App.tsx")!;
      expect(app).toBeDefined();
      // Layout route extracted; Outlet is the slot.
      expect(app).toMatch(/function AppShellLayout\(\)/);
      // The outlet's lazy page renders behind a Suspense inside the boundary.
      expect(app).toMatch(
        /<AppErrorBoundary>\s*<React\.Suspense fallback=\{ <RouteLoading \/> \}>\s*<Outlet \/>\s*<\/React\.Suspense>\s*<\/AppErrorBoundary>/,
      );
    });

    it("an explicit page mounts inside the AppShell layout-route alongside scaffold routes", async () => {
      const { generateSystemFiles } = await import("../../_helpers/index.js");
      const files = await generateSystemFiles(
        buildSrc(`page Console {
              route: "/console"
              body: Heading { "Console" }
            }`),
      );
      const app = files.get("web_app/src/App.tsx")!;
      expect(app).toBeDefined();
      // Inside the layout-route block (AppShellLayout's <Route>).
      const layoutBlock = app.split("<Route element={<AppShellLayout />}>")[1] ?? "";
      expect(layoutBlock).toMatch(/<Route path="\/console" element=\{<Console \/>\} \/>/);
    });
  });

  describe("design tokens (theme block)", () => {
    it("shadcn projects the theme into globals.css and the token module", async () => {
      const files = await buildFiles("examples/acme.ddd");
      const theme = files.get("web_app/src/theme.ts")!;
      // 10-shade ramps anchored at index 6, where the declared color lands.
      expect(theme).toMatch(/"#3b82f6",\s*\n\s*"#0a56d3",/);
      expect(theme).toMatch(/radius: "md"/);
      expect(theme).toMatch(/fontFamily: "Inter, system-ui, sans-serif"/);
      // The components read the brand through `--primary` ("#3b82f6" in HSL).
      const css = files.get("web_app/src/globals.css")!;
      expect(css).toMatch(/--primary: 217 91% 60%;/);
    });

    it("mantine emits src/theme.ts with shade ramps + wires MantineProvider when theme is declared", async () => {
      const files = await generateSystemFiles(MANTINE_SHELL(ACME_THEME));
      const theme = files.get("web/src/theme.ts")!;
      // 10-shade arrays for each declared color, anchored at index 6.
      expect(theme).toMatch(/const brand: MantineColorsTuple = \[/);
      expect(theme).toMatch(/const neutral: MantineColorsTuple = \[/);
      // The user's primary "#3b82f6" lands at index 6 (the shade
      // Mantine uses for filled primary buttons).  The shade
      // generator is deterministic — pin the exact match.
      expect(theme).toMatch(/"#3b82f6",\s*\n\s*"#0a56d3",/);
      // createTheme config registers the brand + gray, sets
      // primaryColor + defaultRadius + fontFamily.
      expect(theme).toMatch(/primaryColor: "brand"/);
      expect(theme).toMatch(/colors: \{\s*brand,\s*gray: neutral,?\s*\}/);
      expect(theme).toMatch(/defaultRadius: "md"/);
      expect(theme).toMatch(/fontFamily: "Inter, system-ui, sans-serif"/);
      expect(theme).toMatch(/headings: \{[\s\S]*?fontFamily: "Inter, system-ui, sans-serif"/);

      // main.tsx imports the theme + passes it to MantineProvider.
      const main = files.get("web/src/main.tsx")!;
      expect(main).toMatch(/import \{ theme \} from "\.\/theme"/);
      expect(main).toMatch(/<MantineProvider theme=\{theme\}/);
    });

    it("mantine emits a default theme.ts even when the system declares no theme block", async () => {
      const files = await generateSystemFiles(MANTINE_SHELL());
      // Every generated React app ships with a baseline theme so it
      // looks like a coherent product rather than untouched Mantine
      // defaults.  When the DSL declares no `theme {}`, we fall back
      // to an indigo / system-font / md-radius preset: no web font unless
      // the theme names one.
      const theme = files.get("web/src/theme.ts")!;
      expect(theme).toBeDefined();
      expect(theme).toMatch(/primaryColor: "brand"/);
      expect(theme).toMatch(/defaultRadius: "md"/);
      expect(theme).toMatch(/fontFamily: "system-ui, /);
      expect(theme).not.toMatch(/Inter/);
      // main.tsx always wires the theme — provider gets `theme={theme}`.
      const main = files.get("web/src/main.tsx")!;
      expect(main).toMatch(/from "\.\/theme"/);
      expect(main).toMatch(/<MantineProvider theme=\{theme\}/);
    });

    it("validator rejects unknown theme property names", async () => {
      const services = createDddServices(NodeFileSystem);
      const { parseHelper } = await import("../../_helpers/versioned.js");
      const helper = parseHelper(services.Ddd);
      const doc = await helper(
        `
        system Bad {
          theme {
            primary: "#ff0000"
            wholeKitchenSink: "#00ff00"
          }
        }
      `,
        { validation: true },
      );
      const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
      expect(
        errors.some((e) => /unknown theme property 'wholeKitchenSink'/.test(diagText(e))),
      ).toBe(true);
    });

    it("validator rejects duplicate theme property names", async () => {
      const services = createDddServices(NodeFileSystem);
      const { parseHelper } = await import("../../_helpers/versioned.js");
      const helper = parseHelper(services.Ddd);
      const doc = await helper(
        `
        system Bad {
          theme {
            primary: "#ff0000"
            primary: "#00ff00"
          }
        }
      `,
        { validation: true },
      );
      const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
      expect(errors.some((e) => /declared more than once/.test(diagText(e)))).toBe(true);
    });

    it("validator rejects non-hex color values", async () => {
      const services = createDddServices(NodeFileSystem);
      const { parseHelper } = await import("../../_helpers/versioned.js");
      const helper = parseHelper(services.Ddd);
      const doc = await helper(
        `
        system Bad {
          theme {
            primary: "blue"
          }
        }
      `,
        { validation: true },
      );
      const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
      expect(errors.some((e) => /must be a CSS hex color/.test(diagText(e)))).toBe(true);
    });

    it("validator rejects radius values outside the enum", async () => {
      const services = createDddServices(NodeFileSystem);
      const { parseHelper } = await import("../../_helpers/versioned.js");
      const helper = parseHelper(services.Ddd);
      const doc = await helper(
        `
        system Bad {
          theme {
            radius: "huge"
          }
        }
      `,
        { validation: true },
      );
      const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
      expect(
        errors.some((e) => /must be one of none \| sm \| md \| lg \| xl/.test(diagText(e))),
      ).toBe(true);
    });

    it("validator rejects more than one theme block per system", async () => {
      const services = createDddServices(NodeFileSystem);
      const { parseHelper } = await import("../../_helpers/versioned.js");
      const helper = parseHelper(services.Ddd);
      const doc = await helper(
        `
        system Bad {
          theme { primary: "#ff0000" }
          theme { primary: "#00ff00" }
        }
      `,
        { validation: true },
      );
      const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
      expect(errors.some((e) => /more than one 'theme \{ \.\.\. \}' block/.test(diagText(e)))).toBe(
        true,
      );
    });
  });

  describe("workflow form pages", () => {
    it("emits an api/workflows.ts module with one Zod schema + mutation hook per workflow", async () => {
      const files = await buildFiles("examples/acme.ddd");
      const api = files.get("web_app/src/api/workflows.ts")!;
      // Per-workflow request schema + inferred type.
      expect(api).toMatch(/export const PlaceOrderRequest = z\.object\(\{/);
      expect(api).toMatch(/customerId: z\.string\(\)/);
      expect(api).toMatch(/productId: z\.string\(\)/);
      expect(api).toMatch(/quantity: formNumber\("int"\)/);
      expect(api).toMatch(/export type PlaceOrderRequest = z\.infer<typeof PlaceOrderRequest>/);
      // Mutation hook posts to the backend's /workflows/<slug> route.
      expect(api).toMatch(/export function usePlaceOrderWorkflow\(\)/);
      expect(api).toMatch(/api\.post\(`\/workflows\/place_order`, input, headers\)/);
    });

    it("emits a per-workflow form page with typed inputs reusing the v4 form helpers", async () => {
      const files = await buildFiles("examples/acme.ddd");
      const page = files.get("web_app/src/pages/workflows/place-order.tsx")!;
      // RHF + zodResolver wiring matches the aggregate-operation pattern.
      expect(page).toMatch(/import \{ useForm \} from "react-hook-form"/);
      expect(page).toMatch(/zodResolver\(PlaceOrderRequest\)/);
      expect(page).toMatch(/usePlaceOrderWorkflow/);
      // String param → Input; X id → Select with target's display field;
      // int → a text input with the numeric keyboard (its text is parsed by
      // the form text rule).
      expect(page).toMatch(
        /<FormLabel>\{ t\("Orders\.placeOrder\.field\.customerId", "Customer Id"\) \}<\/FormLabel>\s*<FormControl>\s*<Input /,
      );
      expect(page).toMatch(
        /<FormLabel>\{ t\("Orders\.placeOrder\.picker\.productId", "Product"\) \}<\/FormLabel>\s*<Select [\s\S]+?products\.data[\s\S]+?option\.display/,
      );
      expect(page).toMatch(
        /<FormLabel>\{ t\("Orders\.placeOrder\.field\.quantity", "Quantity"\) \}<\/FormLabel>\s*<FormControl>\s*<Input\s+type="text"\s+inputMode="numeric"/,
      );
      // useProductsOptions pulled in for the Product id Select.
      expect(page).toMatch(/import \{ useProductOptions \} from "\.\.\/\.\.\/api\/product"/);
      // Submit button + success/error toast.
      expect(page).toMatch(/data-testid="workflow-place_order-submit"/);
      expect(page).toMatch(
        /sonnerToast\.success\(t\("chrome\.completed\.placeOrder", "Place Order completed"\)\)/,
      );
      // After success navigate back to the index.
      expect(page).toMatch(/navigate\("\/workflows"\)/);
    });

    it("App.tsx registers /workflows + /workflows/<slug> routes and sidebar entry", async () => {
      const files = await buildFiles("examples/acme.ddd");
      const app = files.get("web_app/src/App.tsx")!;
      // Index + per-workflow imports.
      expect(app).toMatch(
        /const WorkflowsIndex = pagePerPath\(React\.lazy\(\(\) => import\("\.\/pages\/workflows\/index"\)\)/,
      );
      expect(app).toMatch(
        /const PlaceOrderWorkflowPage = pagePerPath\(React\.lazy\(\(\) => import\("\.\/pages\/workflows\/place-order"\)\)/,
      );
      // Routes — index + per-workflow.
      expect(app).toMatch(/<Route path="\/workflows" element=\{<WorkflowsIndex \/>\} \/>/);
      expect(app).toMatch(
        /<Route path="\/workflows\/place_order" element=\{<PlaceOrderWorkflowPage \/>\} \/>/,
      );
      // Sidebar entry — "All workflows" + one NavLink per workflow.
      expect(app).toMatch(
        /<NavLink to="\/workflows" exact data-testid="nav-workflows">\{ t\("[\w.]+", "All workflows"\) \}/,
      );
      expect(app).toContain(
        `<NavLink to="/workflows/place_order" data-testid="nav-workflow-place_order">{ t("Orders.placeOrder.name.one", "Place Order") }</NavLink>`,
      );
    });
  });

  describe("DSL e2e for ui.workflows.*", () => {
    it("emits a Playwright page object per workflow", async () => {
      const files = await buildFiles("examples/acme.ddd");
      const po = files.get("web_app/e2e/pages/workflows/place-order.ts")!;
      expect(po).toMatch(/export class PlaceOrderWorkflowPage/);
      // Typed `fill` accepting Partial<PlaceOrderRequest>.
      expect(po).toMatch(/async fill\(input: Partial<PlaceOrderRequest>\): Promise<this>/);
      // Drives inputs via the same testid prefix the form page uses.
      expect(po).toMatch(/workflow-place_order-input-customerId/);
      expect(po).toMatch(/workflow-place_order-input-productId/);
      expect(po).toMatch(/workflow-place_order-input-quantity/);
      // Submit waits for navigation back to /workflows.
      expect(po).toMatch(/this\.page\.waitForURL\(\/\\\/workflows\$\/\)/);
      // Convenience `run` wraps goto + fill + submit.
      expect(po).toMatch(/async run\(input: PlaceOrderRequest\): Promise<void>/);
    });

    it("UI spec lowers ui.workflows.<name>(...) to the generated page object's run()", async () => {
      const files = await buildFiles("examples/acme.ddd");
      const ui = files.get("web_app/e2e/Acme.ui.spec.ts")!;
      // Page-object import.
      expect(ui).toMatch(
        /import \{ PlaceOrderWorkflowPage \} from "\.\/pages\/workflows\/place-order"/,
      );
      // The workflow call lowers to `await new <Cap>WorkflowPage(page).run({...})`.
      expect(ui).toMatch(/await new PlaceOrderWorkflowPage\(page\)\.run\(/);
    });

    it("validator rejects ui.workflows.<unknown>", async () => {
      const { parseHelper } = await import("../../_helpers/versioned.js");
      const { lowerModel } = await import("../../../src/ir/lower/lower.js");
      const { enrichLoomModel } = await import("../../../src/ir/enrich/enrichments.js");
      const { validateLoomModel } = await import("../../../src/ir/validate/validate.js");
      const services = createDddServices(NodeFileSystem);
      const helper = parseHelper(services.Ddd);
      const doc = await helper(
        `
        system Demo {
          subdomain M {
            context C has handlers {
              aggregate A is optimisticallyConcurrent { name: string  derived display: string = name }
            }
          }
          ui WebApp has pages(of: [MApi]), home { }
          storage loomDb { type: postgres }
          resource cState { for: C, kind: state, use: loomDb }
          api MApi has routes(of: M)
          deployable api { platform: dotnet, contexts: [C], dataSources: [cState], port: 8080, serves: MApi
}
          deployable web { platform: web design: shadcn, targets: api, ui: WebApp { MApi: api }, port: 3001 }
          test e2e "bad" against web {
            ui.workflows.doesNotExist({})
          }
        }
      `,
        { validation: true },
      );
      const loom = enrichLoomModel(lowerModel(doc.parseResult.value as Model));
      const diags = validateLoomModel(loom);
      expect(
        diags.some(
          (d) =>
            d.severity === "error" &&
            /unknown workflow 'ui\.workflows\.doesNotExist'/.test(d.message),
        ),
      ).toBe(true);
    });
  });

  // -------------------------------------------------------------------
  // wire-boundary validation on the React side.
  // -------------------------------------------------------------------
  describe("invariants on the wire (React Zod refines)", () => {
    it("absorbs single-field VO invariants into idiomatic native chains on <VO>Schema", async () => {
      const files = await buildFiles("test/fixtures/unnamed-rules/acme.ddd");
      const productApi = files.get("web_app/src/api/product.ts")!;
      // acme Cost: invariant amount >= 0 + invariant currency.length == 3
      expect(productApi).toMatch(
        /amount: formNumber\("decimal"\)\.refine\(\(v: any\) => v >= 0, \{ message: "Amount must be at least 0", params: \{ code: "field\.min", values: \{"min":0\} \} \}\)/,
      );
      // A LENGTH bound is a code-point predicate, not zod's code-unit
      // `.length(3)` (RS-31).  The frontend schema carries no `.openapi()`
      // metadata — only the backend routes publish a JSON Schema.
      expect(productApi).toMatch(
        /currency: z\.string\(\)\.refine\(\(v: any\) => \[\.\.\.v\]\.length === 3, \{ message: "Currency must be exactly 3 characters", params: \{ code: "field\.length", values: \{"length":3\} \} \}\)/,
      );
      // No leftover object-level refine on CostSchema.
      const moneyBlock = productApi.match(
        /export const CostSchema = z\.object\(\{[\s\S]*?\n\}\)([^;]*);/,
      )!;
      expect(moneyBlock[1]).toBe("");
    });

    it("absorbs single-field aggregate invariants into native chains on Create<Agg>Request", async () => {
      const files = await buildFiles("test/fixtures/unnamed-rules/acme.ddd");
      const productApi = files.get("web_app/src/api/product.ts")!;
      // acme Product has `invariant sku.length > 0` — recognised as a length
      // bound, which is a CODE-POINT predicate rather than zod's code-unit
      // `.min(1)` (RS-31).
      expect(productApi).toMatch(
        /CreateProductRequest = z\.object\(\{[\s\S]*sku: z\.string\(\)\.refine\(\(v: any\) => \[\.\.\.v\]\.length >= 1, \{ message: "Sku must be at least 1 character", params: \{ code: "field\.min-length", values: \{"min":1\} \} \}\)/,
      );
      const createBlock = productApi.match(
        /export const CreateProductRequest = z\.object\(\{[\s\S]*?\n\}\)([^;]*);/,
      )!;
      // Single-field rule absorbed into chain → no .refine().
      expect(createBlock[1]).toBe("");
    });

    it("absorbs single-field op-precondition into native chain on <Op>Request", async () => {
      const files = await buildFiles("test/fixtures/unnamed-rules/acme.ddd");
      const orderApi = files.get("web_app/src/api/order.ts")!;
      // acme Order.addLine: precondition qty > 0 (int qty).
      expect(orderApi).toMatch(
        /AddLineRequest = z\.object\(\{[\s\S]*qty: formNumber\("int"\)\.refine\(\(v: any\) => v >= 1, \{ message: "Qty must be at least 1", params: \{ code: "field\.min", values: \{"min":1\} \} \}\)/,
      );
    });

    it("excludes invariants referencing aggregate state (containment / helper-fn / state) from wire schemas", async () => {
      const files = await buildFiles("test/fixtures/unnamed-rules/acme.ddd");
      const orderApi = files.get("web_app/src/api/order.ts")!;
      // CreateOrderRequest carries customerId + status + placedAt.
      // Order.invariants reference `lines.count` (containment, not in body).
      // The classifier correctly skips it; schema has no .refine().
      const createBlock = orderApi.match(
        /export const CreateOrderRequest = z\.object\(\{[\s\S]*?\n\}\)([^;]*);/,
      )!;
      expect(createBlock[1]).toBe("");
      // ConfirmRequest is empty: `isMutable()` + `lines.count > 0`
      // are both non-translatable → no params, no refines.
      expect(orderApi).toMatch(/export const ConfirmOrderRequest = z\.object\(\{\s*\}\);/);
    });

    it("RHF still binds zodResolver to the refined CreateProductRequest schema", async () => {
      const files = await buildFiles("test/fixtures/unnamed-rules/acme.ddd");
      const newProduct = files.get("web_app/src/pages/products/new.tsx")!;
      // Existing contract — refines compose into the same
      // schema name, so the form keeps working.
      expect(newProduct).toMatch(/zodResolver\(CreateProductRequest\)/);
    });
  });

  // -------------------------------------------------------------------
  // DSL extensions on the React side.
  // -------------------------------------------------------------------
  describe("DSL extensions", () => {
    it("absorbs `string.matches(literal)` as a `field.pattern` refine on the field", async () => {
      const files = await generateSystemFiles(
        `
          system Acme {
            subdomain M {
              context Auth has handlers {
                aggregate User is optimisticallyConcurrent, has crud {
                  email: string
                  derived display: string = email
                  invariant email.matches("^[^@]+@.+$")
                }
              }
            }
            ui WebApp has pages(of: [MApi]), home { }
            storage loomDb { type: postgres }
            resource authState { for: Auth, kind: state, use: loomDb }
            api MApi has routes(of: M)
            deployable api { platform: dotnet, contexts: [Auth], dataSources: [authState], port: 8080, serves: MApi
}
            deployable web { platform: web design: shadcn, targets: api, ui: WebApp { MApi: api }, port: 3001 }
          }
        `,
      );
      const userApi = files.get("web/src/api/user.ts")!;
      expect(userApi).toMatch(
        /email: z\.string\(\)\.refine\(\(v: any\) => \/\^\[\^@\]\+@\.\+\$\/\.test\(v\), \{ message: "Email is not in the expected format", params: \{ code: "field\.pattern" \} \}\)/,
      );
    });

    it("mirrors create wire constraints onto the client Update<Agg>Request schema (SYS-1)", async () => {
      const files = await generateSystemFiles(
        `
          system Acme {
            subdomain M {
              context Auth has handlers {
                aggregate User is optimisticallyConcurrent, has crud {
                  email: string
                  derived display: string = email
                  invariant email.matches("^[^@]+@.+$")
                }
              }
            }
            ui WebApp has pages(of: [MApi]), home { }
            storage loomDb { type: postgres }
            resource authState { for: Auth, kind: state, use: loomDb }
            api MApi has routes(of: M)
            deployable api { platform: dotnet, contexts: [Auth], dataSources: [authState], port: 8080, serves: MApi
}
            deployable web { platform: web design: shadcn, targets: api, ui: WebApp { MApi: api }, port: 3001 }
          }
        `,
      );
      const userApi = files.get("web/src/api/user.ts")!;
      // M-T6.8/SYS-1: the client Update<Agg>Request schema mirrors the create
      // schema's wire constraint, so the update form validates as strictly as
      // create (create-path already emitted it — this closes the same gap here).
      const updateBlock = userApi.slice(userApi.indexOf("export const UpdateUserRequest"));
      expect(userApi).toContain("export const UpdateUserRequest");
      expect(updateBlock).toMatch(
        /email: z\.string\(\)\.refine\(\(v: any\) => \/\^\[\^@\]\+@\.\+\$\/\.test\(v\), \{ message: "Email is not in the expected format", params: \{ code: "field\.pattern" \} \}\)/,
      );
    });

    it("desugars `field: T check <expr>` to an invariant on the parent", async () => {
      const files = await generateSystemFiles(
        `
          system Acme {
            subdomain M {
              context Catalog has handlers {
                aggregate Product is optimisticallyConcurrent, has crud {
                  sku:  string check sku.length >= 1 && sku.length <= 32
                  derived display: string = sku
                  name: string check name.length <= 120
                }
              }
            }
            ui WebApp has pages(of: [MApi]), home { }
            storage loomDb { type: postgres }
            resource catalogState { for: Catalog, kind: state, use: loomDb }
            api MApi has routes(of: M)
            deployable api { platform: dotnet, contexts: [Catalog], dataSources: [catalogState], port: 8080, serves: MApi
}
            deployable web { platform: web design: shadcn, targets: api, ui: WebApp { MApi: api }, port: 3001 }
          }
        `,
      );
      const productApi = files.get("web/src/api/product.ts")!;
      // Both checks are absorbed into the field's chain — as CODE-POINT
      // predicates, not zod's code-unit `.min`/`.max` (RS-31).  The `>= 1 &&
      // <= 32` pair (the `len-range` shape) is one refine per side, each under
      // its own code, both with the range's one sentence.
      expect(productApi).toMatch(
        /sku: z\.string\(\)\.refine\(\(v: any\) => \[\.\.\.v\]\.length >= 1, \{ message: "Sku must be 1 to 32 characters", params: \{ code: "field\.min-length", values: \{"min":1\} \} \}\)\.refine\(\(v: any\) => \[\.\.\.v\]\.length <= 32, \{ message: "Sku must be 1 to 32 characters", params: \{ code: "field\.max-length", values: \{"max":32\} \} \}\)/,
      );
      expect(productApi).toMatch(
        /name: z\.string\(\)\.refine\(\(v: any\) => \[\.\.\.v\]\.length <= 120, \{ message: "Name must be at most 120 characters", params: \{ code: "field\.max-length", values: \{"max":120\} \} \}\)/,
      );
    });

    it("`private invariant` is skipped from wire schemas (server-only)", async () => {
      const files = await generateSystemFiles(
        `
          system Acme {
            subdomain M {
              context Acct has handlers {
                aggregate User is optimisticallyConcurrent, has crud {
                  username: string
                  derived display: string = username
                  private invariant username.length >= 3
                }
              }
            }
            ui WebApp has pages(of: [MApi]), home { }
            storage loomDb { type: postgres }
            resource acctState { for: Acct, kind: state, use: loomDb }
            api MApi has routes(of: M)
            deployable api { platform: dotnet, contexts: [Acct], dataSources: [acctState], port: 8080, serves: MApi
}
            deployable web { platform: web design: shadcn, targets: api, ui: WebApp { MApi: api }, port: 3001 }
          }
        `,
      );
      const userApi = files.get("web/src/api/user.ts")!;
      // The private invariant must NOT contribute a min(3) chain or a refine.
      expect(userApi).toMatch(
        /CreateUserRequest = z\.object\(\{\s*username: z\.string\(\),\s*\}\);/,
      );
      expect(userApi).not.toMatch(/\.min\(3\)/);
      expect(userApi).not.toMatch(/\.refine\(/);
    });
  });
});
