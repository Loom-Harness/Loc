// What two readers hand out when a mask refuses the caller, checked on the
// generated node code of two models against PGlite:
//
//   event stream   `event-stream`: a stored event's masked field answers null,
//                  through the route                     → the stream's serializer
//   read port      `masked-port.ddd`: a row another database's port answers is
//                  read in a column, a function, a service, the key of a later
//                  join, a filter and a handler        → the projection's row
//
// The port answers a masked member as it is stored; its one reader is the
// projection, which nulls each column computed from it.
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
    const manager = { id: "mona", role: "manager" };
    const clerk = { id: "cleo", role: "clerk" };
    const MAIL = "ada@acme.test";
    const made = async (path, body) => JSON.parse((await send("POST", path, manager, body)).body).id;
    const agent = await made("/api/agents", { nick: "bob" });
    const customer = await made("/api/customers", { name: "Ada", email: MAIL, agent });
    await made("/api/orders", { item: "lamp", customer });
    const shown = { item: "lamp", name: "Ada", email: MAIL, size: MAIL.length, contact: MAIL,
      either: MAIL, listed: MAIL, served: MAIL.length, nick: "bob" };
    const hidden = { ...Object.fromEntries(Object.keys(shown).map((k) => [k, null])), item: "lamp", name: "Ada" };
    const READS = [
      ["the projection's route", "/api/projections/card", shown, hidden],
      ["a handler that reads the projection", "/api/reports/cards", shown, hidden],
      ["a projection of the other database's rows", "/api/projections/mails",
        { name: "Ada", email: MAIL }, { name: "Ada", email: null }],
    ];
    const printed = [];
    // Every line of every level, taken from the app's own logger.
    baseLogger.level = "trace";
    baseLogger[pino.symbols.streamSym] = { write: (line) => void printed.push(String(line)) };
    for (const [reader, path, admitted, refused] of READS) {
      const only = (r) => { const { items } = JSON.parse(r.body); return items.length === 1 ? items[0] : undefined; };
      const same = (row, want) => row !== undefined && Object.keys(want).every((k) => row[k] === want[k])
        && Object.keys(row).length === Object.keys(want).length;
      const seen = await send("GET", path, manager);
      check("two databases: " + reader + " answers every column to a caller the mask admits",
        seen.status === 200 && same(only(seen), admitted), seen);
      printed.length = 0;
      const none = await send("GET", path, clerk);
      check("two databases: " + reader + " answers a refused caller null for each column computed from the field or its key",
        none.status === 200 && same(only(none), refused) && !none.body.includes(MAIL), none);
      check("two databases: " + reader + " prints no masked value for a refused caller",
        printed.length > 0 && !printed.join("").includes(MAIL), printed);
    }
    const withMail = (claims, mail) => send("GET", "/api/projections/with_mail?mail=" + encodeURIComponent(mail), claims);
    const found = await withMail(manager, MAIL);
    const other = await withMail(manager, "x@acme.test");
    check("two databases: a filter by the field finds the row for a caller the mask admits",
      found.status === 200 && JSON.parse(found.body).items.length === 1 && JSON.parse(other.body).items.length === 0, { found, other });
    const right = await withMail(clerk, MAIL);
    const wrong = await withMail(clerk, "x@acme.test");
    check("two databases: a filter by it refuses the other caller, right guess or wrong",
      right.status === 403 && wrong.status === 403, { right, wrong });`;

const CASES = [
  { fixture: "event-stream", checks: EVENT_STREAM, imports: () => "" },
  { fixture: "masked-port", at: "test/behavioral", checks: READ_PORT,
    imports: (dir) => `
import pino from "pino";
import { registerDatabase } from ${J(join(dir, "platform/databases.ts"))};
import { baseLogger } from ${J(join(dir, "platform/obs/log.ts"))};` },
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
    const model = readFileSync(join(REPO, c.at ?? "test/fixtures/corpus", `${c.fixture}.ddd`), "utf8");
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
