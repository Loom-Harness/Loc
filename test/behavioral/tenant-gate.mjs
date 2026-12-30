// Naming a tenant admits nobody, checked on the generated code of
// `tenant-gate.ddd` in a system with no membership: every route the app mounts
// answers 403 to a signed-in caller who names a tenant by `tenant: header` or
// `tenant: path`, and answers the caller the registry rung admits.  It reaches
// the file and event-stream routes, which a `.ddd` `test e2e` cannot.
//
//   node tenant-gate.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { startMockIssuer } from "./oidc-mock.mjs";
import { bearer } from "../support/bearer.mjs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const ACME = "00000000-0000-4000-8000-0000000000a1";
const GLOBEX = "00000000-0000-4000-8000-0000000000b2";
const NOTE = "00000000-0000-4000-8000-000000000011";
const SOURCES = { header: 'tenant: header "x-tenant"', path: 'tenant: path "org"' };

function appSource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
export { ANONYMOUS_ROUTES } from ${J(join(deplDir, "platform/auth/middleware.ts"))};

export async function migrate(pglite) {
  ${applyMigrationsStmt(deplDir)}
}

export function boot(pglite) {
  return bootApp(drizzle(pglite, { schema }));
}
`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const claimsOf = (id, role) =>
  bearer({ id, tenantId: "00000000-0000-4000-8000-00000000014b", role });

/** `method path` of `tenant` as `who`, the way the deployable takes the tenant's name. */
function requester(app, source) {
  return (who, org, method, path, { body, form, signal, headers } = {}) => {
    const role = who === "sam" ? "support" : "clerk";
    const prefix = source === "path" && org ? `/${org}` : "";
    return app.fetch(
      new Request(`http://x${prefix}${path}`, {
        method,
        signal,
        headers: {
          authorization: claimsOf(who, role),
          ...(source === "header" && org ? { "x-tenant": org } : {}),
          "x-access-reason": "tenant gate",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        body: form ?? (body !== undefined ? J(body) : undefined),
      }),
    );
  };
}

/** Every route the app mounts that asks for a signed-in caller. */
function signedInRoutes(app, anonymous) {
  const out = new Map();
  for (const r of app.routes) {
    if (r.method === "ALL") continue;
    const spelled = `${r.method} ${r.path.replace(/:([A-Za-z]+)(\{[^}]*\})?/g, "{$1}")}`;
    // `/__test/reset` is mounted behind its own secret, under TEST_RESET only.
    if (anonymous.has(spelled) || r.path.startsWith("/__test")) continue;
    out.set(spelled, [r.method, r.path.replace(/:[A-Za-z]+(\{[^}]*\})?/g, NOTE)]);
  }
  return out;
}

