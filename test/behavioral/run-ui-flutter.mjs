// Headless behavioral UI tier — the FLUTTER leg (the SDK-built sibling of
// run-ui.mjs).
//
// The generated project is built with the SDK and served, with the generated
// Hono backend on PGlite, from ONE in-process origin; a real headless Chromium
// opens it.  Flutter renders no api call, so the pages are static: what is on
// trial is that the app boots and that a page's own expressions (money, text
// order, string units) come out right in Dart.  Two things differ from run-ui.mjs.
//
//   1. THE BUILD IS THE FLUTTER SDK, not npm/vite: `flutter pub get` +
//      `flutter build web --release --no-web-resources-cdn`.  The CDN flag is
//      load-bearing, not tidiness — a default `flutter build web` fetches
//      CanvasKit from `gstatic.com` at RUNTIME, so on any network-isolated
//      runner the bundle loads `main.dart.js`, silently fails to boot its
//      renderer, and renders NOTHING with no error at all.  `--no-web-resources-cdn`
//      bundles CanvasKit into `build/web/canvaskit/`, which the one-origin
//      server then serves, and the leg is hermetic.
//
//   2. THE ASSERTIONS READ THE ACCESSIBILITY TREE, not `data-testid`.  Flutter
//      web renders to a CANVAS: there is no DOM for the emitted, testid-driven
//      `*.ui.spec.ts` page objects to select, which is exactly why the flutter
//      emitter ships none (it maps `testid:` onto a widget `Key` for
//      `flutter_test` instead).  What Flutter DOES expose to a browser is its
//      semantics tree — clicking the engine's `flt-semantics-placeholder`
//      ("Enable accessibility") makes it build a real DOM mirror of the
//      rendered widget tree.  The probes read the page's text there.
//
// What this catches that the compile gates cannot: a runtime exception on first
// paint, and an expression that compiles and answers wrong.
//
// Usage:  npm ci  (in this dir, once) ; node run-ui-flutter.mjs [caseName...]
//         FLUTTER=/path/to/flutter   — SDK override (default: `flutter` on PATH)
// Exit code is non-zero if any case errors or any assertion fails.

import { applyFrontend } from "./frontend-fixture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { chromiumLaunchOptions } from "./browser-fallback.mjs";
import { copyLocales, localesBeside } from "./case-source.mjs";
import { judgeMoneyCompare, MONEY_COMPARE_ROUTE, moneyCompareExpected } from "./money-compare-ui.mjs";
import { judgeSortOrder, SORT_ORDER_ROUTE, sortOrderExpected } from "./sort-order-ui.mjs";
import { judgeStringUnits, STRING_UNITS_ROUTE, stringUnitsExpected } from "./string-units-ui.mjs";
import { buildServerModule, findDistRoot, findNodeDeployable, walk } from "./ui-stack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const WORK = join(HERE, ".work-ui-flutter");
const FLUTTER = process.env.FLUTTER ?? "flutter";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

/** The one `platform: flutter` deployable dir: has pubspec.yaml + lib/main.dart. */
function findFlutterDeployable(genDir) {
  const dirs = [
    ...new Set(walk(genDir, (p) => p.endsWith("/pubspec.yaml")).map((p) => dirname(p))),
  ].filter((d) => existsSync(join(d, "lib", "main.dart")));
  if (dirs.length !== 1) {
    throw new Error(
      `expected exactly one flutter deployable (pubspec.yaml + lib/main.dart), found ${dirs.length}: ${dirs.join(", ")}`,
    );
  }
  return dirs[0];
}

/** The static home page of a plain case: Flutter renders no api call, so the
 *  probe reads the app itself. */
const PROBES = [
  {
    name: "the home page renders",
    route: "#/",
    expect: ["Sales"],
  },
];

/** The money-comparison probe (#3263) for a `textProbe: "money-compare"` case:
 *  `money-compare-ui.ddd` computes every comparison from its own page `state`,
 *  so there is no seed and no backend read, and the verdict is
 *  `judgeMoneyCompare` (every right `<name>=yes|no` token present, no wrong
 *  one) over the accessibility tree. */
