// Request dedupe on every command, checked on the generated node code of
// `request-dedupe.ddd` against PGlite.  Each check names what it rests on:
//
//   replay       a repeated key with the same request answers the first
//                answer and runs nothing                → the key store on an uncalled deployable
//   mismatch     the same key with another body answers 422   → the stored request hash
//   query        the same key with another query answers 422  → the query is hashed
//   other-caller the same key from another caller answers 403 → the caller scope
//   changed-claims the same user with another role answers 403 → the scope is the
//                whole principal
//   unkeyed      a request without the header runs every time
//
//   node request-dedupe.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { startMockIssuer } from "./oidc-mock.mjs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

function entrySource(dir) {
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { createApp } from ${J(join(dir, "host/app.ts"))};
import { registerOidcVerifier } from ${J(join(dir, "platform/auth/oidc.ts"))};

export async function run() {
  const db = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    ${applyMigrationsStmt(dir, "db")}
    registerOidcVerifier();
    const app = createApp(drizzle(db, { schema }));
    const send = async (path, body, { key, user = "u1", role = "admin" } = {}) => {
      const res = await app.fetch(new Request("http://x" + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: bearer({ id: user, role }),
          ...(key ? { "idempotency-key": key } : {}),
        },
        body: JSON.stringify(body),
      }));
      return { status: res.status, body: await res.text() };
    };
    const rows = async (code) =>
      (await db.query("select total from counters.counters where code = $1", [code])).rows;

    const first = await send("/api/counters", { code: "R1" }, { key: "k1" });
    const again = await send("/api/counters", { code: "R1" }, { key: "k1" });
    check("replay: a repeated create answers the first answer and creates one row",
      first.status === 201 && again.status === 201 && first.body === again.body && (await rows("R1")).length === 1,
      { first, again, rows: await rows("R1") });

    const id = JSON.parse(first.body).id;
    const bump = () => send("/api/counters/" + id + "/bump", { by: 2 }, { key: "k2" });
    const b1 = await bump();
    const b2 = await bump();
    check("replay: a repeated operation runs once",
      b1.status === 204 && b2.status === 204 && (await rows("R1"))[0].total === 2,
      { b1, b2, rows: await rows("R1") });

    const mismatch = await send("/api/counters", { code: "R2" }, { key: "k1" });
    check("mismatch: the same key with a different body answers 422",
      mismatch.status === 422 && (await rows("R2")).length === 0, mismatch);

    const query = await send("/api/counters?x=1", { code: "R1" }, { key: "k1" });
    check("query: the same key with a different query string answers 422", query.status === 422, query);

    const stranger = await send("/api/counters", { code: "R1" }, { key: "k1", user: "u2" });
    check("other-caller: another caller presenting the key answers 403 and runs nothing",
      stranger.status === 403 && JSON.parse(stranger.body).code === "problem.request-key-taken" && (await rows("R1")).length === 1, stranger);

    const demoted = await send("/api/counters", { code: "R1" }, { key: "k1", role: "viewer" });
    check("changed-claims: the same user with another role is refused the stored answer",
      demoted.status === 403 && !demoted.body.includes(id), demoted);

    await send("/api/counters", { code: "U1" });
    await send("/api/counters", { code: "U1" });
    check("unkeyed: a request without the header runs every time", (await rows("U1")).length === 2,
      await rows("U1"));
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await db.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runRequestDedupeChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-dedupe-"));
  const workDir = join(HERE, ".work", "request-dedupe");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "request-dedupe.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(genDir, "api")));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runRequestDedupeChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} request-dedupe checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
