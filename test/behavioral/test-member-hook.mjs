// The test hook that seats a member (`as { role: … }` where roles are
// memberships), on the booted app of the `test-members` corpus fixture.  Its
// route writes a membership past the domain, so an app started as it ships
// must not have it:
//
//   shipped   no TEST_RESET: the route answers 404 and writes nothing
//   no token  TEST_RESET=1 alone: the same
//   refused   both set: a missing or wrong token answers 403 and writes nothing
//   served    the right token seats the member
//
//   node test-member-hook.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withAuthBlock } from "../../scripts/codemod-auth-block.mjs";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const HOOK = "/__test/member";
const TOKEN = "test-member-hook-token";

const appSource = (deplDir) => `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

export async function migrate(pglite) {
  ${applyMigrationsStmt(deplDir)}
}

export function boot(pglite) {
  return bootApp(drizzle(pglite, { schema }));
}
`;

/** Run `fn` with exactly these two switches in the environment. */
async function under({ reset, token }, fn) {
  const keys = { TEST_RESET: reset, TEST_RESET_TOKEN: token };
  const before = Object.fromEntries(Object.keys(keys).map((k) => [k, process.env[k]]));
  const put = (values) => {
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  put(keys);
  try {
    return await fn();
  } finally {
    put(before);
  }
}

async function run(mod) {
  const { PGlite } = await import("@electric-sql/pglite");
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  for (const [name, env, sent, status] of [
    ["an app started as it ships", {}, TOKEN, 404],
    ["the switch without a token", { reset: "1" }, "", 404],
    ["a token without the switch", { token: TOKEN }, TOKEN, 404],
    ["no token on the request", { reset: "1", token: TOKEN }, undefined, 403],
    ["a wrong token", { reset: "1", token: TOKEN }, "wrong", 403],
    ["the right token", { reset: "1", token: TOKEN }, TOKEN, 200],
  ]) {
    const pglite = new PGlite();
    let stop;
    try {
      await mod.migrate(pglite);
      const booted = await under(env, () => mod.boot(pglite));
      stop = booted.stop;
      const res = await booted.app.fetch(
        new Request(`http://x${HOOK}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(sent === undefined ? {} : { "x-test-reset-token": sent }),
          },
          body: J({ user: "eve", tenant: "00000000-0000-4000-8000-0000000000a1", role: "admin", email: null }),
        }),
      );
      check(`${name}: ${status}`, res.status === status, { status: res.status, body: await res.text() });
      const held = (await pglite.query(`select role, status from sales.members where "user" = 'eve'`)).rows;
      check(
        `${name}: ${status === 200 ? "the member is seated" : "no membership is written"}`,
        status === 200 ? held.length === 1 && held[0].role === "admin" && held[0].status === "active" : held.length === 0,
        held,
      );
    } catch (err) {
      check(`${name}: harness`, false, err instanceof Error ? err.stack : String(err));
    } finally {
      if (stop) await stop().catch(() => undefined);
      await pglite.close().catch(() => undefined);
    }
  }
  return checks;
}

/** Generate, bundle, run; returns the checks. */
export async function runTestMemberHookChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-test-member-hook-"));
  const workDir = join(HERE, ".work", "test-member-hook");
  mkdirSync(workDir, { recursive: true });
  process.env.LOG_LEVEL ??= "silent";
  try {
    const ddd = join(genDir, "model.ddd");
    const model = readFileSync(join(REPO, "test/fixtures/corpus/test-members.ddd"), "utf8");
    writeFileSync(ddd, withAuthBlock(model.replaceAll("__PLATFORM__", "node")));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", ddd, "-o", join(genDir, "out")], { stdio: "pipe" });
    const entry = join(workDir, "app.mts");
    writeFileSync(entry, appSource(join(genDir, "out", "d")));
    const bundle = join(workDir, `app-${Date.now()}.mjs`);
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    return await run(await import(pathToFileURL(bundle).href));
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await startMockIssuer();
  const checks = await runTestMemberHookChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${J(c.detail)}\n`);
  }
  process.exit(checks.length === 0 || checks.some((c) => !c.ok) ? 1 : 0);
}