const MONEY_COMPARE_PROBES = [
  {
    name: `the money comparison page (${MONEY_COMPARE_ROUTE}) compares money by value and an absent money? as false`,
    route: `#${MONEY_COMPARE_ROUTE}`,
    expect: moneyCompareExpected(),
    judge: judgeMoneyCompare,
  },
];

/** The sort-order probe for a `textProbe: "sort-order"` case:
 *  `sort-order-ui.ddd` sorts its own page `state`, so there is no seed and no
 *  backend read, and the verdict is `judgeSortOrder` over the accessibility
 *  tree. */
const SORT_ORDER_PROBES = [
  {
    name: `the sort order page (${SORT_ORDER_ROUTE}) sorts text by code point and an enum by name`,
    route: `#${SORT_ORDER_ROUTE}`,
    expect: sortOrderExpected(),
    judge: judgeSortOrder,
  },
];

/** The string-units probe for a `textProbe: "string-units"` case:
 *  `string-units-ui.ddd` measures its own page `state`, so there is no seed and
 *  no backend read, and the verdict is `judgeStringUnits` over the
 *  accessibility tree. */
const STRING_UNITS_PROBES = [
  {
    name: `the string units page (${STRING_UNITS_ROUTE}) counts string positions in code points`,
    route: `#${STRING_UNITS_ROUTE}`,
    expect: stringUnitsExpected(),
    judge: judgeStringUnits,
  },
];

/** Load a hash route, turn the semantics tree on, and return what the app
 *  actually rendered (accessible text) once it settles.
 *
 *  It polls for `expect` rather than for "any text at all": the page CHROME
 *  (app bar, nav buttons) paints on the first frame, long before the async read
 *  resolves, so a "text is non-empty" wait samples the tree too early and the
 *  seeded row is legitimately not there yet. */
async function renderRoute(page, origin, route, expect) {
  await page.goto(`${origin}/${route}`, { waitUntil: "load" });
  // `waitForSelector` is flaky against the placeholder (the engine re-creates
  // it), so poll for it instead, then click it from inside the page — that is
  // what makes Flutter build the DOM mirror of the widget tree.
  await page.waitForFunction(() => !!document.querySelector("flt-semantics-placeholder"), null, {
    timeout: 120_000,
    polling: 250,
  });
  await page.evaluate(() => document.querySelector("flt-semantics-placeholder").click());
  await page.waitForFunction(() => !!document.querySelector("flt-semantics"), null, {
    timeout: 60_000,
    polling: 250,
  });
  const deadline = Date.now() + 30_000;
  let text = "";
  for (;;) {
    // Both halves matter: Flutter puts most rendered strings in the semantics
    // node's TEXT, but a widget that sets its own `Semantics(label:)` (a Chip,
    // for instance — which is how an enum cell renders) carries it as
    // `aria-label` and contributes no innerText at all.
    text = await page.evaluate(
      () =>
        `${document.body.innerText ?? ""}\n${[...document.querySelectorAll("[aria-label]")]
          .map((e) => e.getAttribute("aria-label"))
          .join("\n")}`,
    );
    if (expect.every((e) => text.includes(e))) break;
    if (Date.now() > deadline) break;
    await page.waitForTimeout(250);
  }
  return text;
}

