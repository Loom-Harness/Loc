// A `gateway` deployable, end to end: one origin over six frontends that
// share one backend.
//
// The fixture gathers a React bundle at the root and Vue, Svelte, Angular,
// Feliz and Flutter bundles under `/shop`, `/kiosk`, `/ops`, `/fz` and `/mob`,
// all targeting one node backend.
// The stack is the generated `docker-compose.yml`, booted as emitted, so what
// is under test is the whole wiring: the gateway's nginx routes, each part
// built under its base path, each part's own server answering beneath that
// path (vite preview for React/Vue/Svelte, the static `server.mjs` for
// Angular, nginx for Feliz and Flutter), and the healthchecks that probe a
// part under its path.
//
// What each assertion proves:
//   - `/api` through the gateway reaches the backend itself, with the root
//     part (whose own server also proxies `/api`) stopped: a write and its read;
//   - every part's page and every asset it references load through the
//     gateway, each under its own path, so no part's asset is answered by
//     another part (a missed base would fetch `/assets/…` from the root part);
//   - a part also answers on its own port, under the same path;
//   - the gateway answers its probe and its hand-written list of apps under
//     `/_gateway`, and nothing else there; every part's `Apps {}` lists those
//     apps in the list's order, leaving out the part the list leaves out, and
//     each link loads that app on the same origin;
//   - in a browser, each part renders a deep link under its path, and its menu,
//     its links and its in-code navigation all stay within its path.  The React
//     part also reads the backend through the gateway's `/api`; the others render
//     no api call, so their pages are static.
//
// Opt-in: LOOM_GATEWAY_E2E=1 (npm run test:gateway-e2e).  Needs docker and
// the pre-installed Chromium.  The images build with `--network host` and the
// caller's proxy env; LOOM_E2E_CA_DIR=<dir-of-*.crt> drops a TLS-intercepting
// proxy's CA into each image (the generated Dockerfiles copy `certs/`).

import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeGenerated } from "../_helpers/gateway-example.js";
import { generateGatewayFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";

const ENABLED = process.env.LOOM_GATEWAY_E2E === "1";
const PROJECT = "loomgateway";
const GATEWAY = "http://localhost:8088";

const LAUNCHER = `page Launcher { route: "/launch" title: "Apps" body: Stack { Apps {} } }`;

/** The heading of a static part's products page. */
const SHELF = "Shelf";

/** A part that renders no api call: the routes of the React part's generated
 *  pages the browser walks, with the same create button and breadcrumb links. */
const staticUi = (name: string, framework: string): string => `
  ui ${name} {
    framework: ${framework}
    page Home { route: "/" body: Heading { "Welcome", level: 1 } }
    page Products {
      route: "/products"
      body: Stack {
        Breadcrumbs { Anchor { "Home", to: "/" }, Text { "Products" } },
        Heading { "${SHELF}", level: 1 },
        Button { "New product", to: "/products/new", testid: "products-list-create" }
      }
    }
    page NewProduct {
      route: "/products/new"
      body: Stack {
        Breadcrumbs { Anchor { "Home", to: "/" }, Anchor { "Products", to: "/products" }, Text { "New" } },
        Heading { "New product", level: 1 }
      }
    }
    ${LAUNCHER}
  }`;

// Each ui has a `Launcher` page at `/launch` that shows the gateway's apps
// through `Apps {}`.
const FIXTURE = `
system Gw {
  subdomain Catalog { context Catalog has handlers {
    aggregate Product is optimisticallyConcurrent, has crud { sku: string }
  } }
  ui Back has pages(of: [CatalogApi]), home { ${LAUNCHER} }
  ${staticUi("Shop", "vue")}
  ${staticUi("Kiosk", "svelte")}
  ${staticUi("Ops", "angular")}
  ${staticUi("Fz", "feliz")}
  ${staticUi("Mob", "flutter")}
  storage primary { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primary }
  api CatalogApi has routes(of: Catalog)
  deployable admin { platform: node contexts: [Catalog] serves: CatalogApi dataSources: [catalogState] port: 3000 }
  deployable back { platform: web design: shadcn targets: admin ui: Back { CatalogApi: admin } port: 3001 }
  deployable shop { platform: web design: vuetify targets: admin ui: Shop port: 3002 }
  deployable kiosk { platform: web design: shadcnSvelte targets: admin ui: Kiosk port: 3003 }
  deployable ops { platform: web design: angularMaterial targets: admin ui: Ops port: 3004 }
  deployable fz { platform: feliz design: corporate targets: admin ui: Fz port: 3005 }
  deployable mob { platform: flutter targets: admin ui: Mob port: 3006 }
  deployable site {
    platform: gateway
    port: 8088
    gathers: [
      back at "/", shop at "/shop", kiosk at "/kiosk", ops at "/ops", fz at "/fz", mob at "/mob"
    ]
    apps {
      app ops label "Operations"
      app back label "Back office"
      app shop label "Shop"
      app kiosk label "Kiosk"
      app fz label "Feliz"
    }
  }
}
`;

/** Each gathered part: its service, its path under the gateway (`/` or
 *  `/shop/`), and its own published port. */
const PARTS = [
  { service: "back", path: "/", port: 3001 },
  { service: "shop", path: "/shop/", port: 3002 },
  { service: "kiosk", path: "/kiosk/", port: 3003 },
  { service: "ops", path: "/ops/", port: 3004 },
  { service: "fz", path: "/fz/", port: 3005 },
  { service: "mob", path: "/mob/", port: 3006 },
] as const;
/** The gateway's `apps { … }`, as it serves it: its own order, and `mob`, though
 *  gathered, left out. */
const LISTED = [
  { path: "/ops/", label: "Operations" },
  { path: "/", label: "Back office" },
  { path: "/shop/", label: "Shop" },
  { path: "/kiosk/", label: "Kiosk" },
  { path: "/fz/", label: "Feliz" },
];
/** The parts whose pages a browser drives by role and test id.  Flutter web
 *  renders to a canvas, so its part is checked by what it fetches instead. */
const DOM_PARTS = PARTS.filter((p) => p.service !== "mob");
const SERVICES = ["admin", ...PARTS.map((p) => p.service), "site"];

let dir = "";
let out = "";

function compose(args: string): string {
  return execSync(`docker compose -p ${PROJECT} -f ${join(out, "docker-compose.yml")} ${args}`, {
    stdio: "pipe",
    encoding: "utf8",
    timeout: 900_000,
  });
}

/** Build each image under the tag compose looks for, so `up` needs no build. */
function buildImages(): void {
  const proxy = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"].flatMap((k) =>
    process.env[k] ? ["--build-arg", `${k}=${process.env[k]}`] : [],
  );
  const caDir = process.env.LOOM_E2E_CA_DIR;
  for (const service of SERVICES) {
    if (caDir && existsSync(caDir) && existsSync(join(out, service, "Dockerfile"))) {
      const certs = join(out, service, "certs");
      mkdirSync(certs, { recursive: true });
      for (const crt of readdirSync(caDir).filter((f) => f.endsWith(".crt"))) {
        copyFileSync(join(caDir, crt), join(certs, crt));
      }
    }
    execFileSync(
      "docker",
      [
        "build",
        "--network",
        "host",
        ...proxy,
        ...(proxy.length > 0
          ? ["--build-arg", "NO_PROXY=localhost", "--build-arg", "no_proxy=localhost"]
          : []),
        "-t",
        `${PROJECT}-${service}`,
        join(out, service),
      ],
      { stdio: "inherit", timeout: 1_200_000 },
    );
  }
}