async function run(mod, source) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name: `${source}: ${name}`, ok: !!ok, detail });
  const abort = new AbortController();
  let stop;
  try {
    await mod.migrate(pglite);
    const booted = await mod.boot(pglite);
    stop = booted.stop;
    const send = requester(booted.app, source);
    const json = async (res) => {
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };

    const routes = signedInRoutes(booted.app, mod.ANONYMOUS_ROUTES);
    for (const needed of [
      "GET /api/notes",
      "POST /api/notes",
      "GET /api/notes/{id}/history",
      "POST /api/workflows/jot",
      "GET /api/projections/note_touches",
      "POST /api/files",
      "GET /api/files/{key}",
      "GET /api/realtime/events",
      "GET /api/auth/me",
    ]) {
      check(`the walk reaches ${needed}`, routes.has(needed), [...routes.keys()]);
    }
    for (const org of [GLOBEX, ACME]) {
      const admitted = [];
      for (const [label, [method, path]] of routes) {
        const res = await send("ann", org, method, path, {
          ...(method === "GET" || method === "DELETE" ? {} : { body: {} }),
          signal: abort.signal,
        });
        if (res.status !== 403) admitted.push(`${label} -> ${res.status}`);
        void res.body?.cancel().catch(() => undefined);
      }
      check(
        `a caller who only names ${org === GLOBEX ? "globex" : "acme"} is refused on all ${routes.size} routes`,
        admitted.length === 0,
        admitted,
      );
    }
    if (source === "path") {
      // The header the path rewrite carries the tenant in is never the client's.
      const spoofed = await json(
        await send("ann", undefined, "GET", "/api/notes", { headers: { "x-tenant-from-path": GLOBEX } }),
      );
      check("a client cannot send the path's org header itself", spoofed.body?.total === 0, spoofed);
    }

    // The caller the registry rung admits, on the same routes.
    const before = await json(await send("sam", GLOBEX, "GET", "/api/notes"));
    check(
      "the admitted caller reads the org, which the refused writes left alone",
      before.status === 200 && before.body.total === 1 && before.body.items[0].text === "globex only",
      before,
    );
    const stream = await send("sam", GLOBEX, "GET", "/api/realtime/events", { signal: abort.signal });
    let frames = "";
    const reader = stream.body.getReader();
    void (async () => {
      const decoder = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ done: true }));
        if (done) return;
        frames += decoder.decode(value, { stream: true });
      }
    })();
    const made = await json(await send("sam", GLOBEX, "POST", "/api/notes", { body: { text: "hi" } }));
    check("the admitted caller writes", made.status === 201, made);
    const touched = await send("sam", GLOBEX, "POST", `/api/notes/${made.body.id}/touch`, { body: {} });
    check("the admitted caller runs an operation", touched.status === 204, touched.status);
    for (let i = 0; i < 100 && !frames.includes("event: NoteTouched"); i += 1) await sleep(20);
    check(
      "the admitted caller receives the org's event on the stream",
      stream.status === 200 && frames.includes("event: NoteTouched"),
      { status: stream.status, frames },
    );
    for (const path of [
      `/api/notes/${made.body.id}`,
      `/api/notes/${made.body.id}/history`,
      "/api/projections/note_touches",
      `/api/orgs/${GLOBEX}`,
      "/api/auth/me",
    ]) {
      const res = await send("sam", GLOBEX, "GET", path);
      check(`the admitted caller reads ${path.replace(made.body.id, "{id}")}`, res.status === 200, res.status);
    }
    const jot = await send("sam", GLOBEX, "POST", "/api/workflows/jot", { body: { text: "jot" } });
    check("the admitted caller starts a workflow", jot.status >= 200 && jot.status < 300, jot.status);
    const form = new FormData();
    form.set("file", new File(["bytes"], "a.txt", { type: "text/plain" }));
    const up = await json(await send("sam", GLOBEX, "POST", "/api/files", { form }));
    check("the admitted caller uploads a file", up.status === 201, up);
    // The address names the tenant itself, under `path` as its first segment.
    const at = source === "path" ? undefined : GLOBEX;
    const down = await send("sam", at, "GET", up.body?.url ?? "/api/files/none");
    check(
      "the admitted caller downloads it",
      down.status === 200 && (await down.text()) === "bytes",
      down.status,
    );
    const stranger = await send("ann", at, "GET", up.body?.url ?? "/api/files/none");
    check("a caller who only names the org does not", stranger.status === 403, stranger.status);
    void reader.cancel().catch(() => undefined);
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    abort.abort();
    if (stop) await stop().catch(() => undefined);
    await pglite.close().catch(() => undefined);
  }
  return checks;
}

/** The checks of `tenant-gate.ddd`. */
export const runTenantGateChecks = () => runPerTenantSource("tenant-gate", SOURCES, run);

/** Generate `<name>.ddd` once per `tenant:` source, bundle, `run` it; returns the
 *  checks. */
export async function runPerTenantSource(name, sources, run) {
  const checks = [];
  const model = readFileSync(join(HERE, `${name}.ddd`), "utf8");
  if (!model.includes(SOURCES.header)) throw new Error(`${name}.ddd has no header source`);
  process.env.LOG_LEVEL ??= "silent";
  for (const [source, clause] of Object.entries(sources)) {
    const genDir = mkdtempSync(join(tmpdir(), `loom-${name}-${source}-`));
    const workDir = join(HERE, ".work", `${name}-${source}`);
    mkdirSync(workDir, { recursive: true });
    const before = process.env.BOOKS_FILES_DIR;
    process.env.BOOKS_FILES_DIR = join(genDir, "files");
    try {
      const ddd = join(genDir, "model.ddd");
      writeFileSync(ddd, model.replace(SOURCES.header, clause));
      execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", ddd, "-o", genDir], { stdio: "pipe" });
      const entry = join(workDir, "app.mts");
      writeFileSync(entry, appSource(join(genDir, "d")));
      const bundle = join(workDir, `app-${Date.now()}.mjs`);
      await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
      checks.push(...(await run(await import(pathToFileURL(bundle).href), source)));
    } finally {
      if (before === undefined) delete process.env.BOOKS_FILES_DIR;
      else process.env.BOOKS_FILES_DIR = before;
      rmSync(genDir, { recursive: true, force: true });
    }
  }
  return checks;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runTenantGateChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} tenant-gate checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