async function runCase(c) {
  const genDir = mkdtempSync(join(tmpdir(), `loom-bhfl-${c.name}-`));
  const workDir = join(WORK, c.name);
  mkdirSync(workDir, { recursive: true });
  let server;
  let browser;
  const results = [];
  try {
    // A `frontend` case fills its fixture's placeholders (`frontend-fixture.mjs`).
    let dddPath = join(REPO, c.ddd);
    if (c.frontend) {
      mkdirSync(workDir, { recursive: true });
      dddPath = join(workDir, "case.ddd");
      writeFileSync(
        dddPath,
        applyFrontend(readFileSync(join(REPO, c.ddd), "utf8"), c.frontend),
      );
      copyLocales(localesBeside(join(REPO, c.ddd)), workDir);
    }
    execFileSync("node", [join(REPO, "bin/cli.js"), "scaffold", dddPath, "-o", genDir], { stdio: "pipe" });
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", dddPath, "-o", genDir], {
      stdio: "pipe",
    });
    const flutterDir = findFlutterDeployable(genDir);
    const deplDir = findNodeDeployable(genDir);
    // Mutation-proof seam, as in run-ui.mjs: a module named by LOOM_UI_MUTATE
    // receives the GENERATED tree before anything is built.  Never set in CI.
    if (process.env.LOOM_UI_MUTATE) {
      const mutate = await import(pathToFileURL(resolve(process.env.LOOM_UI_MUTATE)).href);
      await mutate.default({ genDir, frontendDir: flutterDir, caseName: c.name });
    }

    // 1. Build the generated Flutter app with the SDK.  This is also the
    //    compile gate: non-parsing / non-type-checking Dart fails right here.
    execFileSync(FLUTTER, ["pub", "get"], { cwd: flutterDir, stdio: "pipe" });
    execFileSync(FLUTTER, ["build", "web", "--release", "--no-web-resources-cdn"], {
      cwd: flutterDir,
      stdio: "pipe",
    });
    const distDir = findDistRoot(flutterDir); // build/web

    // 2. ONE origin: the built Flutter bundle + the generated Hono backend on
    //    PGlite at /api.  No proxy, no CORS — the same invariant run-ui.mjs
    //    relies on, from the same shared module.
    // A `devStub` case boots its `auth: required` backend on the generated dev
    // stub, so the browser's `x-dev-claims` picks the session principal.
    const { startServer } = await buildServerModule(deplDir, workDir, { devStub: !!c.devStub });
    server = await startServer({ distDir });
    const origin = `http://127.0.0.1:${server.port}`;
    process.stdout.write(`    stack on :${server.port}\n`);

    const probes =
      c.textProbe === "money-compare"
        ? MONEY_COMPARE_PROBES
        : c.textProbe === "sort-order"
          ? SORT_ORDER_PROBES
          : c.textProbe === "string-units"
          ? STRING_UNITS_PROBES
          : PROBES;

    // Fetch the browser build THIS playwright expects (run-ui.mjs does the same
    // in the generated e2e dir).  A no-op once cached; without it a harness
    // playwright a minor ahead of whatever is in the browser cache fails at
    // launch with "Executable doesn't exist".
    execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], {
      cwd: HERE,
      stdio: "pipe",
    });
    browser = await chromium.launch({
      // The full chromium build, not `headless_shell`: CanvasKit needs a real
      // WebGL context, and swiftshader is what provides it on a GPU-less runner.
      channel: "chromium",
      args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
      ...chromiumLaunchOptions(chromium.executablePath()),
    });
    for (const probe of probes) {
      const page = await browser.newPage();
      // A probe that runs as a named principal sends its `x-dev-claims` to the
      // app's own origin only: on a cross-origin fetch (the engine's fonts) the
      // header fails the CORS preflight.
      if (probe.headers) {
        await page.route(
          (url) => url.origin === origin,
          (route) => route.continue({ headers: { ...route.request().headers(), ...probe.headers } }),
        );
      }
      const api = [];
      const errors = [];
      /** Cross-origin request failures — reported, never fatal (see the
       *  `requestfailed` listener).  The leg's whole contract is same-origin. */
      const crossOrigin = [];
      page.on("response", (r) => {
        const u = new URL(r.url());
        if (u.pathname.startsWith("/api/")) {
          api.push({ method: r.request().method(), path: u.pathname, status: r.status() });
        }
      });
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      // A failed request, WITH THE URL.  Chromium's console line for one is the
      // opaque `Failed to load resource: net::ERR_…`, which names neither the
      // resource nor its origin — so a red probe said only "something failed to
      // load" and the next reader had to re-run the leg to learn what.  This
      // listener is what makes the console line actionable, and it is also what
      // lets the filter below distinguish the app's OWN origin (a real finding)
      // from a cross-origin fetch the environment refused.
      page.on("requestfailed", (r) => {
        const failed = `${r.method()} ${r.url()} — ${r.failure()?.errorText ?? "failed"}`;
        if (new URL(r.url()).origin === origin) errors.push(`requestfailed: ${failed}`);
        else crossOrigin.push(failed);
      });
      page.on("console", (m) => {
        // `/favicon.ico` is not emitted by the Flutter target and the browser
        // asks for it unprompted — its 404 is noise, not a finding.
        //
        // `Failed to load resource` is likewise not a finding BY ITSELF: it is
        // the console's echo of a failed request, and the `requestfailed`
        // listener above has already decided whether that request was the app's
        // own (recorded, fails the probe) or a cross-origin one the sandbox/proxy
        // reset (recorded separately and reported, but not failing).  Keeping
        // both would double-count the same event as one actionable line and one
        // opaque one — and the opaque one used to be the ONLY one, which is how
        // an environment-level reset of a CDN URL the leg does not need read as
        // "the generated Flutter app is broken".
        const t = m.text();
        if (
          m.type() === "error" &&
          !/favicon/i.test(t) &&
          !/status of 404/.test(t) &&
          !/Failed to load resource/.test(t)
        ) {
          errors.push(`console: ${t}`);
        }
      });
      try {
        const text = await renderRoute(page, origin, probe.route, probe.expect);
        const missing = probe.judge ? [] : probe.expect.filter((e) => !text.includes(e));
        const bad = api.filter((r) => r.status >= 400);
        const why = [];
        if (probe.judge) {
          const wrong = probe.judge(text);
          if (wrong.length) why.push(`${wrong.join(", ")} — accessible text was ${JSON.stringify(text.slice(0, 400))}`);
        }
        if (bad.length) why.push(`api errors: ${bad.map((r) => `${r.method} ${r.path} -> ${r.status}`).join(", ")}`);
        if (missing.length)
          why.push(`not rendered: ${missing.join(", ")} — accessible text was ${JSON.stringify(text.slice(0, 300))}`);
        if (errors.length) why.push(errors.slice(0, 3).join(" | "));
        // Cross-origin failures never decide the verdict, but they are printed
        // next to it either way: this leg is hermetic by construction
        // (`--no-web-resources-cdn`), so a cross-origin fetch at all is worth
        // seeing — it means either the environment injected one or the emitter
        // grew a remote dependency the header above says it must not have.
        const note = crossOrigin.length
          ? ` [cross-origin, not fatal: ${crossOrigin.slice(0, 3).join(" | ")}]`
          : "";
        results.push({
          name: probe.name,
          status: why.length ? "fail" : "pass",
          error: why.length ? why.join("; ") + note : note.trim(),
        });
      } catch (err) {
        results.push({ name: probe.name, status: "fail", error: String(err?.message ?? err) });
      } finally {
        await page.close().catch(() => {});
      }
    }
    return { results };
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    rmSync(genDir, { recursive: true, force: true });
  }
}

