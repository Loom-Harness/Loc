// A part list reads back in the order its parts were added
// (`test/fixtures/corpus/part-list-order.ddd`), on both node adapters.
//
// The list has no position column.  It is read ordered by id, and rests on two
// things this script presses on: ids made in one request, within a millisecond,
// come out in order (so `fill` runs a few hundred times), and the read asks for
// the order instead of taking the table's (so rows are moved about in between).
//
//   node part-order.mjs              Drizzle, over PGlite
//   node part-order.mjs --mikroorm   MikroORM, on the Postgres at DATABASE_URL
//
// `run.mjs` and `run-mikroorm.mjs` run it after the corpus.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyMigrationsStmt, MIGRATOR_IMPORT } from "./emitted-schema.mjs";
import { reportChecks, runOnMikroApp } from "./mikro-app.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
process.env.LOG_LEVEL ??= "warn";
const MODEL = join(REPO, "test/fixtures/corpus/part-list-order.ddd");
const J = JSON.stringify;

const TIMES = 300;

/** `lines` as one string: each sku with its notes, `d(zam)`. */
const written = (cart) => cart.lines.map((l) => l.sku + (l.notes.length ? `(${l.notes.map((n) => n.text).join("")})` : "")).join(" ");
const ONCE = "d(zam) a e(qb) b c";

/** The checks, over `ok(method, path, body)` and `sql(text)`. */
export async function partOrderChecks({ check, ok, sql }) {
  const carts = [];
  const wrong = [];
  for (let i = 0; i < TIMES; i++) {
    const { id } = await ok("POST", "/api/carts", { name: `c${i}` });
    await ok("POST", `/api/carts/${id}/fill`, {});
    carts.push(id);
    const read = written(await ok("GET", `/api/carts/${id}`));
    if (read !== ONCE) wrong.push(read);
  }
  check(`five parts of one request read back as written, ${TIMES} times`, wrong.length === 0, wrong.slice(0, 5));

  const [first] = carts;
  await ok("POST", `/api/carts/${first}/fill`, {});
  await ok("POST", `/api/carts/${first}/add`, { sku: "0" });
  const both = `${ONCE} ${ONCE} 0`;
  const again = written(await ok("GET", `/api/carts/${first}`));
  check("parts added later come after the ones before them", again === both, again);

  // An updated row moves to another place in its table, so a read that asks for
  // no order answers these last.
  await sql(`update carts.lines set rank = rank where sku = 'd'`);
  await sql(`update carts.notes set text = text where text in ('z', 'q')`);
  const moved = written(await ok("GET", `/api/carts/${first}`));
  check("the read by id orders the parts, wherever their rows are", moved === both, moved);
  const page = await ok("GET", "/api/carts?page=1&pageSize=50");
  const listed = page.items.map((c) => (c.id === first ? written(c) === both : written(c) === ONCE));
  check("so does the list", listed.length === 50 && listed.every(Boolean), page.items.map(written).slice(0, 3));
}

const entrySource = (deplDir) => `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

export async function run(body) {
  const pglite = new PGlite();
  let booted;
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    booted = await bootApp(db);
    const ok = async (method, path, payload) => {
      const r = await booted.app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json" },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      }));
      const text = await r.text();
      if (r.status >= 300) throw new Error(method + " " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    await body({ ok, sql: (text) => pglite.query(text) });
  } finally {
    await booted?.stop().catch(() => undefined);
    await pglite.close().catch(() => undefined);
  }
}
`;

/** On Drizzle; returns the checks. */
export async function runPartOrderChecks() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-part-order-"));
  const workDir = join(HERE, ".work", "part-order");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(genDir, "system.ddd");
    writeFileSync(src, readFileSync(MODEL, "utf8").replace("__PLATFORM__", "node"));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", join(genDir, "out")], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(genDir, "out", "d")));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    await run((app) => partOrderChecks({ ...app, check }));
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
  return checks;
}

/** On MikroORM; returns the checks. */
export const runPartOrderChecksOnMikroorm = ({ databaseUrl, port }) =>
  runOnMikroApp({ model: MODEL, databaseUrl, port }, ({ check, q, ok }) =>
    partOrderChecks({ check, sql: q, ok: (method, path, payload) => ok("", method, path, payload) }),
  );

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = process.argv.includes("--mikroorm")
    ? await runPartOrderChecksOnMikroorm({ databaseUrl: process.env.DATABASE_URL, port: 4123 })
    : await runPartOrderChecks();
  process.exit(reportChecks(checks) ? 0 : 1);
}