/** The same-origin asset URLs a page references (`src="/…"` / `href="/…"`),
 *  resolved against the page's own path for a relative one. */
function assetUrls(html: string, pagePath: string): string[] {
  const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((m) => m[1] as string)
    .filter((u) => !/^(?:[a-z]+:|\/\/|#|data:)/i.test(u))
    .map((u) => (u.startsWith("/") ? u : `${pagePath}${u.replace(/^\.\//, "")}`))
    .filter((u) => /\.(?:js|mjs|css)(?:\?|$)/.test(u));
  return [...new Set(urls)];
}

describe.skipIf(!ENABLED)("gateway — one origin over the parts it gathers", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "loom-gateway-"));
    out = join(dir, "out");
    writeGenerated(out, await generateGatewayFiles(withPlurals(FIXTURE)));
    buildImages();
    try {
      // `--wait` holds until every service's healthcheck passes; a part's
      // healthcheck probes beneath its base path.
      compose(`up -d --no-build --wait --wait-timeout 600 ${SERVICES.join(" ")}`);
    } catch (e) {
      console.error(compose("ps -a"));
      console.error(compose("logs --tail=200"));
      throw e;
    }
  }, 3_600_000);

  afterAll(() => {
    if (!out) return;
    try {
      compose("down -v");
    } catch {
      /* best effort */
    }
    rmSync(dir, { recursive: true, force: true });
  }, 300_000);

  it("answers its own probe, and nothing it does not own under /_gateway", async () => {
    expect((await fetch(`${GATEWAY}/_gateway/health`)).status).toBe(200);
    // The root part does not answer the gateway's prefix.
    expect((await fetch(`${GATEWAY}/_gateway/nope`)).status).toBe(404);
  });

  it("answers its hand-written list of apps, in the list's order", async () => {
    const r = await fetch(`${GATEWAY}/_gateway/apps`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("application/json");
    expect(await r.json()).toEqual(LISTED);
  });

  it("routes /api to the parts' backend itself", async () => {
    // The root part's own server also proxies `/api`, so it is stopped while
    // the gateway answers: the route must reach the backend directly.
    compose("stop back");
    try {
      await assertApiRoundTrip("GW-0");
    } finally {
      compose("start back");
      compose(`up -d --no-build --wait --wait-timeout 300 back`);
    }
    await assertApiRoundTrip("GW-1");
  }, 400_000);

  async function assertApiRoundTrip(sku: string): Promise<void> {
    const created = await fetch(`${GATEWAY}/api/products`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sku }),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    const read = await fetch(`${GATEWAY}/api/products/${id}`);
    expect(read.status).toBe(200);
    expect(((await read.json()) as { sku: string }).sku).toBe(sku);
  }

  it("sends a bare base path to its slash form, on the browser's own origin", async () => {
    const r = await fetch(`${GATEWAY}/ops`, { redirect: "manual" });
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("/ops/");
  });

  it.each(PARTS)("serves $service and every asset it references at $path", async (part) => {
    const page = await fetch(`${GATEWAY}${part.path}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    const assets = assetUrls(await page.text(), part.path);
    expect(assets.length).toBeGreaterThan(0);
    for (const asset of assets) {
      // A part under a base path references nothing outside it.
      if (part.path !== "/") expect(asset.startsWith(part.path)).toBe(true);
      const r = await fetch(`${GATEWAY}${asset}`);
      expect(r.status, asset).toBe(200);
      expect(r.headers.get("content-type") ?? "", asset).not.toContain("text/html");
    }
  });

  it.each(PARTS)("serves $service on its own port, under the same path", async (part) => {
    const r = await fetch(`http://localhost:${part.port}${part.path}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
  });

  it.each(
    DOM_PARTS,
  )("renders $service's deep link under $path, and navigates within it", async (part) => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      // The React part lists the product written above, read through the
      // gateway's `/api`; the other parts show their static page.
      const onProducts = page.getByText(part.service === "back" ? "GW-1" : SHELF).first();
      await page.goto(`${GATEWAY}${part.path}products`);
      await onProducts.waitFor({ timeout: 30_000 });
      // The menu navigates within the part's path.
      await page.goto(`${GATEWAY}${part.path}`);
      await page
        .getByRole("link", { name: /products/i })
        .first()
        .click();
      await page.waitForURL(`${GATEWAY}${part.path}products`, { timeout: 30_000 });
      await onProducts.waitFor({ timeout: 30_000 });
      // A page's own navigation stays within the path too: the create
      // button navigates in code, the breadcrumb is a link.
      await page.getByTestId("products-list-create").click();
      await page.waitForURL(`${GATEWAY}${part.path}products/new`, { timeout: 30_000 });
      await page
        .getByRole("link", { name: /^Products\/?$/ })
        .locator("visible=true")
        .first()
        .click();
      await page.waitForURL(`${GATEWAY}${part.path}products`, { timeout: 30_000 });
      await page
        .getByRole("link", { name: /^Home\/?$/ })
        .locator("visible=true")
        .first()
        .click();
      await page.waitForURL(`${GATEWAY}${part.path}`, { timeout: 30_000 });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 120_000);

  it("boots the Flutter part under /mob/", async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      // Its compiled app loads from its own path, and the engine mounts a view.
      const app = page.waitForResponse(
        (r) => new URL(r.url()).pathname === "/mob/main.dart.js" && r.request().method() === "GET",
        { timeout: 60_000 },
      );
      await page.goto(`${GATEWAY}/mob/#/products`);
      expect((await app).status()).toBe(200);
      await page
        .locator("flutter-view, flt-glass-pane")
        .first()
        .waitFor({ state: "attached", timeout: 60_000 });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 120_000);

  it.each(
    DOM_PARTS,
  )("lists every app in $service's `Apps {}`, and each link loads that app", async (part) => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(`${GATEWAY}${part.path}launch`);
      const links = page.getByTestId("apps").first().getByTestId("apps-link");
      await links.first().waitFor({ timeout: 30_000 });
      expect(
        await links.evaluateAll((as) => as.map((a) => [a.getAttribute("href"), a.textContent])),
      ).toEqual(LISTED.map((a) => [a.path, a.label]));
      // Each link leaves this app for the next listed one, on the same origin.
      const here = LISTED.findIndex((a) => a.path === part.path);
      const next = LISTED[(here + 1) % LISTED.length]!;
      await links.nth(LISTED.indexOf(next)).click();
      await page.waitForURL(`${GATEWAY}${next.path}`, { timeout: 30_000 });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 120_000);

  it("fetches the gateway's apps from the Flutter part's `Apps {}`", async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      // Flutter renders to a canvas: its `Apps` is checked by the list it
      // fetches, from the origin's root whatever path the part sits under.
      const fetched = page.waitForResponse((r) => new URL(r.url()).pathname === "/_gateway/apps", {
        timeout: 60_000,
      });
      await page.goto(`${GATEWAY}/mob/#/launch`);
      expect((await fetched).status()).toBe(200);
    } finally {
      await browser.close();
    }
  }, 120_000);
});
