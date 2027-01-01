// A request is held to the rule of the route that answers it, checked on the
// generated node code of `route-match.ddd` against PGlite: two of its paths fit
// a second route's pattern, one of a route with another rule.  Every spelling a
// client can send is tried with no token and with one.
//
//   node route-match.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";
import { generateWithHelpers } from "./whole-helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};

const ID = "00000000-0000-4000-8000-000000000001";

export async function run() {
  const pglite = new PGlite();
  let booted;
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    booted = await bootApp(db, { infra: "in-process" });
    // [status with no token, status with one]
    const ask = async (method, path) => {
      const out = [];
      for (const headers of [{}, { authorization: bearer({ id: "ann" }) }]) {
        const r = await booted.app.fetch(new Request("http://x" + path, { method, headers }));
        await r.body?.cancel();
        out.push(r.status);
      }
      return out;
    };
    const holds = async (name, method, path, want) => {
      const got = await ask(method, path);
      check(name, got.join() === want.join(), { path, got, want });
    };

    await holds("anonymous pattern: its own path answers without a token", "GET", "/api/notices/" + ID, [404, 404]);
    await holds("anonymous pattern: a signed-in route whose path fits it asks for a token", "GET", "/api/notices/summary", [401, 200]);
    await holds("anonymous pattern: so does its HEAD, which no route serves", "HEAD", "/api/notices/summary", [401, 405]);
    await holds("signed-in pattern: its own path asks for a token", "GET", "/api/tasks/" + ID, [401, 404]);
    await holds("signed-in pattern: an anonymous route whose path fits it answers without one", "GET", "/api/tasks/open", [200, 200]);
    await holds("another verb on the anonymous pattern is no anonymous route", "DELETE", "/api/notices/" + ID, [401, 404]);

    // The pattern declared first: whichever route answers, its own rule held.
    for (const path of ["/api/signs/summary", "/api/keys/open"]) {
      const r = await booted.app.fetch(new Request("http://x" + path));
      const text = r.status === 200 ? (await r.json()).text : null;
      check("pattern declared first: no signed-in route answers without a token at " + path,
        r.status === 401 || (r.status === 200 && text === "anonymous"), { status: r.status, text });
    }

    // The fixed path answers whatever the declared order, under its own rule.
    const told = async (path, headers = { authorization: bearer({ id: "ann" }) }) =>
      (await (await booted.app.fetch(new Request("http://x" + path, { headers }))).text());
    for (const [path, want, status] of [
      ["/api/signs/exit", '{"text":"anonymous"}', [200, 200]],
      ["/api/signs/summary", '{"text":"signed-in"}', [401, 200]],
      ["/api/signs/total", '{"text":"total"}', [401, 200]],
      ["/api/keys/exit", '{"text":"signed-in"}', [401, 200]],
      ["/api/keys/open", '{"text":"anonymous"}', [200, 200]],
      ["/api/projections/x", '{"text":"report x"}', [200, 200]],
      ["/api/projections/task_board", '"items":[]', [401, 200]],
    ]) {
      const got = await told(path);
      check("declared order: " + path + " is answered by its own route", got.includes(want), { got, want });
      await holds("declared order: " + path + " is held to its own rule", "GET", path, status);
    }

    // A written pattern takes no request a route of the generator's own fits.
    const PATTERN = /"text":"(slug|place|area|deep) /;
    for (const [path, want] of [
      ["/api/shop", '{"text":"slug shop"}'],
      ["/api/shop/orders", '{"text":"area shop"}'],
      ["/api/orders/shop/other", '{"text":"place shop other"}'],
      ["/api/orders/shop/other/part", '{"text":"deep shop"}'],
    ]) {
      const got = await told(path);
      check("written pattern: " + path + " is its own", got.includes(want), { got, want });
    }
    for (const [path, status] of [
      ["/api/audit_entries/board", 200],
      ["/api/audit_entries/board/" + ID, 404],
      ["/api/orders", 200],
      ["/api/orders/" + ID, 404],
      ["/api/orders/" + ID + "/history", 404],
      ["/api/files/none", 404],
      ["/api/auth/me", 200],
      ["/api/realtime/events", 200],
      ["/health", 200],
    ]) {
      const r = await booted.app.fetch(new Request("http://x" + path, { headers: { authorization: bearer({ id: "ann" }) } }));
      const stream = (r.headers.get("content-type") ?? "").includes("event-stream");
      const text = stream ? "" : await r.text();
      if (stream) await r.body?.cancel();
      check("the generator's own route answers " + path, r.status === status && !PATTERN.test(text), { status: r.status, text });
    }

    // No other spelling of the path reaches the handler without a token.
    for (const path of ["/api/notices/%73ummary", "/api/notices/summary/", "/api/notices//summary", "/api/notices/x%2F..%2Fsummary",
      "/api/notices/%2e/summary", "/api/notices/summary%20", "/api/NOTICES/summary", "/api/notices/Summary", "/api%2Fnotices/summary",
      "/notices/summary", "/api/tasks/%2e%2e/notices/summary", "/api/notices/summary?x=1", "/api/notices/summary;x"]) {
      for (const method of ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]) {
        const [status] = await ask(method, path);
        const answered = status < 300 && method !== "OPTIONS";
        if (answered) check("spelling: " + method + " " + path, false, { status });
      }
    }
    check("spelling: none of the other spellings is answered without a token", !checks.some((c) => c.name.startsWith("spelling: ") && !c.ok), null);
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await booted?.stop();
    await pglite.close();
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runRouteMatchChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-route-match-"));
  const workDir = join(HERE, ".work", "route-match");
  mkdirSync(workDir, { recursive: true });
  try {
    const model = readFileSync(join(HERE, "route-match.ddd"), "utf8");
    const app = join(genDir, "app");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, "route-match.ddd"), "-o", app], { stdio: "pipe" });
    const deplDir = join(app, "d");
    // With every helper: each app holds the ones its own code reads.
    const middleware = async (name, text) => {
      const src = join(genDir, `${name}.ddd`);
      writeFileSync(src, text);
      await generateWithHelpers(src, join(genDir, name));
      return readFileSync(join(genDir, name, "d", "platform/auth/middleware.ts"), "utf8");
    };
    const drizzle = await middleware("drizzle", model);
    // The change audit renders on Drizzle only.
    const mikro = await middleware("mikroorm", model.replace("platform: node", "platform: node { persistence: mikroorm }").replace(", is changeAudited", ""));
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    return [
      ...(await run()),
      { name: "MikroORM: the app has the same middleware", ok: mikro === drizzle, detail: null },
    ];
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runRouteMatchChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} route-match checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
