// A query key or JSON field a route does not declare is refused (RS-50), checked
// on the generated node code of `unknown-input.ddd` against PGlite.
//
//   node unknown-input.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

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

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

export async function run() {
  const pglite = new PGlite();
  let booted;
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    booted = await bootApp(db, { infra: "in-process" });
    const ask = async (method, path, body, headers = {}) => {
      const json = body !== undefined && Object.keys(headers).length === 0;
      const r = await booted.app.fetch(new Request("http://x/api" + path, {
        method,
        headers: json ? { "content-type": "application/json" } : headers,
        body: json ? JSON.stringify(body) : body,
      }));
      const text = await r.text();
      return { status: r.status, body: text === "" ? null : (() => { try { return JSON.parse(text); } catch { return text; } })() };
    };
    const refuses = (name, r, wanted, code = "field.unknown") => {
      const got = (r.body?.errors ?? []).filter((e) => e.code === code).map((e) => e.pointer);
      check(name, r.status === 422 && got.join() === wanted.join(), r);
    };
    const ship = { street: "High 1", city: null };
    const order = { code: "A", status: "open", ship, others: [ship] };

    const made = await ask("POST", "/orders", order);
    check("a body with declared fields only is accepted", made.status < 300, made);
    const id = made.body.id;
    const all = await ask("GET", "/orders?page=1&pageSize=5&sort=code&dir=desc");
    check("a list reads its own paging and sorting keys", all.status === 200 && all.body.items.length === 1, all);

    const filtered = await ask("GET", "/orders?status=open");
    refuses("a list refuses a key it does not read, instead of answering every row", filtered, ["/status"]);
    const named = filtered.body.errors[0];
    check("the refusal names the key and the accepted ones",
      named.message.startsWith("status is unknown") && named.params.field === "status" && ["page", "pageSize", "sort", "dir"].every((k) => named.params.accepted.includes(k)), named);
    refuses("a declared query refuses one too", await ask("GET", "/search?status=open&txt=a"), ["/txt"]);
    refuses("so does a route that reads no query at all", await ask("GET", "/orders/" + id + "?expand=lines"), ["/expand"]);
    refuses("a key named __proto__ is refused like any other", await ask("GET", "/orders?__proto__=1"), ["/__proto__"]);
    refuses("so does a write", await ask("POST", "/orders?dryRun=true", order), ["/dryRun"]);

    refuses("a create refuses an unknown field", await ask("POST", "/orders", { ...order, colour: "red" }), ["/colour"]);
    refuses("in a nested record", await ask("POST", "/orders", { ...order, ship: { ...ship, zip: "1" } }), ["/ship/zip"]);
    refuses("in a list of records", await ask("POST", "/orders", { ...order, others: [ship, { ...ship, zip: "1" }] }), ["/others/1/zip"]);
    const row = (await ask("GET", "/orders/" + id)).body;
    const whole = await ask("POST", "/orders/" + id + "/update", row);
    refuses("an update says which fields of a read row it does not write", whole, ["/id", "/rowVersion"], "field.read-only");
    refuses("and calls none of them unknown", whole, []);
    refuses("an update refuses an unknown field", await ask("POST", "/orders/" + id + "/update", { status: "closed", colour: "red" }), ["/colour"]);
    refuses("an internal field is refused as an unknown one", await ask("POST", "/orders/" + id + "/update", { margin: 1 }), ["/margin"]);
    refuses("an operation does", await ask("POST", "/orders/" + id + "/rename", { code: "B", name: "B" }), ["/name"]);
    refuses("a command does, inside a value object", await ask("POST", "/ship", { order: id, to: { ...ship, zip: "1" } }), ["/to/zip"]);
    refuses("a name every object inherits is no field", await ask("POST", "/orders", { ...order, constructor: 1 }), ["/constructor"]);
    refuses("nor is __proto__", await ask("POST", "/orders", '{"code":"A","status":"open","ship":{"street":"s"},"__proto__":{"a":1}}', { "Content-Type": "application/json" }), ["/__proto__"]);

    const both = await ask("POST", "/orders", { status: "open", ship, cod: "A" });
    check("a misspelt field is reported with the one it leaves missing",
      both.status === 422 && both.body.errors.map((e) => e.pointer + " " + e.code).sort().join() === "/cod field.unknown,/code field.missing", both);
    const wide = await ask("POST", "/orders", Object.fromEntries(Array.from({ length: 500 }, (_, i) => ["k" + i, i])));
    check("a body full of unknown fields does not come back whole",
      wide.status === 422 && wide.body.errors.filter((e) => e.code === "field.unknown").length === 20, { status: wide.status, n: wide.body.errors?.length });
    const broken = await ask("POST", "/orders", "{", { "content-type": "application/json" });
    check("a body that does not parse is still a 400", broken.status === 400, broken);
    const still = await ask("GET", "/orders");
    check("no refused request wrote a row", still.body.total === 1 && still.body.items[0].code === "A" && still.body.items[0].status === "open", still);

    const hook = await ask("POST", "/hook?delivery=7", "bytes", { "content-type": "text/plain", "x-source": "shop" });
    check("a webhook's sender may add a query key", hook.status === 200 && hook.body === "shop", hook);
    const signup = await ask("POST", "/signup", "e_mail=a%40b&utm=x", { "content-type": "application/x-www-form-urlencoded" });
    check("a foreign form may add a field", signup.status === 200 && signup.body === "a@b", signup);

    const card = await ask("POST", "/cards", { title: "one" });
    const changed = await pglite.query("select table_schema s, table_name t, column_name c from information_schema.columns where data_type = 'jsonb' and table_name = 'cards'");
    const { s, t, c } = changed.rows[0];
    await pglite.query(\`update "\${s}"."\${t}" set "\${c}" = "\${c}" || '{"retired": 1}'\`);
    const read = await ask("GET", "/cards/" + card.body.id);
    check("a stored document with a key the model no longer has still reads", read.status === 200 && read.body.title === "one", read);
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
export async function runUnknownInputChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-unknown-input-"));
  const workDir = join(HERE, ".work", "unknown-input");
  mkdirSync(workDir, { recursive: true });
  try {
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, "unknown-input.ddd"), "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(genDir, "d")));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runUnknownInputChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} unknown-input checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
