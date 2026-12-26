// The shell-parity gate: one accessibility-landmark snapshot of the generated
// app shell per target, all equal to ONE golden (owner ruling 354).
//
//   node run-shell-parity.mjs [target ...]      targets: react vue svelte angular feliz flutter heex
//   FLUTTER=/path/to/flutter                    SDK override (default: `flutter` on PATH)
//   LOOM_SHELL_PARITY_OUT=<dir>                 keep the per-target snapshots + timings there
//
// Per target: generate the showcase (oidc-login-shell-ui.ddd) →
// build the frontend with ITS OWN toolchain (the same build recipes as
// run-ui.mjs / run-ui-flutter.mjs / run-heex-ui.mjs) → serve the bundle →
// open it in headless Chromium signed in (the session probe is
// stubbed, so no backend boots and the shell renders the same way
// everywhere) → take `ariaSnapshot()` of the page → normalise
// (shell-parity.mjs) → judge against the golden and the waiver table.
//
// Flutter renders to a canvas; its accessibility tree exists only once the
// engine's `flt-semantics-placeholder` is clicked, so this runner clicks it and
// reports what that costs.  Exit code is non-zero if any target fails.

import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { chromiumLaunchOptions } from "./browser-fallback.mjs";
import { applyFrontend } from "./frontend-fixture.mjs";
import { judgeShell, normalizeAriaSnapshot, SHELL_TARGETS, SHOWCASE, WAIVERS } from "./shell-parity.mjs";
import { buildFrontend, findDistRoot } from "./ui-stack.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(HERE, "..", "..");
const FIXTURE = join(HERE, "shell-parity");
const FLUTTER = process.env.FLUTTER || "flutter";
const OUT = process.env.LOOM_SHELL_PARITY_OUT;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".wasm": "application/wasm", ".map": "application/json" };

const PRINCIPAL = { id: "demo", role: "user" };

function serveStatic(root) {
  const server = createServer((req, res) => {
    const p = new URL(req.url, "http://localhost").pathname;
    let file = join(root, normalize(p));
    if (!file.startsWith(root) || !existsSync(file) || p.endsWith("/")) {
      if (extname(p)) { res.writeHead(404); res.end("not found"); return; }
      file = join(root, "index.html"); // SPA fallback
    }
    const buf = readFileSync(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(buf);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ port: server.address().port, close: () => server.close() })));
}

/** Signed-in, backend-less: the session probe answers a principal and every other
 *  call under `/api` or `/auth` answers an empty list.  Everything else (the
 *  bundle, fonts, CanvasKit's wasm) passes through to the static server. */
async function stubBackend(page) {
  await page.route("**/*", (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname.endsWith("/auth/me")) return route.fulfill({ json: PRINCIPAL });
    if (pathname === "/api" || pathname.startsWith("/api/") || pathname.startsWith("/auth/")) {
      return req.resourceType() === "eventsource" ? route.abort() : route.fulfill({ json: [] });
    }
    return route.continue();
  });
}

async function build(target, genDir) {
  const t0 = Date.now();
  const dir = join(genDir, "web");
  let dist;
  if (target === "flutter") {
    execFileSync(FLUTTER, ["pub", "get"], { cwd: dir, stdio: "pipe" });
    execFileSync(FLUTTER, ["build", "web", "--release", "--no-web-resources-cdn"], { cwd: dir, stdio: "pipe", timeout: 1_200_000 });
    dist = findDistRoot(dir);
  } else {
    dist = buildFrontend(dir, { log: () => {} });
  }
  return { dist, buildMs: Date.now() - t0 };
}

async function snapshot(browser, target, origin) {
  const page = await browser.newPage();
  await stubBackend(page);
  const t0 = Date.now();
  await page.goto(`${origin}/`, { waitUntil: "load" });
  if (target === "flutter") {
    await page.waitForFunction(() => !!document.querySelector("flt-semantics-placeholder"), null, { timeout: 120_000, polling: 250 });
    await page.evaluate(() => document.querySelector("flt-semantics-placeholder").click());
    await page.waitForFunction(() => !!document.querySelector("flt-semantics"), null, { timeout: 60_000, polling: 250 });
    // No landmark is what the waiver expects, so an app that never paints would match it.
    await page.getByRole("heading", { name: "Shop" }).waitFor({ timeout: 60_000 });
  } else {
    await page.waitForFunction(() => document.body.innerText.trim().length > 0, null, { timeout: 60_000, polling: 250 });
  }
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(1500); // let the shell + first route settle
  const yaml = await page.locator("body").ariaSnapshot();
  const ms = Date.now() - t0;
  await page.close();
  return { yaml, ms };
}

/** LiveView boots through run-heex-ui.mjs (postgres + mix + the assets build);
 *  its `shell` case dumps the ARIA snapshot this runner then judges. */
function runHeex(outDir) {
  const t0 = Date.now();
  execFileSync("node", [join(HERE, "run-heex-ui.mjs"), "shell"], {
    stdio: "inherit",
    env: { ...process.env, LOOM_SHELL_PARITY_OUT: outDir },
    timeout: 3_600_000,
  });
  return { yaml: readFileSync(join(outDir, "heex.aria.yml"), "utf8"), buildMs: Date.now() - t0, snapshotMs: 0 };
}

async function runTarget(browser, target, work) {
  if (target === "heex") return runHeex(outDir);
  const dddPath = join(work, `${target}.ddd`);
  writeFileSync(dddPath, applyFrontend(readFileSync(join(HERE, SHOWCASE), "utf8"), target));
  const genDir = join(work, `gen-${target}`);
  execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", dddPath, "-o", genDir], { stdio: "pipe" });
  const { dist, buildMs } = await build(target, genDir);
  const srv = await serveStatic(dist);
  try {
    const { yaml, ms } = await snapshot(browser, target, `http://127.0.0.1:${srv.port}`);
    return { yaml, buildMs, snapshotMs: ms };
  } finally {
    srv.close();
  }
}

const requested = process.argv.slice(2);
const targets = requested.length ? requested : SHELL_TARGETS;
const golden = readFileSync(join(FIXTURE, "shell.landmarks.txt"), "utf8");
const today = new Date().toISOString().slice(0, 10);
const work = mkdtempSync(join(tmpdir(), "loom-shell-parity-"));
const outDir = OUT ?? work;
mkdirSync(outDir, { recursive: true });

// The full chromium build, not `headless_shell`: Flutter's CanvasKit needs a real
// WebGL context, and swiftshader provides it on a GPU-less runner.
const browser = await chromium.launch({
  channel: "chromium",
  args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
  ...chromiumLaunchOptions(chromium.executablePath()),
});
let failed = 0;
for (const target of targets) {
  let actual = null;
  let timing = "";
  try {
    const r = await runTarget(browser, target, work);
    writeFileSync(join(outDir, `${target}.aria.yml`), r.yaml);
    actual = normalizeAriaSnapshot(r.yaml);
    writeFileSync(join(outDir, `${target}.landmarks.txt`), actual);
    timing = ` [build ${(r.buildMs / 1000).toFixed(0)}s, load→snapshot ${(r.snapshotMs / 1000).toFixed(1)}s]`;
  } catch (e) {
    console.error(`${target}: could not produce a snapshot: ${String(e?.message ?? e).split("\n")[0]}`);
  }
  const v = judgeShell(target, actual, golden, today, WAIVERS);
  if (v.ok) console.log(`ok   ${v.note}${timing}`);
  else { failed++; console.error(`FAIL ${v.problem}${timing}`); }
}
await browser.close();
console.log(`snapshots in ${outDir}`);
process.exit(failed ? 1 : 0);
