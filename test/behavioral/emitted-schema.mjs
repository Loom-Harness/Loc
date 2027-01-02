// The ONE way a PGlite-backed harness gives a generated Hono deployable its
// database: apply the deployable's EMITTED migrations (each chain folder
// `migrations/chains.json` lists, in its order, with its `*.sql` +
// `meta/_journal.json`) through drizzle's journal reader — exactly what the
// generated `platform/migrate.ts` does at boot (`migrate(db, { migrationsFolder:
// "./migrations" })`, node-postgres flavour there, pglite flavour here;
// both read the same manifest, journals + SQL).
//
// It replaces `synthDDL(schema)` (web/src/runtime/ddl.ts), which derived DDL
// from the drizzle SCHEMA OBJECT — a second description of the database that
// no deployed app ever applies.  It dropped every FK, unique constraint,
// unique index, composite PK and CHECK (#2773), and it read `pgEnum` as a
// real enum type while the migration beside it created TEXT (#2988).  The
// node leg is the oracle every wire golden is captured on, so a schema only
// the harness had made the answer key describe an app nobody ships.
// `synthDDL` stays the playground's (browser-worker) DDL source; harnesses
// must not use it — test/behavioral/harness-schema-source.test.ts pins that.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { PLATFORM_ROLE_SQL } = await import(new URL("../../out/util/platform-role-sql.js", import.meta.url).href);
const APP_LOGIN = fileURLToPath(new URL("../../out/util/app-login.js", import.meta.url));
const { appLoginSql } = await import(new URL("../../out/generator/app-login-sql.js", import.meta.url).href);

/** The deployable's emitted migrations folder; throws when there is none
 *  (a node deployable with a database always emits one — a missing folder is
 *  a generator defect, never a reason to fall back to a synthesised schema). */
export function migrationsFolderOf(deplDir) {
  const dir = join(deplDir, "migrations");
  if (!existsSync(join(dir, "chains.json"))) {
    throw new Error(
      `no emitted migrations at ${dir} (chains.json missing) — the harness applies the shipped migrations and has no fallback`,
    );
  }
  return dir;
}

/** The deployable's chain folders, in the order the shipped runner applies
 *  them (`migrations/chains.json`).  With `database`, only the chains that go
 *  in that database of a deployable with several, as the shipped runner's
 *  `migrate(…, { database })` picks them. */
export function chainFoldersOf(deplDir, database) {
  const dir = migrationsFolderOf(deplDir);
  const { chains } = JSON.parse(readFileSync(join(dir, "chains.json"), "utf8"));
  if (chains.some((c) => c.through !== undefined))
    throw new Error(`${dir}/chains.json lists a chain in several passes; this harness applies chains whole`);
  return chains
    .filter((c) => database === undefined || c.databases === undefined || c.databases.includes(database))
    .map((c) => join(dir, c.folder));
}

/** Import line for a generated entry module (string-templated harness entry).
 *  `readMigrationFiles` is drizzle's own journal + `.sql` reader — the one the
 *  shipped `migrate()` calls — so ordering, file set and the
 *  `--> statement-breakpoint` split cannot drift from the boot path. */
export const MIGRATOR_IMPORT = 'import { readMigrationFiles as __readEmittedMigrations } from "drizzle-orm/migrator";';

/** Statement applying the emitted migrations to `pgliteVar`.  Each chunk goes
 *  through `exec` (the simple query protocol), which is what node-postgres
 *  uses for the shipped `migrate()` (a parameterless `client.query`), so a
 *  multi-statement migration file applies here exactly as it does there.
 *  (drizzle's pglite `migrate()` uses the extended protocol, which rejects a
 *  multi-statement chunk — a harness-only failure the shipped app never has.) */
export function applyMigrationsStmt(deplDir, pgliteVar = "pglite", database) {
  const folders = JSON.stringify(chainFoldersOf(deplDir, database));
  // The role platform work takes under `rowSecurity: on`, which the shipped runner makes.
  // No policy holds until `onAppLoginExpr`: the database signs in as a superuser.
  const platformRole = existsSync(join(deplDir, "platform/row-seat.ts"))
    ? ` await ${pgliteVar}.exec(${JSON.stringify(PLATFORM_ROLE_SQL)});`
    : "";
  return `for (const __f of ${folders}) for (const __m of __readEmittedMigrations({ migrationsFolder: __f })) for (const __q of __m.sql) if (__q.trim()) await ${pgliteVar}.exec(__q);${platformRole}`;
}

/** Expression: `appVar`, an app that has started on `pgliteVar`, on a login that the policies
 *  of `rowSecurity: on` hold; the app itself where the model has none. */
export function onAppLoginExpr(deplDir, pgliteVar = "pglite", appVar = "app") {
  const security = join(deplDir, "migrations/row-security.json");
  const sql = appLoginSql(existsSync(security) ? readFileSync(security, "utf8") : undefined);
  if (sql === undefined) return appVar;
  return `await (await import(${JSON.stringify(APP_LOGIN)})).onAppLogin(${pgliteVar}, ${JSON.stringify(sql)}, ${appVar})`;
}

/** Import line for `schemaAgreementStmt` (string-templated harness entry). */
export const SCHEMA_AGREEMENT_IMPORT =
  'import { is as __drizzleIs } from "drizzle-orm"; import { PgTable as __PgTable, getTableConfig as __getTableConfig } from "drizzle-orm/pg-core";';

/** Statement, run AFTER the emitted migrations apply, proving the ORM schema
 *  maps only columns the migrations created (for every table they create): it selects every column the
 *  drizzle schema names from its table, so a mapped column the migration chain
 *  omits (`column "x" does not exist`) fails here by table, not later as a
 *  runtime error on whichever request first touches the table.  Pushes one
 *  `probe` result into the array named by `outVar`. */
export function schemaAgreementStmt(schemaVar = "schema", pgliteVar = "pglite", outVar = "out") {
  return `{
    const __missing = [];
    for (const __t of Object.values(${schemaVar})) {
      if (!__drizzleIs(__t, __PgTable)) continue;
      const __c = __getTableConfig(__t);
      const __qual = (__c.schema ? '"' + __c.schema + '".' : "") + '"' + __c.name + '"';
      const __cols = __c.columns.map((c) => '"' + c.name + '"').join(", ");
      try { await ${pgliteVar}.query("SELECT " + __cols + " FROM " + __qual + " LIMIT 0"); }
      catch (e) {
        const __msg = e instanceof Error ? e.message : String(e);
        // A mapped TABLE with no physical relation is a query-time projection
        // (a typing-only drizzle table over a live read) — only a missing
        // COLUMN of a migrated table is a disagreement.
        if (/column .* does not exist/.test(__msg)) __missing.push(__qual + ": " + __msg);
      }
    }
    ${outVar}.push({ tier: "probe", name: "ORM-mapped columns are all migrated", status: __missing.length === 0 ? "pass" : "fail", ...(__missing.length === 0 ? {} : { error: __missing.join("; ") }) });
  }`;
}

/** The databases of a deployable that keeps state in several, first one
 *  first (the generated `platform/databases.ts`); empty for a deployable with
 *  one. */
export function databasesOfDeployable(deplDir) {
  const file = join(deplDir, "platform/databases.ts");
  if (!existsSync(file)) return [];
  return [...readFileSync(file, "utf8").matchAll(/\{ name: "([^"]+)", url:/g)].map((m) => m[1]);
}
