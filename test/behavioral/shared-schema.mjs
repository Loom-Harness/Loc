// The shared-schema leg (`LOOM_BH_ELIXIR_SCHEMA=shared`).
//
// Every backend maps the one schema the migration chain derives, column for
// column, whichever backend created it.  The SQL backends render that schema
// through one renderer (`src/generator/sql-pg.ts`), so their own boots already
// prove it; the Ecto emitter renders it in its own DSL, so this leg proves
// Elixir in both directions, on every behavioural case:
//
//   1. the case is also generated with its elixir deployable re-targeted at
//      python — the same model on a backend whose migrations are the SQL
//      renderer's, and which names columns as elixir does: a schema a live
//      backend owns calls a reference `<name>_id` (`columnNamingOf`,
//      `src/ir/util/column-name.ts`), so node's chain is not this one;
//   2. the database is created by that python project's SQL chain, and the elixir
//      app boots on it without migrating and runs the case's emitted api suite
//      (reads and writes on tables Ecto did not create);
//   3. the elixir project's own `mix ecto.migrate` runs into a second database,
//      and the two catalogs must be identical — so the other four backends,
//      proven on the SQL schema by their own legs, also map the schema elixir
//      creates.
//
// Every case runs; a refusal of the python variant fails the case at generation.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

/** `source` with its elixir deployable re-targeted at python: the same model,
 *  generated on a backend whose migrations the SQL renderer writes.  The design
 *  pack is Phoenix's own; a python deployable without a ui refuses one. */
export function onPython(source) {
  const head = /(\bdeployable\s+\w+\s*\{[^{}]*?platform:\s*)elixir\b(\s+design:\s*\w+)?/;
  if (!head.test(source)) throw new Error("shared-schema: no `platform: elixir` deployable to re-target");
  return source.replace(head, "$1python");
}

/** Apply the python project's migration chains (the shared schema, rendered by
 *  `sql-pg.ts`) to `pgUrl`, chain by chain in manifest order, each in filename
 *  order, as the project's own runner does. */
export async function applySharedSchema(projectDir, pgUrl) {
  const root = join(projectDir, "migrations");
  const { chains } = JSON.parse(readFileSync(join(root, "chains.json"), "utf8"));
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  try {
    for (const chain of chains) {
      const dir = join(root, chain.folder);
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
        for (const stmt of readFileSync(join(dir, file), "utf8").split("--> statement-breakpoint")) {
          if (stmt.trim()) await client.query(stmt);
        }
      }
    }
  } finally {
    await client.end();
  }
}

/** Create database `name` on the server `pgUrl` points at, if missing. */
export async function ensureDatabase(pgUrl, name) {
  const admin = new URL(pgUrl);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (rowCount === 0) await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }
}

/** Every user table's columns, constraints and indexes, as sorted lines — the
 *  schema a backend maps.  Ecto's own bookkeeping (`schema_migrations`, one
 *  per chain schema) is not part of it; the python chain is applied without
 *  a ledger. */
export async function schemaFingerprint(pgUrl) {
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  const notOurs = `NOT IN ('pg_catalog', 'information_schema', 'pg_toast')`;
  try {
    const columns = await client.query(`
      SELECT format('column %s.%s.%s %s%s %s default=%s', table_schema, table_name, column_name,
                    udt_name, coalesce('(' || numeric_precision || ',' || numeric_scale || ')', ''),
                    CASE WHEN is_nullable = 'YES' THEN 'null' ELSE 'not null' END,
                    coalesce(column_default, '-')) AS line
      FROM information_schema.columns
      WHERE table_schema ${notOurs} AND table_name <> 'schema_migrations'`);
    const constraints = await client.query(`
      SELECT format('constraint %s %s %s', c.conrelid::regclass, c.conname, pg_get_constraintdef(c.oid)) AS line
      FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname ${notOurs} AND c.conrelid::regclass::text NOT LIKE '%schema_migrations'`);
    const indexes = await client.query(`
      SELECT format('index %s', indexdef) AS line FROM pg_indexes
      WHERE schemaname ${notOurs} AND tablename <> 'schema_migrations'`);
    return [...columns.rows, ...constraints.rows, ...indexes.rows].map((r) => r.line).sort();
  } finally {
    await client.end();
  }
}

/** The lines only one of two fingerprints has, `-` for `expected`, `+` for
 *  `actual`; empty when they agree. */
export function fingerprintDiff(expected, actual) {
  const a = new Set(expected);
  const b = new Set(actual);
  return [...expected.filter((l) => !b.has(l)).map((l) => `- ${l}`), ...actual.filter((l) => !a.has(l)).map((l) => `+ ${l}`)];
}
