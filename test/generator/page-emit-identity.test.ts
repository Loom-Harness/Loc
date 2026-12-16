// ---------------------------------------------------------------------------
// PAGE EMIT IDENTITY across the frontends.
//
// One root cause, seven symptoms: page identity was reconstructed BY CONVENTION
// from `page.name` at each consumer — `./pages/${snake(name)}`,
// `${snake(name)}_page.dart`, `e2e/pages/${snake(name)}.ts`, `<Name>Component`,
// the Feliz `Page` DU case, the Phoenix `<Name>Live` module — while lowering had
// already computed the authoritative answer on the IR node (`page.area` →
// `page.emitPath`).  `page.name` is unique only WITHIN one area scope, so every
// one of those sites either diverged from the file the page emitter actually
// wrote, or collided with a same-named page in another area.
//
// No `.ddd` in the repo hand-authored an `area { … }` block (every area came
// from `with scaffold(...)`, which only emits flat single-level ones), so the
// whole family shipped uncovered.  These are the regression pins; the compile
// half lives in the per-PR frontend build gates, which now see a nested area
// through `web/src/examples/dashboard-system.ddd`.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

/** Two custom pages sharing ONE name across two sibling areas — legal `.ddd`
 *  (page uniqueness is per scope, `checkPageScope`), and the shape that broke
 *  Angular, Feliz, Phoenix, Flutter and the Playwright page objects. */
const DUPLICATE_NAME_ACROSS_AREAS = (extraDeployables: string, framework = "") => `
  system AreaProbe {
    subdomain Sales {
      context Orders with scaffoldHandlers {
        aggregate Order { code: string  derived display: string = code }
        repository Orders for Order { }
      }
    }
    api SalesApi with scaffoldApi(of: Sales)
    storage pg { type: postgres }
    resource ordersState { for: Orders, kind: state, use: pg }
    ui WebApp {
      ${framework}
      api Sales: SalesApi
      area Ops {
        page Dashboard {
          route: "/ops/dashboard"
          body: Stack { Heading { "Ops dashboard", level: 1 }, testid: "ops-dashboard" }
        }
      }
      area Finance {
        page Dashboard {
          route: "/finance/dashboard"
          body: Stack { Heading { "Finance dashboard", level: 1 }, testid: "finance-dashboard" }
        }
      }
    }
    deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 8080 }
    ${extraDeployables}
  }
`;

const REACT = `deployable web { platform: web design: mantine, targets: api, ui: WebApp { Sales: api }, port: 3001 }`;
const ANGULAR = `deployable ng { platform: web design: angularMaterial, targets: api, ui: WebApp { Sales: api }, port: 3002 }`;
const SVELTE = `deployable sv { platform: web design: shadcnSvelte, targets: api, ui: WebApp { Sales: api }, port: 3004 }`;
const FLUTTER_WEB = `deployable fl { platform: flutter, targets: api, ui: WebApp { Sales: api }, port: 3005 }`;

// ---------------------------------------------------------------------------
// D1 — React's router import must follow `emitPath`, not `page.name`.
// ---------------------------------------------------------------------------

