// A case with `rowSecurity: on` (docs/tenancy.md, "Row-level security"), and the login that
// holds its app to the policies.

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** `pg` is installed here and not at the root, where the gate's tests read this module. */
const connectionTo = async (connectionString) =>
  new (await import("pg")).default.Client({ connectionString });

const { validate } = await import(new URL("../../out/api/index.js", import.meta.url).href);

const NO_TENANT = "loom.tenancy-row-security-no-tenant";
const STATE = /^(\s*resource\s+(\w+)\s*\{[^}\n]*\bkind:\s*state\b)(?![^\n]*\browSecurity:)/gm;

const LOG = /^\s*resource\s+(\w+)\s*\{\s*for:\s*(\w+),\s*kind:\s*eventLog,\s*use:\s*(\w+)[^}\n]*\}/gm;

/** A context that keeps an event log alone has no `kind: state` resource to carry the
 *  switch: it gets one. */
function withStateBeside(source) {
  let out = source;
  for (const [line, name, context, storage] of source.matchAll(LOG)) {
    if (new RegExp(`\\bfor:\\s*${context},\\s*kind:\\s*state\\b`).test(source)) continue;
    out = out
      .replace(line, `${line}\n  resource ${name}Rows { for: ${context}, kind: state, use: ${storage} }`)
      .replace(new RegExp(`(resources:\\s*\\[[^\\]]*\\b${name}\\b)`, "g"), `$1, ${name}Rows`);
  }
  return out;
}

/** `authored` with the switch on wherever it stands for something; undefined where no context
 *  of it holds rows of a tenant, or the compiler refuses the model. */
export async function secureRows(authored) {
  if (!/\btenancy using\b/.test(authored)) return undefined;
  // A model that says it itself is run as written.
  if (/\browSecurity: on\b/.test(authored)) return authored;
  const source = withStateBeside(authored);
  const on = (names) => source.replace(STATE, (all, clause, name) => (names && !names.has(name) ? all : `${clause}, rowSecurity: on`));
  const tried = on();
  if (tried === source) return undefined;
  const { diagnostics } = await validate(tried);
  const errors = diagnostics.filter((d) => d.severity === "error");
  const other = errors.find((d) => d.code !== NO_TENANT);
  // A model that is refused without the switch too has nothing to run.
  if (other && (await validate(authored)).diagnostics.some((d) => d.severity === "error")) return undefined;
  if (other) throw new Error(`the case does not take \`rowSecurity: on\`: ${other.message}`);
  const refused = errors.map((d) => /resource '(\w+)'/.exec(d.message)[1]);
  const names = new Set([...source.matchAll(STATE)].map((m) => m[2]).filter((name) => !refused.includes(name)));
  return names.size === 0 ? undefined : on(names);
}

/** Whether the app generated at `dir` has tables under policies: it starts on no login they
 *  do not hold. */
export function securesRows(dir) {
  const file = join(dir, "migrations", "row-security.json");
  return existsSync(file) && JSON.parse(readFileSync(file, "utf8")).secured.length > 0;
}

/** The variables of an app on `databases` (the variable that names each → the owner's URL)
 *  that signs in as a role of its own, which owns nothing.  The owner migrates. */
export async function asAppLogin(databases) {
  const env = {};
  for (const [variable, owner] of Object.entries(databases)) {
    const url = new URL(owner);
    const role = `app_${url.pathname.slice(1)}`;
    const client = await connectionTo(owner);
    await client.connect();
    try {
      const made = await client.query("select from pg_roles where rolname = $1", [role]);
      if (made.rowCount === 0) await client.query(`create role "${role}" login password '${role}'`);
    } finally {
      await client.end();
    }
    env[variable] = Object.assign(url, { username: role, password: role }).toString();
    env[`MIGRATOR_${variable}`] = owner;
  }
  return env;
}

/** A new Postgres database per database of the app in `dir`: the variables
 *  that name them, their URLs (the first one first), and how to drop them.  With `appLogin` the
 *  app signs in as a role of its own. */
export async function freshDatabases(dir, server, { appLogin }) {
  const file = join(dir, "platform/databases.ts");
  const declared = existsSync(file) ? [...readFileSync(file, "utf8").matchAll(/\{ name: "[^"]+", url: "([^"]+)"/g)].map((m) => m[1]) : [];
  const variables = declared.length > 0 ? declared : ["DATABASE_URL"];
  const names = variables.map(() => `loom_${randomUUID().replaceAll("-", "")}`);
  const asAdmin = async (sql) => {
    const admin = await connectionTo(server);
    await admin.connect();
    try { for (const q of names.map(sql)) await admin.query(q); } finally { await admin.end(); }
  };
  await asAdmin((n) => `create database "${n}"`);
  const urls = names.map((n) => { const u = new URL(server); u.pathname = `/${n}`; return u.toString(); });
  const owner = Object.fromEntries(variables.map((v, i) => [v, urls[i]]));
  const env = appLogin ? await asAppLogin(owner) : owner;
  return {
    env,
    urls,
    /** The app's own, where it signs in as another than the owner. */
    appUrls: variables.map((v) => env[v]),
    drop: async () => {
      await asAdmin((n) => `drop database if exists "${n}" with (force)`);
      if (appLogin) await asAdmin((n) => `drop role if exists "app_${n}_platform", "app_${n}"`);
    },
  };
}

/** The app on node-postgres, as its own login. */
export const onNodePg = (dir, names, { urls, appUrls }) => ({
  imports: `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from ${JSON.stringify(join(dir, "host/schema.ts"))};
import { migrate } from ${JSON.stringify(join(dir, "platform/migrate.ts"))};
import { overPg } from ${JSON.stringify(fileURLToPath(new URL("leak-pg.mjs", import.meta.url)))};
const open = (url) => {
  const pool = new pg.Pool({ connectionString: url });
  pool.on("error", () => {});
  return drizzle(pool, { schema });
};`,
  open: `const pglites = ${JSON.stringify(urls)}.map(overPg);`,
  connect: `const dbs = ${JSON.stringify(appUrls)}.map(open);
  ${names.map((n, i) => migrated(dir, `open(${JSON.stringify(urls[i])})`, `dbs[${i}]`, n)).join("\n  ")}`,
});

/** The app's own migrator, which gives its login its rights and makes the policies. */
export const migrated = (dir, owner, runtime, name) =>
  `await migrate(${owner}, { migrationsFolder: ${JSON.stringify(join(dir, "migrations"))}, runtime: ${runtime}${name === undefined ? "" : `, database: ${JSON.stringify(name)}`} });`;
