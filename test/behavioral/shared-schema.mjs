// The shared-schema leg (`LOOM_BH_ELIXIR_SCHEMA=shared`).
//
// Every backend maps the one schema the migration chain derives, column for
// column, whichever backend created it.  The SQL backends render that schema
// through one renderer (`src/generator/sql-pg.ts`), so their own boots already
// prove it; the Ecto emitter renders it in its own DSL, so this leg proves
// Elixir in both directions, on every behavioural case:
//
//   1. the case is also generated with its elixir deployable re-targeted at
//      node — the same model on the backend whose migrations are the SQL
//      renderer's;
//   2. the database is created by that node project's SQL chain, and the elixir
//      app boots on it without migrating and runs the case's emitted api suite
//      (reads and writes on tables Ecto did not create);
//   3. the elixir project's own `mix ecto.migrate` runs into a second database,
//      and the two catalogs must be identical — so the other four backends,
//      proven on the SQL schema by their own legs, also map the schema elixir
//      creates.
//
// Every case runs; a refusal of the node variant fails the case at generation.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

/** `source` with its elixir deployable re-targeted at node: the same model,
 *  generated on the backend whose migrations the SQL renderer writes.  The design
 *  pack is Phoenix's own; a node deployable without a ui refuses one. */
export function onNode(source) {
  const head = /(\bdeployable\s+\w+\s*\{[^{}]*?platform:\s*)elixir\b(\s+design:\s*\w+)?/;
  if (!head.test(source)) throw new Error("shared-schema: no `platform: elixir` deployable to re-target");
  return source.replace(head, "$1node");
}

/** The deployable chain's statements on the frozen spelling of the system
 *  tables.  Node keeps its system tables in the deployable's schema under `__`
 *  names (`"<deployable>"."__outbox"`); a frozen backend keeps them unqualified
 *  under `_` names (`systemTablesOf`, docs/migrations.md — a listed known
 *  difference), so the elixir app booting on the node schema finds its own. */
function onFrozenSystemTables(stmt, schema) {
  const quoted = `"${schema.replace(/"/g, '""')}".`;
  return stmt.split(quoted).join("").replace(/"__([a-z_]+)"/g, '"_$1"');
}

/** Apply the node project's migration chains (the shared schema, rendered by
 *  `sql-pg.ts`) to `pgUrl`, chain by chain in manifest order, each in journal
 *  order — the deployable chain's system tables on the frozen spelling. */
export async function applySharedSchema(nodeProjectDir, pgUrl) {
  const root = join(nodeProjectDir, "migrations");
  const { chains } = JSON.parse(readFileSync(join(root, "chains.json"), "utf8"));
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  try {
    for (const chain of chains) {
      const dir = join(root, chain.folder);
      const journal = JSON.parse(readFileSync(join(dir, "meta", "_journal.json"), "utf8"));
      for (const entry of journal.entries) {
        const sql = readFileSync(join(dir, `${entry.tag}.sql`), "utf8");
        for (const stmt of sql.split("--> statement-breakpoint")) {
          if (!stmt.trim()) continue;
          const systemChain = chain.folder.startsWith("deployables/");
          await client.query(systemChain ? onFrozenSystemTables(stmt, chain.schema) : stmt);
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
 *  per chain schema) is not part of it; the node chain is applied without a
 *  ledger. */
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

/** The system tables node creates and a frozen backend may not.  A frozen
 *  backend boots on the node schema with them present and never reads them:
 *
 *  - `_outbox`, `_inbox`: node delivers every listener through the outbox,
 *    while a frozen backend delivers an event no durable channel carries
 *    inline and keeps no outbox (docs/channels.md, a listed known difference);
 *  - `_idempotency_key`: node answers a repeated `Idempotency-Key` from this
 *    table, and a frozen backend reads no key (docs/resources.md). */
export const NODE_ONLY_TABLES = ["_outbox", "_inbox", "_idempotency_key"];

/** The table a fingerprint line describes. */
function fingerprintTable(line) {
  const m =
    /^column [^.]+\.([^.]+)\./.exec(line) ??
    /^constraint (?:[^.\s]+\.)?(\S+) /.exec(line) ??
    / ON (?:[^.\s]+\.)?(\S+) USING /.exec(line);
  return m?.[1];
}

/** Whether a fingerprint line is a foreign key from one context's schema into
 *  another's.  Node's migrations declare it, while a frozen backend keeps an
 *  id-only column (docs/migrations.md, "Cross-context references"). */
function isCrossContextForeignKey(line) {
  const m = /^constraint (?:([^.\s]+)\.)?\S+ \S+ FOREIGN KEY \([^)]*\) REFERENCES (?:([^.\s(]+)\.)?/.exec(line);
  return m !== null && m[1] !== m[2];
}

/** `expected` without what only node's schema has: the node-only tables
 *  `actual` has no line for at all (a frozen schema that creates the table must
 *  still match it), and the cross-context foreign keys `actual` lacks. */
export function withoutNodeOnlyParts(expected, actual) {
  const actualLines = new Set(actual);
  const actualTables = new Set(actual.map(fingerprintTable));
  return expected.filter((l) => {
    if (isCrossContextForeignKey(l)) return actualLines.has(l);
    const t = fingerprintTable(l);
    return !(NODE_ONLY_TABLES.includes(t) && !actualTables.has(t));
  });
}