describe("D1 — React router imports the module the page emitter wrote", () => {
  const NESTED = `
    system Nested {
      subdomain Sales {
        context Orders with scaffoldHandlers {
          aggregate Order { code: string  derived display: string = code }
          repository Orders for Order { }
        }
      }
      api SalesApi with scaffoldApi(of: Sales)
      storage pg { type: postgres }
      resource ordersState { for: Orders, kind: state, use: pg }
      ui WebApp {
        api Sales: SalesApi
        area Ops {
          page Dashboard {
            route: "/dashboard"
            body: Stack { Heading { "Dash", level: 1 }, testid: "dash" }
          }
          area Billing {
            page Invoices {
              route: "/ops/billing/invoices"
              body: Stack { Heading { "Invoices", level: 1 }, testid: "invoices" }
            }
          }
        }
      }
      deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 8080 }
      ${REACT}
    }
  `;

  it("imports one and two levels of area at their real paths", async () => {
    const files = await generateSystemFiles(NESTED);
    const app = files.get("web/src/App.tsx")!;

    // The files the page emitter actually wrote.
    expect(files.has("web/src/pages/ops/dashboard.tsx")).toBe(true);
    expect(files.has("web/src/pages/ops/billing/invoices.tsx")).toBe(true);

    // …and the imports that must resolve against them.  `./pages/dashboard`
    // was the shipped bug: TS2307, an app that does not compile.
    expect(app).toContain('import("./pages/ops/dashboard")');
    expect(app).toContain('import("./pages/ops/billing/invoices")');
    expect(app).not.toContain('import("./pages/dashboard")');
    expect(app).not.toContain('import("./pages/invoices")');
  });

  it("names the imported component exactly as the page module exports it", async () => {
    const files = await generateSystemFiles(NESTED);
    const app = files.get("web/src/App.tsx")!;
    const dash = files.get("web/src/pages/ops/dashboard.tsx")!;
    const invoices = files.get("web/src/pages/ops/billing/invoices.tsx")!;

    expect(dash).toContain("export default function OpsDashboard(");
    expect(invoices).toContain("export default function OpsBillingInvoices(");
    expect(app).toContain('const OpsDashboard = React.lazy(() => import("./pages/ops/dashboard"))');
    expect(app).toContain(
      'const OpsBillingInvoices = React.lazy(() => import("./pages/ops/billing/invoices"))',
    );
  });
});

// ---------------------------------------------------------------------------
// D2 — an area-placed override of a scaffold page must not be orphaned.
// ---------------------------------------------------------------------------

describe("D2 — the App shell imports where the conventional page really landed", () => {
  it("routes an area-placed custom page at its real area path, not a conventional one", async () => {
    // The page carries its OWN name and route, so it competes for no scaffold
    // archetype slot — a `Detail` nested under `area Sales { area Orders }`
    // beside a scaffolded `area Orders` is what `loom.ui-page-slot-collision`
    // refuses ("to add a second page, give it its own name and route"), and an
    // orphan-avoidance test has to run on a system a user can actually build.
    //
    // The subject is unchanged: the shell must import where the page really
    // landed (`./pages/sales/orders/audit`) rather than rebuilding a path by
    // convention from the page name alone.
    const files = await generateSystemFiles(`
      system Override {
        subdomain Sales {
          context Orders with scaffoldHandlers {
            aggregate Order with crudish { code: string  derived display: string = code }
            repository Orders for Order { }
          }
        }
        api SalesApi with scaffoldApi(of: Sales)
        storage pg { type: postgres }
        resource ordersState { for: Orders, kind: state, use: pg }
        ui WebApp with scaffold(aggregates: [Order]) {
          api Sales: SalesApi
          area Sales {
            area Orders {
              page Audit {
                route: "/orders/:id/audit"
                body: Stack { Heading { "My own order audit", level: 1 }, testid: "my-audit" }
              }
            }
          }
        }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 8080 }
        ${REACT}
      }
    `);
    const app = files.get("web/src/App.tsx")!;
    expect(files.has("web/src/pages/sales/orders/audit.tsx")).toBe(true);
    // Importing `./pages/audit` — the path a name-only reconstruction builds —
    // left the authored page a dead file with no tsc error anywhere: the
    // silent failure this pins.
    expect(app).toContain('import("./pages/sales/orders/audit")');
    expect(app).not.toContain('import("./pages/audit")');
  });
});

// ---------------------------------------------------------------------------
// D3 — Flutter: per-aggregate scaffold pages must be distinct.
// ---------------------------------------------------------------------------

