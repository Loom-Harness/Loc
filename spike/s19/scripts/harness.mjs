// Boot a generated node deployable on PGlite, seed two tenants, and call the
// sibling-read projection as several principals.  Counts SQL statements per
// request by wrapping the PGlite client.  Usage: node harness.mjs <deplDir> [<customersDeplDir-for-port>]
import { build } from "../../../test/behavioral/node_modules/esbuild/lib/main.js";
import { writeFileSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const BEH = resolve(import.meta.dirname, "../../../test/behavioral");
const depl = resolve(process.argv[2]);
const J = JSON.stringify;
const entry = `
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(depl, "db/schema.ts"))};
import { createApp } from ${J(join(depl, "http/index.ts"))};
import { registerDevStubVerifier } from ${J(join(depl, "auth/dev-stub.ts"))};
export async function run() {
  const pglite = new PGlite();
  for (const m of readMigrationFiles({ migrationsFolder: ${J(join(depl, "db/migrations"))} })) for (const q of m.sql) if (q.trim()) await pglite.exec(q);
  const log = [];
  for (const k of ["query", "exec"]) { const f = pglite[k].bind(pglite); pglite[k] = (sql, ...a) => { log.push(String(sql).replace(/\\s+/g, " ").slice(0, 240)); return f(sql, ...a); }; }
  const db = drizzle(pglite, { schema });
  globalThis.__s19 = { pglite, log };
  // PORT mode: a second database stands in for the producer's other storage.
  const pglite2 = new PGlite();
  for (const m of readMigrationFiles({ migrationsFolder: ${J(join(depl, "db/migrations"))} })) for (const q of m.sql) if (q.trim()) await pglite2.exec(q);
  const log2 = [];
  for (const k of ["query", "exec"]) { const f = pglite2[k].bind(pglite2); pglite2[k] = (sql, ...a) => { log2.push("[db2] " + String(sql).replace(/\\s+/g, " ").slice(0, 240)); return f(sql, ...a); }; }
  globalThis.__s19.portDb = drizzle(pglite2, { schema });
  registerDevStubVerifier(true);
  const app = createApp(db);
  const T1 = "11111111-1111-4111-8111-111111111111", T2 = "22222222-2222-4222-8222-222222222222";
  const who = (tenantId, role) => ({ "content-type": "application/json", "x-dev-claims": Buffer.from(JSON.stringify({ tenantId, role })).toString("base64") });
  const call = async (method, path, h, body) => { const r = await app.fetch(new Request("http://x/api" + path, { method, headers: h, body: body && JSON.stringify(body) })); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; };
  // find the route prefix
  const mgr1 = who(T1, "manager"), mgr2 = who(T2, "manager");
  const c1 = await call("POST", "/customers", mgr1, { name: "Ada", email: "ada@t1" });
  const c2 = await call("POST", "/customers", mgr2, { name: "Bob", email: "bob@t2" });
  const out = { seed: { c1: c1.status, c2: c2.status } };
  const id1 = c1.body?.id, id2 = c2.body?.id;
  for (let i = 0; i < 3; i++) await call("POST", "/orders", mgr1, { customer: id1, total: 10 + i });
  { const rows = (await pglite.query('select * from "customers"."customers"')).rows; for (const r of rows) await pglite2.query('insert into "customers"."customers" (id,name,email,tenant_id,row_version) values ($1,$2,$3,$4,$5)', [r.id, r.name, r.email, r.tenant_id, r.row_version]); log2.length = 0; }
  out.crossTenantSave = (await call("POST", "/orders", mgr1, { customer: id2, total: 99 })).status;
  for (const [label, h] of [["manager T1", mgr1], ["clerk T1", who(T1, "clerk")], ["intern T1", who(T1, "intern")]]) {
    const direct = await call("GET", "/customers/" + id1, h);
    const before = log.length, before2 = log2.length;
    const proj = await call("GET", "/projections/orders_with_name", h);
    out[label] = { directCustomer: { status: direct.status, email: direct.body?.email }, projection: proj, queries: [...log.slice(before), ...log2.slice(before2)] };
  }
  return out;
}`;
const dir = mkdtempSync(join(BEH, ".s19-"));
const ef = join(dir, "entry.mjs");
writeFileSync(ef, entry);
await build({ entryPoints: [ef], bundle: true, format: "esm", platform: "node", outfile: join(dir, "out.mjs"), packages: "external", target: "node20", logLevel: "error" });
const mod = await import(pathToFileURL(join(dir, "out.mjs")).href);
writeFileSync(process.argv[3] ?? "/dev/stdout", JSON.stringify(await mod.run(), null, 2));
