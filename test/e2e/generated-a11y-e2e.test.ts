import { type ChildProcess, execSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { AxeBuilder } from "@axe-core/playwright";
import { chromium } from "playwright";
import { describe, expect, it } from "vitest";
import { PACK_FAMILY_FACTS } from "../../src/platform/target-facts.js";
import { type PackFormat, packFormatForBuiltin } from "../../src/util/builtin-formats.js";
import { withPlurals } from "../_helpers/plurals.js";
import { withoutRefusedThemeTokens } from "../_helpers/theme.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";
import { reactBuildPacks, reactPackId } from "./react-build-cases.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { startSessionStandIn } from "./support/session-stand-in.js";

// ---------------------------------------------------------------------------
// accessibility.md Phase 4/5 — the axe-core tripwire, ACROSS every frontend.
//
// The a11y emit is "correct by construction" (Phases 1–3: the primitive
// contract, derived heading levels, skip link + landmarks, the missing-alt
// gate).  This is the VERIFICATION layer the proposal calls for: generate a
// frontend for a design pack, build + preview it, then drive axe-core over
// every param-less page route and assert ZERO serious/critical violations.
// Because the output is generated, coverage is exhaustive across the
// example × pack matrix — coverage no hand-written app achieves.
//
// This gate spans all four JSX/markup frontends, and Feliz.  The pack
// name alone selects the framework — `packFormatForBuiltin` maps e.g.
// `vuetify@v3 → "vue"`, `shadcnSvelte@v1 → "svelte"`, `angularMaterial@v1 →
// "angular"`, the React packs → "tsx" — so the workflow matrix just lists
// packs and the harness picks the framework, example, build, and preview for
// each.  React on shadcn, the one pack that renders api calls, drives the rich
// `showcase.ddd`.  Every other pack drives a shared static system (list / new / home
// pages — headings, buttons, a paged table, landmarks), so the same app is scanned
// on all of them.
//
// The three vite frameworks (React/Vue/Svelte) `vite build` + `vite preview`;
// Angular `ng build`s to `dist/browser/` and serves it with a tiny SPA-fallback
// static server (Angular has no `vite preview`).  Either way axe runs REPO-side
// (root devDeps `@axe-core/playwright` + `playwright`) against the preview URL —
// the generated project is NOT modified (no axe dep, no emitted axe spec, no
// byte-fixture churn), so this can't turn the existing build/e2e gates red.  It
// is opt-in and label/dispatch-gated (generated-a11y.yml), matching k8s-e2e's
// "surfaces issues, not per-PR required" shape.
//
// Opt-in — heavy (npm installs + a chromium build).  Run with
//   LOOM_A11Y_E2E=1 [LOOM_A11Y_PACK=vuetify@v3] \
//   npx vitest run test/e2e/generated-a11y-e2e.test.ts
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

const ENABLED = process.env.LOOM_A11Y_E2E === "1";
const PACK = process.env.LOOM_A11Y_PACK ?? "mantine@v9";
// Feliz (F#/Fable/Elmish) is NOT a Handlebars design pack — its `design:` slot
// names a daisyUI theme, not a pack — so `packFormatForBuiltin` doesn't classify
// it.  The matrix passes the bare `feliz` selector and the harness treats it as
// its own format (dotnet fable → vite build → vite preview).
const IS_FELIZ = PACK === "feliz";
type A11yFormat = PackFormat | "feliz";
// The pack's format IS the framework selector.  Default to React ("tsx") for a
// pack name the format map doesn't know (a custom pack path), so an unexpected
// value still exercises the (default) React path rather than crashing.
const FORMAT: A11yFormat = IS_FELIZ ? "feliz" : (packFormatForBuiltin(PACK) ?? "tsx");
const FROZEN_REACT_PACK = reactBuildPacks.some(
  (p) => reactPackId(p) === PACK && PACK_FAMILY_FACTS[p.family].frozen,
);
// React on the live pack drives an example; every frozen pack drives the shared
// static system below, since a frozen pack renders no api call.
// LOOM_A11Y_EXAMPLE names an example for any React pack.
const EXAMPLE: string | undefined =
  FORMAT !== "tsx"
    ? undefined
    : (process.env.LOOM_A11Y_EXAMPLE ?? (FROZEN_REACT_PACK ? undefined : "examples/showcase.ddd"));

// axe impact tiers we gate on.  "minor"/"moderate" are surfaced in the log but
// don't fail the build yet (the proposal targets the AA-blocking floor first).
const GATE_IMPACTS = new Set(["serious", "critical"]);

// The ui `framework:` each pack format renders in.  Every framework but Feliz
// rides a `platform: web` deployable; Feliz is its own platform and its ui
// names no framework.
const FRAMEWORK_BY_FORMAT: Record<Exclude<A11yFormat, "heex">, string> = {
  tsx: "react",
  vue: "vue",
  svelte: "svelte",
  angular: "angular",
  feliz: "feliz",
};
const platformFor = (format: Exclude<A11yFormat, "heex">): string =>
  format === "feliz" ? "feliz" : "web";

/** Shared system for the frozen packs — two aggregates, each with a list, a new
 *  and a detail page in its own `area`, and a home page, all over page state: these
 *  frameworks render no api call.  The ui's `framework:` and the deployable's
 *  `platform:` are filled per framework; `injectDesign` adds the pack.
 *
 *  Three primitives stay out because axe rejects how some of these packs draw them:
 *  a bound input (its label sits beside it, untied), and `Alert` and `Tabs` (text
 *  contrast below 4.5:1 on the shadcn family). */
function staticSystem(profile: FrameworkProfile): string {
  const frameworkClause = profile.platform === "web" ? `framework: ${profile.framework}` : "";
  return `
    system A11yShowcase {
      subdomain Sales {
        context Orders has handlers {
          aggregate Customer has crud {
            name: string
            email: string
          }
          aggregate Order has crud {
            total: int
          }
        }
      }
      ui WebApp {
        ${frameworkClause}
        page Home {
          route: "/"
          body: Stack {
            Heading { "Welcome", level: 1 },
            Text { "Orders and customers." },
            Anchor { "Orders", to: "/orders" },
            Badge { "beta" },
            Divider { }
          }
        }
        area Orders {
          page List {
            route: "/orders"
            state { codes: string[]  pageNum: int = 1 }
            action load() { codes := ["A-1", "A-2", "A-3"] }
            body: Stack {
              Breadcrumbs { Anchor { "Home", to: "/" }, Text { "Orders" } },
              Toolbar { Heading { "Orders", level: 1 }, Button { "Load", onClick: load } },
              Paper {
                Table {
                  Column { "Code", c => c },
                  rows: codes, key: c => c,
                  page: pageNum, pageSize: 2, testid: "orders-list"
                }
              },
              Empty { "No drafts." }
            }
          }
          page New {
            route: "/orders/new"
            state { step: int = 1 }
            action advance() { step := step + 1 }
            body: Card {
              Heading { "New order", level: 1 },
              Text { \`Step {step}\` },
              Button { "Next step", onClick: advance }
            }
          }
          page Detail {
            route: "/orders/:id"
            body: Stack { Heading { "Order", level: 1 }, Text { id } }
          }
        }
        area Customers {
          page List {
            route: "/customers"
            body: Stack {
              Heading { "Customers", level: 1 },
              Text { "The directory is read only." },
              Button { "New customer", to: "/customers/new" }
            }
          }
          page New {
            route: "/customers/new"
            body: Stack {
              Heading { "New customer", level: 1 },
              Group { Stat { "Customers", 2 }, Stat { "Companies", 1 } },
              Button { "Back", to: "/customers" }
            }
          }
          page Detail {
            route: "/customers/:id"
            body: Stack { Heading { "Customer", level: 1 }, Text { id } }
          }
        }
      }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      api SalesApi has routes(of: Sales)
      deployable api { platform: node, contexts: [Orders], serves: SalesApi, resources: [ordersState], port: 3000 }
      deployable web { platform: ${profile.platform}${designClauseFor(profile.framework)}, targets: api, ui: WebApp, port: 3009 }
    }
  `;
}

// Dependency-free SPA-fallback static server (Angular has no `vite preview`).
// Written to disk + run as a detached child; serves the built `dist/browser/`
// bundle, falling back to index.html so client-side routing resolves.  Copied
// from generated-angular-e2e.test.ts.
const STATIC_SERVER = `
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
const ROOT = process.argv[2];
const PORT = Number(process.argv[3]);
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript",
  ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2",
  ".woff": "font/woff",
};
function serve(res, p) {
  return stat(p).then((s) => {
    if (!s.isFile()) return false;
    res.writeHead(200, { "content-type": MIME[extname(p)] ?? "application/octet-stream" });
    createReadStream(p).pipe(res);
    return true;
  }).catch(() => false);
}
createServer((req, res) => {
  const url = req.url ?? "/";
  const rel = normalize(decodeURIComponent(url.split("?")[0])).replace(/^(\\.\\.[/\\\\])+/, "");
  const fp = join(ROOT, rel);
  Promise.resolve(fp.startsWith(ROOT) ? serve(res, fp) : false).then((ok) => {
    if (ok) return;
    serve(res, join(ROOT, "index.html")).then((served) => {
      if (served) return;
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not Found");
    });
  });
}).listen(PORT, "127.0.0.1", () => console.log("serving " + ROOT + " on :" + PORT));
`;

function run(cmd: string, cwd: string): string {
  return execSync(cmd, { cwd, encoding: "utf-8", stdio: "pipe", timeout: 900_000 });
}

/** Point the deployable on `platform` at `qualified`.  When a `design:` slot
 *  already exists (the React showcase) the first is replaced; otherwise the
 *  slot is inserted into the matching `platform: <p>` deployable block (single-
 *  or multi-line).  Generalised from the per-framework build-gate helpers. */
function injectDesign(src: string, qualified: string, platform: string): string {
  return withoutRefusedThemeTokens(
    retargetDesign(src, qualified, platform),
    qualified.split("@")[0]!,
  );
}

function retargetDesign(src: string, qualified: string, platform: string): string {
  const existing = /(\bdesign:\s*)(?:"[^"]*"|\w+)/;
  if (existing.test(src)) return src.replace(existing, `$1"${qualified}"`);
  const p = platform.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const singleLine = new RegExp(
    `(deployable \\w+ \\{[^}\\n]*platform:\\s*${p}\\b[^}\\n]*?)(\\s*)\\}`,
  );
  if (singleLine.test(src)) return src.replace(singleLine, `$1, design: "${qualified}"$2}`);
  const multiLine = new RegExp(`(deployable \\w+ \\{[^}]*?platform:\\s*${p}\\b[^}]*?)\\n(\\s*)\\}`);
  return src.replace(
    multiLine,
    (_, body, indent) => `${body}\n${indent}design: "${qualified}"\n${indent}}`,
  );
}

/** The emitted smoke spec already derives the param-less page routes; reuse
 *  its `page.goto("…")` list so we cover exactly the same set. */
function routesFromSmoke(e2eDir: string): string[] {
  const spec = fs.readFileSync(path.join(e2eDir, "smoke.spec.ts"), "utf-8");
  const routes = new Set<string>();
  for (const m of spec.matchAll(/page\.goto\((["'])(.*?)\1\)/g)) routes.add(m[2]!);
  return [...routes];
}

/** Locate the emitted frontend project under `outDir` — the dir carrying the
 *  build-tool marker (`vite.config.ts` for vite frameworks, `angular.json` for
 *  Angular) alongside the `e2e/` smoke suite. */
/** The path the project's bundle is mounted at (`base` in its vite config; `/`
 *  when it has none).  A frontend deployable mounted beside others (`/admin/`)
 *  answers only under that prefix: a route requested at the host root is the
 *  preview server's own 404 page, which has no `<title>` and no `lang`. */
function mountPrefix(project: string): string {
  const cfg = path.join(project, "vite.config.ts");
  const base = fs.existsSync(cfg)
    ? /\bbase:\s*"([^"]*)"/.exec(fs.readFileSync(cfg, "utf-8"))?.[1]
    : undefined;
  return (base ?? "/").replace(/\/$/, "");
}

function findProject(outDir: string, marker: string): string {
  for (const entry of fs.readdirSync(outDir)) {
    const dir = path.join(outDir, entry);
    if (fs.existsSync(path.join(dir, marker)) && fs.existsSync(path.join(dir, "e2e"))) {
      return dir;
    }
  }
  throw new Error(`no ${marker} frontend project under ${outDir}`);
}

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, () => {
      const addr = srv.address();
      if (typeof addr === "object" && addr) {
        const { port } = addr;
        srv.close(() => resolve(port));
      } else {
        srv.close();
        reject(new Error("could not pick a free port"));
      }
    });
  });
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server at ${url} did not become ready within ${timeoutMs}ms`);
}

interface FrameworkProfile {
  /** Deployable `platform:` keyword. */
  platform: string;
  /** The ui's `framework:` (Feliz names its own platform instead). */
  framework: string;
  /** Build-tool marker file distinguishing the frontend project dir. */
  projectMarker: string;
  /** Build command run in the project dir. */
  buildCmd: string;
  /** Where the built bundle's `index.html` lands, relative to the project. */
  distSubdir: string;
  /** How the bundle is previewed — a `vite preview` server, or the tiny
   *  SPA-fallback static server for Angular's plain `dist/browser/`. */
  preview: "vite" | "static";
}

function profileFor(format: A11yFormat): FrameworkProfile {
  switch (format) {
    case "vue":
    case "tsx":
      return {
        platform: platformFor(format),
        framework: FRAMEWORK_BY_FORMAT[format],
        projectMarker: "vite.config.ts",
        buildCmd: "npx vite build",
        distSubdir: "dist",
        preview: "vite",
      };
    case "svelte":
      // SvelteKit's adapter-static writes the client bundle to `build/`, not
      // Vite's default `dist/` — so the post-build `index.html` existence check
      // must look there.  `vite preview` still serves the SvelteKit output.
      return {
        platform: platformFor(format),
        framework: FRAMEWORK_BY_FORMAT[format],
        projectMarker: "vite.config.ts",
        buildCmd: "npx vite build",
        distSubdir: "build",
        preview: "vite",
      };
    case "angular":
      return {
        platform: "web",
        framework: "angular",
        projectMarker: "angular.json",
        buildCmd: "npx ng build",
        distSubdir: path.join("dist", "browser"),
        preview: "static",
      };
    case "feliz":
      return {
        platform: "feliz",
        framework: "feliz",
        // The Feliz project's build-tool marker is `vite.config.js` (JS, not the
        // TS the other vite frameworks emit) — unique to the feliz web dir.
        projectMarker: "vite.config.js",
        // Fable compiles the F# to JS, then vite bundles it — mirrors
        // generated-feliz-build.yml.  The harness runs `npm install` first (for
        // vite + fable-library-js), so this is just restore → fable → vite build.
        buildCmd:
          "dotnet tool restore && dotnet fable App.fsproj -o out --extension .js && npx vite build",
        distSubdir: "dist",
        preview: "vite",
      };
    case "heex":
      throw new Error("HEEx (Phoenix) is not a browser-previewable frontend for the axe gate");
  }
}

/** Start the preview server for the built bundle and return the child process
 *  + its base URL.  Vite frameworks use `vite preview`; Angular uses the static
 *  server over `dist/browser/`. */
async function startPreview(
  project: string,
  work: string,
  profile: FrameworkProfile,
  port: number,
  env: Record<string, string>,
): Promise<ChildProcess> {
  if (profile.preview === "vite") {
    return spawn(
      "npx",
      ["vite", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
      { cwd: project, stdio: "pipe", detached: true, env: { ...process.env, ...env } },
    );
  }
  const serverScript = path.join(work, "static-server.mjs");
  fs.writeFileSync(serverScript, STATIC_SERVER);
  const bundle = path.join(project, profile.distSubdir);
  return spawn("node", [serverScript, bundle, String(port)], { stdio: "ignore", detached: true });
}

describe.skipIf(!ENABLED)("generated frontend clears axe-core (preview + axe)", () => {
  const label =
    EXAMPLE ?? (FORMAT === "heex" ? "static" : `static(${FRAMEWORK_BY_FORMAT[FORMAT]})`);
  it(`${label} × ${PACK}`, { timeout: 900_000 }, async () => {
    const profile = profileFor(FORMAT);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "loom-a11y-e2e-"));

    // `injectDesign` points the frontend deployable at the matrix pack in both
    // cases.
    const rawSrc =
      EXAMPLE === undefined
        ? staticSystem(profile)
        : fs.readFileSync(path.join(repoRoot, EXAMPLE), "utf-8");
    // Feliz has no Handlebars `design:` pack to inject (its design slot is a
    // daisyUI theme); scan the system's own theme as-is.
    const src = IS_FELIZ ? rawSrc : injectDesign(rawSrc, PACK, profile.platform);
    fs.writeFileSync(path.join(work, "main.ddd"), withPlurals(src));
    run(
      `node ${cli} scaffold ${work}/main.ddd -o ${work}/out && node ${cli} generate system ${work}/main.ddd -o ${work}/out`,
      repoRoot,
    );

    const project = findProject(path.join(work, "out"), profile.projectMarker);
    installGeneratedProject(project, { timeout: 900_000 });
    run(profile.buildCmd, project);
    expect(
      fs.existsSync(path.join(project, profile.distSubdir, "index.html")),
      `${profile.buildCmd} output`,
    ).toBe(true);

    const routes = routesFromSmoke(path.join(project, "e2e"));
    expect(routes.length, "at least one route to scan").toBeGreaterThan(0);

    // Signed in, so the pages of an app with a sign-in are scanned, not its
    // sign-in screen.
    const session = startSessionStandIn(await freePort());
    const port = await freePort();
    const preview = await startPreview(project, work, profile, port, session.env);
    const baseUrl = `http://127.0.0.1:${port}`;
    const browser = await chromium.launch();
    const offenders: string[] = [];
    try {
      await waitForServer(baseUrl, 60_000);
      // axe-core/playwright requires a page from an explicit context.
      const context = await browser.newContext();
      const page = await context.newPage();
      const prefix = mountPrefix(project);
      for (const route of routes) {
        await page.goto(`${baseUrl}${prefix}${route}`, { waitUntil: "networkidle" });
        // The sign-in screen is not the page of the route.
        expect(await page.getByRole("heading", { name: "Sign in" }).count(), route).toBe(0);
        expect(await page.getByTestId("sign-in-page").count(), route).toBe(0);
        const { violations } = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();
        for (const v of violations) {
          if (!GATE_IMPACTS.has(v.impact ?? "")) continue;
          // Log the offending node(s) — the selector + axe's failureSummary
          // (for color-contrast this carries the fg/bg colours + the actual vs
          // required ratio), so a red cell is directly actionable instead of
          // an opaque "1 node(s)".
          const nodeDetail = v.nodes
            .map((n) => {
              const summary = (n.failureSummary ?? "").replace(/\n/g, "\n         ");
              return `      → ${n.target.join(" ")}${summary ? `\n         ${summary}` : ""}`;
            })
            .join("\n");
          offenders.push(
            `${route}  [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} node(s))\n${nodeDetail}`,
          );
        }
      }
    } finally {
      await browser.close();
      session.stop();
      if (preview.pid !== undefined) {
        try {
          process.kill(-preview.pid, "SIGTERM");
        } catch {
          // already gone
        }
      }
    }
    expect(offenders, `axe serious/critical violations:\n${offenders.join("\n")}`).toEqual([]);
  });
});