describe("D3 — Flutter scaffold pages are per-aggregate, not per-role", () => {
  it("keeps same-named custom pages in different areas apart", async () => {
    const files = await generateSystemFiles(DUPLICATE_NAME_ACROSS_AREAS(FLUTTER_WEB));
    expect(files.has("fl/lib/pages/ops_dashboard_page.dart")).toBe(true);
    expect(files.has("fl/lib/pages/finance_dashboard_page.dart")).toBe(true);
    expect(files.has("fl/lib/pages/dashboard_page.dart")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// D6 — Angular / Feliz duplicate identifiers (the LOUD half).
// ---------------------------------------------------------------------------

describe("D6 — same-named pages across areas do not produce duplicate identifiers", () => {
  it("Angular: one component class + one module per page (TS2300)", async () => {
    const files = await generateSystemFiles(
      DUPLICATE_NAME_ACROSS_AREAS(ANGULAR, "framework: angular"),
    );
    const routes = files.get("ng/src/app/app.routes.ts")!;
    const imports = routes.split("\n").filter((l) => l.startsWith("import {"));
    expect(new Set(imports).size).toBe(imports.length);
    expect(routes).toContain("OpsDashboardComponent");
    expect(routes).toContain("FinanceDashboardComponent");
    expect(files.has("ng/src/app/pages/ops-dashboard.component.ts")).toBe(true);
    expect(files.has("ng/src/app/pages/finance-dashboard.component.ts")).toBe(true);
  });

  it("React: distinct component identifiers", async () => {
    const files = await generateSystemFiles(DUPLICATE_NAME_ACROSS_AREAS(REACT));
    const app = files.get("web/src/App.tsx")!;
    expect(app).toContain('const OpsDashboard = React.lazy(() => import("./pages/ops/dashboard"))');
    expect(app).toContain(
      'const FinanceDashboard = React.lazy(() => import("./pages/finance/dashboard"))',
    );
    const imports = app.split("\n").filter((l) => l.startsWith("import "));
    expect(new Set(imports).size).toBe(imports.length);
  });
});

// ---------------------------------------------------------------------------
// D7 — Playwright page objects: first-wins drop.
// ---------------------------------------------------------------------------

describe("D7 — every custom page gets its own Playwright page object", () => {
  it("React does not drop the second same-named page's object", async () => {
    const files = await generateSystemFiles(DUPLICATE_NAME_ACROSS_AREAS(REACT));
    const objects = [...files.keys()].filter((k) => k.startsWith("web/e2e/pages/"));
    expect(objects).toContain("web/e2e/pages/ops_dashboard.ts");
    expect(objects).toContain("web/e2e/pages/finance_dashboard.ts");
    // The old path — one file, first page wins, second silently dropped while
    // `smoke.spec.ts` (route-keyed) still emitted BOTH tests.
    expect(objects).not.toContain("web/e2e/pages/dashboard.ts");
    // …and each object drives its own route.
    expect(files.get("web/e2e/pages/ops_dashboard.ts")!).toContain("/ops/dashboard");
    expect(files.get("web/e2e/pages/finance_dashboard.ts")!).toContain("/finance/dashboard");
  });

  it("Svelte does not drop the second same-named page's object", async () => {
    const files = await generateSystemFiles(
      DUPLICATE_NAME_ACROSS_AREAS(SVELTE, "framework: svelte"),
    );
    const objects = [...files.keys()].filter((k) => k.startsWith("sv/e2e/pages/"));
    expect(objects).toContain("sv/e2e/pages/ops_dashboard.ts");
    expect(objects).toContain("sv/e2e/pages/finance_dashboard.ts");
    expect(objects).not.toContain("sv/e2e/pages/dashboard.ts");
  });
});

// ---------------------------------------------------------------------------
// The byte-identity guard.  Every fix above changes an identifier ONLY when the
// page carries an `area`; the whole shipped corpus is area-less at the top
// level, so an area-less custom page must keep the exact names it had.
// ---------------------------------------------------------------------------

describe("area-less pages keep their pre-existing identifiers", () => {
  it("emits ./pages/<snake> + <Name> + e2e/pages/<snake> for a top-level page", async () => {
    const files = await generateSystemFiles(`
      system Flat {
        subdomain Sales {
          context Orders with scaffoldHandlers {
            aggregate Order { code: string  derived display: string = code }
            repository Orders for Order { }
          }
        }
        api SalesApi with scaffoldApi(of: Sales)
        storage pg { type: postgres }
        resource ordersState { for: Orders, kind: state, use: pg }
        ui WebApp {
          api Sales: SalesApi
          page Dashboard {
            route: "/dashboard"
            body: Stack { Heading { "Dash", level: 1 }, testid: "dash" }
          }
        }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 8080 }
        ${REACT}
      }
    `);
    expect(files.has("web/src/pages/dashboard.tsx")).toBe(true);
    expect(files.has("web/e2e/pages/dashboard.ts")).toBe(true);
    expect(files.get("web/src/App.tsx")!).toContain(
      'const Dashboard = React.lazy(() => import("./pages/dashboard"))',
    );
  });
});