const only = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const corpus = JSON.parse(readFileSync(join(HERE, "corpus.json"), "utf8")).cases.filter(
  (c) => c.uiFlutter === true && (only.length === 0 || only.includes(c.name)),
);
if (corpus.length === 0) {
  process.stdout.write("no flutter UI cases selected\n");
  process.exit(1);
}

let pass = 0;
let fail = 0;
let errored = 0;
for (const c of corpus) {
  process.stdout.write(`\n▶ ${c.name}  (${c.ddd})\n`);
  let out;
  try {
    out = await runCase(c);
  } catch (err) {
    errored++;
    process.stdout.write(`  ERROR: ${err?.message ?? err}\n`);
    continue;
  }
  for (const r of out.results) {
    const ok = r.status === "pass";
    ok ? pass++ : fail++;
    process.stdout.write(`  ${ok ? "✓" : "✗"} [ui-flutter] ${r.name}\n`);
    // The note prints on a PASS too, not only on a failure: a cross-origin
    // request failure never decides the verdict, but "it passed and something
    // off-origin was refused" is exactly the observation a reader needs (the
    // leg is supposed to be hermetic).  A diagnostic shown only in the failing
    // branch is a diagnostic nobody reads on the run that mattered — §111.
    if (r.error) process.stdout.write(`      ${r.error}\n`);
  }
}

process.stdout.write(
  `\n${pass} passed, ${fail} failed${errored ? `, ${errored} cases errored` : ""}\n`,
);
process.exit(fail > 0 || errored > 0 ? 1 : 0);
