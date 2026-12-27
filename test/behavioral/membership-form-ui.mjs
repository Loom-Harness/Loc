// A membership's invite form, filled in a browser: the role is a select over the
// declared roles, and a blank or malformed input is refused at its field before
// any request.  Fixture `membership-form-ui.ddd`, spec
// `membership-form-ui.pw.ts`, stack `ui-stack.mjs`.
//
// Usage:  npm ci  (in this dir, once) ; node membership-form-ui.mjs
// Exit non-zero on any failed assertion or a boot error.

import { createServer } from "node:net";
import { startLoginIssuer } from "./oidc-mock.mjs";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { playwrightFallbackArgs } from "./browser-fallback.mjs";
import {
  buildFrontend,
  buildServerModule,
  findFrontendDeployable,
  findNodeDeployable,
  outcomesFromPlaywrightJson,
  REPO,
} from "./ui-stack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DDD = join(HERE, "membership-form-ui.ddd");
const SPEC = join(HERE, "membership-form-ui.pw.ts");
const WORK = join(HERE, ".work-membership-form-ui");
process.env.LOG_LEVEL ??= "warn";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

/** A port nothing listens on. */
function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer().once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

async function main() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-membership-form-ui-"));
  mkdirSync(WORK, { recursive: true });
  let server;
  let issuer;
  let failures = 0;
  try {
    process.stdout.write(`▶ generating ${DDD}\n`);
    execFileSync("node", [join(REPO, "bin/cli.js"), "scaffold", DDD, "-o", genDir], { stdio: "pipe" });
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", DDD, "-o", genDir], {
      stdio: "pipe",
    });
    const frontendDir = findFrontendDeployable(genDir);
    const deplDir = findNodeDeployable(genDir);
    const e2eDir = join(frontendDir, "e2e");

    process.stdout.write("▶ building the generated frontend\n");
    const distDir = buildFrontend(frontendDir, {
      log: (m) => process.stdout.write(`    ${m}`),
    });

    // The emitted suite signs in at the provider's login page; the handshake
    // reads its redirect URIs when the bundle loads, so the port comes first.
    issuer = await startLoginIssuer();
    const port = await freePort();
    Object.assign(process.env, issuer.env, {
      OIDC_REDIRECT_URI: `http://127.0.0.1:${port}/api/auth/callback`,
      OIDC_POST_LOGIN_REDIRECT: `http://127.0.0.1:${port}/`,
      SECURE_TRANSPORT: "off",
    });
    const { startServer } = await buildServerModule(deplDir, WORK);
    server = await startServer({ distDir, port });
    const base = `http://127.0.0.1:${server.port}`;
    process.stdout.write(`    stack on :${server.port}\n`);

    // The spec is hand-authored, so it is COPIED in rather than emitted —
    // renamed on the way so the repo's vitest run never discovers it.
    copyFileSync(SPEC, join(e2eDir, "membership-form-ui.spec.ts"));

    process.stdout.write("▶ driving the page in a browser\n");
    execFileSync(npm, ["install", "--no-audit", "--no-fund"], { cwd: e2eDir, stdio: "pipe" });
    execFileSync(npx, ["playwright", "install", "--with-deps", "chromium"], {
      cwd: e2eDir,
      stdio: "pipe",
    });
    const reportFile = join(WORK, "report.json");
    // ASYNC spawn — `spawnSync` would block the event loop and freeze the
    // in-process server, so every request from the browser would hang.
    await new Promise((res) => {
      const cp = spawn(npx, ["playwright", "test", ...playwrightFallbackArgs(e2eDir), "--reporter=list,json"], {
        cwd: e2eDir,
        stdio: "inherit",
        env: {
          ...process.env,
          E2E_BASE_URL: base,
          PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile,
        },
      });
      cp.on("exit", res);
    });
    if (!existsSync(reportFile)) throw new Error("Playwright produced no JSON report");
    const results = outcomesFromPlaywrightJson(JSON.parse(readFileSync(reportFile, "utf8")));
    if (results.length === 0) throw new Error("Playwright ran no specs");
    for (const r of results) {
      const ok = r.status === "pass";
      if (!ok) failures++;
      process.stdout.write(`  ${ok ? "✓" : "✗"} ${r.name}\n`);
      if (!ok && r.error) {
        const lines = String(r.error)
          .replace(/\[[0-9;]*m/g, "")
          .split("\n")
          .slice(0, 6);
        process.stdout.write(`      ${lines.join("\n      ")}\n`);
      }
    }
  } finally {
    if (server) await server.close().catch(() => {});
    await issuer?.stop();
    rmSync(genDir, { recursive: true, force: true });
  }

  process.stdout.write(`\n${failures === 0 ? "PASS" : `FAIL (${failures} spec(s))`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stdout.write(`ERROR: ${err?.stack ?? err}\n`);
  process.exit(1);
});
