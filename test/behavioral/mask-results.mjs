// How a masked value may leave a handler, checked on the generated node code of
// `mask-results.ddd` against PGlite.  Each check names what it rests on:
//
//   copy        a record built from unmasked members carries no masked value
//   gated       a result that copies the masked value answers 403 to a caller
//               the mask refuses                          → the handler's `requires`
//   permitted   and the value to a caller it admits
//   response    a returned aggregate is redacted            → its serializer
//
//   node mask-results.mjs        (from test/behavioral, after `npm ci`)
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
    const send = async (method, path, body, permissions = []) => {
      const res = await app.fetch(new Request("http://x" + path, {
        method,
        headers: {
          "content-type": "application/json",
          authorization: bearer({ id: "u1", role: "r", permissions }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      return { status: res.status, body: await res.text() };
    };
    const holder = ["shop.unmask"];
    const made = await send("POST", "/api/products", { name: "Lamp", cost: 4321 }, holder);
    const id = JSON.parse(made.body).id;

    const card = await send("GET", "/api/card/" + id);
    check("copy: a record of unmasked members answers without the masked value",
      card.status === 200 && card.body.includes("Lamp") && !card.body.includes("4321"), card);

    const refused = await send("GET", "/api/cost/" + id);
    check("gated: a caller the mask refuses gets 403 from the copying handler",
      refused.status === 403 && !refused.body.includes("4321"), refused);

    const allowed = await send("GET", "/api/cost/" + id, undefined, holder);
    check("permitted: a caller the mask admits gets the value",
      allowed.status === 200 && allowed.body.includes("4321"), allowed);

    const whole = await send("GET", "/api/whole/" + id);
    check("response: a returned aggregate is redacted",
      whole.status === 200 && JSON.parse(whole.body).cost === null, whole);

    const row = "/api/products/" + id;
    const seen = await send("GET", row, undefined, holder);
    const hidden = await send("GET", row);
    check("derived: a value computed from it through a function is redacted with it",
      JSON.parse(seen.body).band === "premium" && JSON.parse(hidden.body).band === null, { seen, hidden });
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
export async function runMaskResultChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-mask-results-"));
  const workDir = join(HERE, ".work", "mask-results");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "mask-results.ddd");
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
  const checks = await runMaskResultChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} mask-result checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
