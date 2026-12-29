// What two readers hand out when a mask refuses the caller, checked on the
// generated node code of two corpus fixtures against PGlite:
//
//   event stream   `event-stream`: a stored event's masked field answers null,
//                  through the route                     → the stream's serializer
//   read port      `sibling-read-two-databases`: the row a producer hands to a
//                  context of another database holds no masked value, for a
//                  field and for a function over one    → the port itself
//
// The port is called as its reader calls it.  Its answer never reaches the wire
// as it is: the reader checks `hidden` and answers null, so a route shows the
// same response whether or not the port gave the value away.
//
//   node masked-readers.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { startMockIssuer } from "./oidc-mock.mjs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withAuthBlock } from "../../scripts/codemod-auth-block.mjs";
import { applyMigrationsStmt, databasesOfDeployable, MIGRATOR_IMPORT } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

const EVENT_STREAM = `
    const holder = { id: "u1", role: "agent", permissions: ["ops.manage"] };
    const made = await send("POST", "/api/cards", holder, { label: "gold", pin: "4321" });
    const path = "/api/cards/" + JSON.parse(made.body).id + "/events";
    const element = (r) => JSON.parse(r.body).items[0];
    const seen = await send("GET", path, holder);
    check("event stream: a caller the mask admits reads the stored field",
      seen.status === 200 && element(seen).pin === "4321", seen);
    const hidden = await send("GET", path, { ...holder, permissions: [] });
    check("event stream: a caller it refuses reads null, and the other fields",
      hidden.status === 200 && element(hidden).pin === null && element(hidden).label === "gold"
        && element(hidden).version === 1 && !hidden.body.includes("4321"), hidden);`;

const READ_PORT = `
    const manager = { id: "mona", tenantId: "00000000-0000-4000-8000-0000000000a1", role: "manager" };
    const made = await send("POST", "/api/customers", manager, { name: "Ada", email: "ada@acme.test" });
    const id = JSON.parse(made.body).id;
    const read = (claims) =>
      withWork((name) => onDatabase(name, db), principalScope({ isSystem: false, operatingTenant: claims.tenantId, ...claims }, claims.tenantId), quiet, async (work) => {
        const { rows, hidden } = await customersReadPort.customerByIds(work, [id]);
        return { row: rows.get(id), hidden: [...hidden].sort() };
      });
    const seen = await read(manager);
    check("read port: a caller the mask admits gets the member and the function over it",
      seen.row?.email === "ada@acme.test" && seen.row.contact() === "ada@acme.test"
        && seen.hidden.length === 0, seen);
    const refused = await read({ ...manager, id: "cleo", role: "clerk" });
    check("read port: a caller it refuses gets neither, and both are listed as hidden",
      refused.row?.name === "Ada" && refused.row.email === null && refused.row.contact === null
        && J(refused.hidden) === J(["contact()", "email"]), refused);`;

const CASES = [
  { fixture: "event-stream", checks: EVENT_STREAM, imports: () => "" },
  {
    fixture: "sibling-read-two-databases",
    checks: READ_PORT,
    imports: (dir) => `
import { customersReadPort } from ${J(join(dir, "customers/read-port.store.ts"))};
import { principalScope } from ${J(join(dir, "platform/store.ts"))};
import { withWork } from ${J(join(dir, "platform/work.ts"))};
import { onDatabase, registerDatabase } from ${J(join(dir, "platform/databases.ts"))};
const quiet = { record: async (raised) => raised, deliver: async () => {}, failed: () => {}, unwritten: () => {} };`,
  },
];

function entrySource(dir, c) {
  const names = databasesOfDeployable(dir);
  const extra = names.slice(1).map((name, i) => ({ name, pg: `pg${i + 1}` }));
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { createApp } from ${J(join(dir, "host/app.ts"))};
import { registerOidcVerifier } from ${J(join(dir, "platform/auth/oidc.ts"))};
${c.imports(dir)}

const J = JSON.stringify;
export async function run() {
  const pg0 = new PGlite();
  ${extra.map((x) => `const ${x.pg} = new PGlite();`).join("\n  ")}
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    ${applyMigrationsStmt(dir, "pg0", names[0])}
    ${extra.map((x) => applyMigrationsStmt(dir, x.pg, x.name)).join("\n    ")}
    const db = drizzle(pg0, { schema });
    ${names.length > 1 ? [`registerDatabase(${J(names[0])}, db);`, ...extra.map((x) => `registerDatabase(${J(x.name)}, drizzle(${x.pg}, { schema }));`)].join("\n    ") : ""}
    registerOidcVerifier();
    const app = createApp(db);
    const send = async (method, path, claims, body) => {
      const res = await app.fetch(new Request("http://x" + path, {
        method,
        headers: {
          "content-type": "application/json",
          authorization: bearer(claims),
        },
        body: body === undefined ? undefined : J(body),
      }));
      return { status: res.status, body: await res.text() };
    };
${c.checks}
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    for (const pg of [pg0${extra.map((x) => `, ${x.pg}`).join("")}]) await pg.close().catch(() => undefined);
  }
  return checks;
}
`;
}

async function runCase(c) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-masked-readers-"));
  const workDir = join(HERE, ".work", "masked-readers", c.fixture);
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(genDir, `${c.fixture}.ddd`);
    const model = readFileSync(join(REPO, "test/fixtures/corpus", `${c.fixture}.ddd`), "utf8");
    writeFileSync(src, withAuthBlock(model.replaceAll("__PLATFORM__", "node")));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(genDir, "d"), c));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** Generate each model, bundle its entry, run its checks; returns them all. */
export async function runMaskedReaderChecks() {
  const out = [];
  for (const c of CASES) out.push(...(await runCase(c)));
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runMaskedReaderChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} masked-reader checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
