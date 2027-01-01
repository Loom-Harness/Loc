import { aggregateTableName } from "../../../ir/enrich/storage-names.js";
import { type ChainPass, chainPasses, passHistories } from "../../../ir/plan/migration-chains.js";
import { type RowSecurityPlan, TENANT_SETTING } from "../../../ir/plan/row-security.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import type { MigrationStep, MigrationsIR } from "../../../ir/types/migrations-ir.js";
import type { SystemIR } from "../../../ir/types/system.js";
import { columnNamed } from "../../../ir/util/column-name.js";
import { splitTransactionalSteps } from "../../../ir/util/migration-steps.js";
import { refusesAlways } from "../../../ir/util/save-preconditions.js";
import { builtinDescriptor } from "../../../util/builtin-aggregates.js";
import { contentHash } from "../../../util/content-hash.js";
import { snake } from "../../../util/naming.js";
import { TENANT_COLUMN } from "../../../util/tenant-names.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsImportSlot, tsNamed } from "../../_imports/ts.js";
import { kitFile } from "../../_kit/kit.js";
import { renderHonoBaseLogCall } from "../../_obs/render-hono.js";
import {
  CHAIN_MANIFEST,
  chainFolder,
  renderChainManifest,
} from "../../_persistence/chain-folders.js";
import {
  NO_TRANSACTION_MARKER,
  renderPgStep,
  renderPgType,
  splitPgStatements,
} from "../../sql-pg.js";
import { NODE_FILES, NODE_MODULES } from "../layout.js";
import { T } from "../ts-symbols.js";

// ---------------------------------------------------------------------------
// Hono / Drizzle migration emitter.
//
// One .sql file per `MigrationsIR.steps`, with statements separated by
// the `--> statement-breakpoint` sentinel Drizzle's runtime migrator
// (`drizzle-orm/node-postgres/migrator`) splits on.  Every migration chain
// the deployable hosts (`chainPasses`) is a folder of its own,
// `migrations/<contexts|deployables>/<name>/`, with its own
// `meta/_journal.json` listing the chain's files in order, and
// `migrations/chains.json` lists the folders in apply order with the
// schema each chain's ledger lives in.
//
// Application: the generated `index.ts` calls `migrate(...)` from
// `db/migrate.ts` at boot, so deployments (`node dist/index.js`) self-heal
// without a separate pre-start command.  That runner applies the chains in
// order, each against its own ledger rows (`"<schema>".__migrations`, keyed by
// the chain's folder, the `when` watermark read per chain — a context's in the
// context's schema, the deployable chain's in the deployable's own schema,
// `systemTablesOf`), so a context's chain and its history can move to another
// deployable whole, and two deployables share a database without sharing a
// watermark.  The rows carry their chain because one schema can hold two
// ledgers' worth: a deployable named like a context it hosts has that
// context's schema.  Within a chain it applies consecutive pending
// files in one transaction exactly like
// `drizzle-orm/node-postgres/migrator` — except a file marked
// `-- migrate:no-transaction` (a `CREATE INDEX CONCURRENTLY` unit), which it
// applies outside any transaction.  `npm run db:migrate` runs the same
// runner out of band through `db/migrate-cli.ts`.  `drizzle-kit migrate` is
// not wired: it wraps every pending file in one transaction, so it cannot
// apply such a file.
//
// Every generation of the migration chain arrives as its own
// `MigrationsIR`, so the files and the journal are rebuilt from the
// chain on every generate, never read back off disk.
// ---------------------------------------------------------------------------

/** Separator between the statements of one migration file. */
export const STATEMENT_BREAKPOINT = "--> statement-breakpoint";

/** Migration file/journal tag.  Qualified with the module: the version
 *  alone is unique, but every module's first generation is named
 *  "Initial", and the module keeps the tag saying which one it is. */
export function migrationTag(version: string, module: string, name: string): string {
  return `${version}_${snake(module)}_${snake(name)}`;
}

/** Anchor for the journal's `when` values — epoch millis of the chain's base version
 *  (2026-01-01T00:00:00Z), the canonical first-migration instant.  `when` itself
 *  is `WHEN_BASE + ordinal * 2` (see `renderJournal`): drizzle treats it as an
 *  opaque monotonic integer, and anchoring it here keeps it readable as a
 *  plausible timestamp rather than a bare counter. */
const WHEN_BASE = Date.UTC(2026, 0, 1, 0, 0, 0);

/** One migration file: a generation's transactional unit (`<tag>.sql`), or
 *  its non-transactional one (`<tag>_concurrent.sql`, which sorts right after
 *  it and is marked with {@link NO_TRANSACTION_MARKER} on its first line). */
export interface MigrationUnit {
  version: string;
  tag: string;
  sql: string;
  /** The recorded entry the file renders ({@link entryIdentity}). */
  entry: string;
}

/** What an entry changes, as one hash: its recorded steps, not the SQL they
 *  render to, so an upgraded renderer leaves it alone.  The runner keeps it per
 *  applied file, and stops when the chain holds another entry at that place. */
function entryIdentity(steps: readonly MigrationStep[]): string {
  // A step read back from the chain's file may list its keys in another order.
  const ordered = (_key: string, value: unknown): unknown =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value;
  return contentHash(JSON.stringify(steps, ordered));
}

/** The migration files `generations` render to, in their order — one chain's
 *  folder.  The playground's runtime applies these same units to its
 *  in-browser database, so the SQL it runs and the SQL a deployed Hono backend
 *  runs agree. */
export function migrationUnits(generations: readonly MigrationsIR[]): MigrationUnit[] {
  const units: MigrationUnit[] = [];
  for (const m of generations) {
    if (m.steps.length === 0) continue;
    const tag = migrationTag(m.version, m.module, m.name);
    const entry = entryIdentity(m.steps);
    const { transactional, nonTransactional } = splitTransactionalSteps(m.steps);
    if (transactional.length > 0) {
      const sql = transactional.map(renderPgStep).join(`\n${STATEMENT_BREAKPOINT}\n`);
      units.push({ version: m.version, tag, sql: `${sql}\n`, entry });
    }
    if (nonTransactional.length > 0) {
      // One statement per breakpoint chunk: node-postgres sends a chunk as one
      // simple query, and a multi-statement query is an implicit transaction.
      const statements = nonTransactional.flatMap((s) => splitPgStatements(renderPgStep(s)));
      units.push({
        version: m.version,
        tag: `${tag}_concurrent`,
        sql: `${NO_TRANSACTION_MARKER}\n${statements.join(`\n${STATEMENT_BREAKPOINT}\n`)}\n`,
        entry,
      });
    }
  }
  return units;
}

/** The migrations folder, shipped in the image: the chain manifest and one
 *  folder per chain (`chainFolder`), each with its own `meta/_journal.json`. */
export const MIGRATIONS_DIR = NODE_FILES.migrations;

/** Emit the migration files, the per-chain journals, the chain manifest and
 *  the runner.  Both node persistence adapters apply the same files against
 *  the same ledgers, so a database either one migrated is current for the
 *  other; the MikroORM runner executes them through MikroORM's connection, so
 *  the project carries no Drizzle dependency. */
export function emitTypescriptMigrations(
  migrations: MigrationsIR[],
  out: Map<string, string>,
  tables: SystemTables,
  persistence: "drizzle" | "mikroorm" = "drizzle",
  sys?: Pick<SystemIR, "subdomains" | "deployables" | "dataSources">,
  /** The deployable keeps state in several databases (`platform/databases.ts`). */
  severalDatabases = false,
  security?: RowSecurityPlan,
): void {
  // The runner ships whenever the project migrates at boot — `index.ts`
  // imports it on exactly that condition.
  out.set(
    NODE_FILES.migrate,
    persistence === "mikroorm"
      ? renderMigrateMikroTs(tables.name.migrations, security)
      : renderMigrateTs(tables.name.migrations, security),
  );
  out.set(
    NODE_FILES.migrateCli,
    persistence === "mikroorm"
      ? severalDatabases
        ? MIGRATE_MIKRO_DATABASES_CLI_TS
        : MIGRATE_MIKRO_CLI_TS
      : severalDatabases
        ? MIGRATE_DATABASES_CLI_TS
        : MIGRATE_CLI_TS,
  );
  const root = MIGRATIONS_DIR;
  const passes = chainPasses(sys, migrations);
  for (const h of passHistories(passes)) {
    const units = migrationUnits(h.migrations);
    const folder = `${root}/${chainFolder(h)}`;
    for (const u of units) out.set(`${folder}/${u.tag}.sql`, u.sql);
    out.set(`${folder}/meta/_journal.json`, renderJournal(units));
  }
  // The manifest ships even when no chain has a step, so the runner and every
  // reader of the folder find the same (empty) answer.
  out.set(
    `${root}/${CHAIN_MANIFEST}`,
    renderChainManifest(
      passes.map((p) => ({
        ...p.history,
        ...(p.last ? {} : { through: migrationUnits(p.migrations).at(-1)!.tag }),
      })),
    ),
  );
  out.set(`${root}/${RUNTIME_GRANTS_MANIFEST}`, renderRuntimeGrants(passes, sys, tables));
  if (security) {
    out.set(NODE_FILES.rowPolicies, kitFile("node", NODE_FILES.rowPolicies));
    out.set(`${root}/${ROW_SECURITY_MANIFEST}`, renderRowSecurity(security));
  }
}

/** The tables under row-level security and what each lets through
 *  (`platform/row-policies.ts`, `src/ir/plan/row-security.ts`). */
const ROW_SECURITY_MANIFEST = "row-security.json";

function renderRowSecurity(plan: RowSecurityPlan): string {
  const secured = plan.secured.map((t) => {
    // A setting nobody made on a connection is null, and one that ended with its
    // transaction the empty text, which is no tenant either.
    const own = `"${TENANT_COLUMN}" = nullif(current_setting('${TENANT_SETTING}', true), '')::${renderPgType(t.tenantType).toLowerCase()}`;
    const using = t.class === "mixed" ? `"${TENANT_COLUMN}" is null or ${own}` : own;
    return {
      schema: t.schema ?? "public",
      table: t.name,
      using,
      check: t.anyTenantWrites ? "true" : using,
    };
  });
  const open = plan.open.map((t) => ({ schema: t.schema ?? "public", table: t.name }));
  return `${JSON.stringify({ secured, open }, null, 2)}\n`;
}

/** The manifest the runner reads to grant the runtime role (`RUNTIME_DB_ROLE`)
 *  its privileges after the chains apply: the deployable's own system-table
 *  schema (`systemSchema`), and the tables whose refused verbs it loses
 *  (`revoke`).  The system schema is named on its own because a deployable
 *  whose system tables are all created at runtime (the timer watermark, the
 *  seed marker) has no chain in it, yet its runtime still reads them. */
const RUNTIME_GRANTS_MANIFEST = "runtime-grants.json";

/** The tables whose aggregate refuses every update or every delete (the save
 *  precondition is the constant `false`, whichever capability spells it): the
 *  runtime role keeps SELECT and INSERT on them, and loses the refused verb.
 *  Read from the plan fact, so a `precondition onUpdate false` and
 *  `is appendOnly` revoke alike. */
function renderRuntimeGrants(
  passes: readonly ChainPass[],
  sys: Pick<SystemIR, "subdomains" | "deployables" | "dataSources"> | undefined,
  tables: SystemTables,
): string {
  const rows: { schema: string; table: string; revoke: string[]; columns?: string[] }[] = [];
  const contexts = (sys?.subdomains ?? []).flatMap((sd) => sd.contexts);
  for (const chain of passHistories(passes)) {
    // The deployable's own chain holds no aggregate.  A context's tables are its
    // chain's, as the last generation leaves them: another context may keep a
    // table of the same name.
    const ctx = chain.kind === "context" && contexts.find((c) => c.name === chain.name);
    if (!ctx) continue;
    const stored = chain.migrations.at(-1)?.next.tables ?? [];
    for (const agg of ctx.aggregates) {
      const moved = agg.builtin ? builtinDescriptor(agg.name).movedFields : undefined;
      const revoke = [
        ...(moved || refusesAlways(agg, "update") ? ["UPDATE"] : []),
        ...(moved || refusesAlways(agg, "delete") ? ["DELETE"] : []),
      ];
      const table = stored.find((t) => t.name === aggregateTableName(agg, ctx.aggregates));
      if (
        revoke.length > 0 &&
        table &&
        !rows.some((r) => r.table === table.name && r.schema === (table.schema ?? "public"))
      ) {
        rows.push({
          schema: table.schema ?? "public",
          table: table.name,
          revoke,
          ...(moved ? { columns: moved.map((f) => columnNamed(agg.fields, f)) } : {}),
        });
      }
    }
  }
  const systemSchema = tables.schema === undefined ? {} : { systemSchema: tables.schema };
  return `${JSON.stringify({ ...systemSchema, revoke: rows }, null, 2)}\n`;
}

function renderJournal(units: readonly MigrationUnit[]): string {
  // One row per emitted file of one chain, in chain order (ascending version,
  // then the transactional unit before its `_concurrent` companion).
  const ordered = units
    .map((u) => ({ version: u.version, tag: u.tag, entry: u.entry }))
    .sort((a, b) => {
      const d = BigInt(a.version) - BigInt(b.version);
      return d !== 0n ? (d < 0n ? -1 : 1) : a.tag < b.tag ? -1 : 1;
    });
  const entries: {
    idx: number;
    version: string;
    when: number;
    tag: string;
    breakpoints: boolean;
    entry: string;
  }[] = ordered.map((row, idx) => ({
    idx,
    version: "7",
    // `when` is the ordering key drizzle's runtime migrator compares against
    // the database: it applies an entry only when
    // `lastApplied.created_at < entry.when`, STRICTLY.  So the key must be
    //
    //   (1) strictly increasing down the journal — a tie or a decrease silently
    //       skips an entry, and its tables are never created;
    //   (2) unchanged for an entry that has already been applied — a bumped
    //       `when` re-runs it and the re-run dies on "already exists";
    //   (3) greater, for a newly recorded entry, than for every entry already
    //       applied — otherwise the watermark hides it forever.
    //
    // The position in chain order meets all three: the chain only ever grows
    // at its head, with a version above every existing one, so an entry's
    // position never moves and a new entry always lands last.
    //
    // Entries take the EVEN slots (`ordinal * 2`).  Requirement (2) is why the
    // factor stays: databases already deployed carry these values, and an odd
    // slot one of them may hold (an entry no longer in the journal) sits below
    // the next even one, so it never hides a new entry.
    when: WHEN_BASE + (idx + 1) * 2,
    tag: row.tag,
    breakpoints: true,
    // Drizzle ignores it; the emitted runner compares it (`renderReplacedCheck`).
    entry: row.entry,
  }));
  // Drizzle journal envelope.  Version "7" matches what drizzle-kit
  // 0.30.x emits for the postgresql dialect; if a future drizzle-kit
  // bumps this, the runtime migrator stays compatible (it doesn't read
  // the envelope version) but `drizzle-kit migrate` warns.
  return (
    JSON.stringify(
      {
        version: "7",
        dialect: "postgresql",
        entries,
      },
      null,
      2,
    ) + "\n"
  );
}

/** The runners' guard against a chain entry replaced after this database
 *  applied it: the watermark is a position, so the entry now at that position
 *  would be skipped in silence.  A ledger row without an identity (written
 *  before the ledger kept one) is not judged. */
const REPLACED_CHECK = `// The entry each journal position holds, by \`when\`.
function journalEntries(folder: string): Map<number, { tag: string; entry?: string }> {
  const journal = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as {
    entries: { tag: string; when: number; entry?: string }[];
  };
  return new Map<number, { tag: string; entry?: string }>(
    journal.entries.map((e) => [e.when, e]),
  );
}

// Where a pass over the chain stops: at \`through\`, or at the end of the journal.
function passEnd(chain: string, entries: Map<number, { tag: string }>, through: string | undefined): number {
  if (through === undefined) return Number.POSITIVE_INFINITY;
  for (const [when, entry] of entries) if (entry.tag === through) return when;
  throw new Error(\`migrations/\${chain}: the journal has no migration "\${through}", which chains.json names.\`);
}

// The journal is applied by position, so an entry that was replaced after this
// database applied it would never run here.
function refuseReplaced(
  chain: string,
  entries: Map<number, { tag: string; entry?: string }>,
  applied: { created_at: string | number | null; entry: string | null }[],
): void {
  for (const row of applied) {
    const now = entries.get(Number(row.created_at));
    if (!now?.entry || row.entry === null || row.entry === now.entry) continue;
    throw new Error(
      \`migrations/\${chain}: this database has already applied another migration in the place of "\${now.tag}", \` +
        "so that one would never run here. The model's change was not recorded, or a recorded migration was replaced " +
        "(\`ddd migrate remove\`, \`ddd migrate rebase\`) after this database applied it. Recreate the database; to keep " +
        "it, restore the migration it applied and record the change as a new one with \`ddd migrate add\`.",
    );
  }
}`;

/** How a runner spells its SQL: over Drizzle's handle or MikroORM's EntityManager. */
interface SqlSpelling {
  /** The handle's type. */
  db: string;
  /** What goes around a raw statement's text. */
  open: string;
  close: string;
  /** The role `db` signed in as. */
  currentRole: string;
  transaction: string;
  /** The transaction's handle, out of `tx`. */
  inTx: string;
  /** The rows a statement answers. */
  rowsOf: (call: string) => string;
}

const DRIZZLE_SQL: SqlSpelling = {
  db: "NodePgDatabase<any>",
  open: "sql.raw(",
  close: ")",
  currentRole:
    "(await db.execute<{ role: string }>(sql`select current_user as role`)).rows[0]!.role",
  transaction: "db.transaction",
  inTx: "tx as unknown as NodePgDatabase<any>",
  rowsOf: (call) => `(await ${call}).rows`,
};

const MIKRO_SQL: SqlSpelling = {
  db: "EntityManager",
  open: "",
  close: "",
  currentRole: '(await db.execute<{ role: string }[]>("select current_user as role"))[0]!.role',
  transaction: "db.transactional",
  inTx: "tx",
  rowsOf: (call) => `await ${call}`,
};

/** How `platform/row-policies.ts` runs a statement on the adapter's handle. */
const renderRowPolicyQuery = (
  d: SqlSpelling,
): string => `/** \`db\`, as platform/row-policies.ts runs its statements. */
export const rowPolicyQuery = (db: ${d.db}): ${refType(tsNamed(NODE_MODULES.rowPolicies, "Query"))} => async (statement) => ${d.rowsOf(`db.execute(${d.open}statement${d.close})`)};

`;

/** The log line of a migrate that turned row-level security on. */
const turnedOn = renderHonoBaseLogCall("rowSecurityTurnedOn", "tables: closed").replace(
  "baseLogger",
  T.baseLogger,
);

/** What the runner uses of it. */
const policy = (name: string): string => ref(tsNamed(NODE_MODULES.rowPolicies, name));

/** Ahead of each statement of a migration, in its transaction. */
const freeColumns = `await ${policy("freeColumns")}(rowPolicyQuery(tx), stmt);`;

/** Where the imports of it go. */
const rowPolicyImports = (security: RowSecurityPlan | undefined): string =>
  security ? `${tsImportSlot(NODE_MODULES.rowPolicies)}\n` : "";

/** The part of the runner that gives the runtime role its rights, the same on both
 *  adapters. */
const renderGrants = (d: SqlSpelling, security: RowSecurityPlan | undefined): string => {
  const secured = (security?.secured.length ?? 0) > 0;
  return `// Two roles per database: the MIGRATOR owns the schema and runs DDL (and the
// first-boot seed's marker table); the RUNTIME role owns nothing, so a REVOKE
// on it binds.  It is the role DATABASE_URL signs in as, unless RUNTIME_DB_ROLE
// names another.  With MIGRATOR_DATABASE_URL unset there is one role and
// nothing is granted.
const q = (id: string): string => \`"\${id.replace(/"/g, '""')}"\`;

interface RuntimeGrants {
  systemSchema?: string;
  /** \`columns\`: those of the table the role may still update. */
  revoke: { schema: string; table: string; revoke: string[]; columns?: string[] }[];
}

const readGrants = (root: string): RuntimeGrants =>
  JSON.parse(readFileSync(join(root, ${JSON.stringify(RUNTIME_GRANTS_MANIFEST)}), "utf8")) as RuntimeGrants;

${security ? renderRowPolicyQuery(d) : ""}const signedInAs = async (db: ${d.db}): Promise<string> =>
  ${d.currentRole};

/** Give the runtime role its rights on every table of \`schema\`, those the owner
 *  creates later included. */
async function grantSchema(owner: ${d.db}, schema: string, role: string): Promise<void> {
  const [s, r] = [q(schema), q(role)];
  for (const grant of [
    \`GRANT USAGE ON SCHEMA \${s} TO \${r}\`,
    \`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA \${s} TO \${r}\`,
    \`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA \${s} TO \${r}\`,
    \`ALTER DEFAULT PRIVILEGES IN SCHEMA \${s} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO \${r}\`,
    \`ALTER DEFAULT PRIVILEGES IN SCHEMA \${s} GRANT USAGE, SELECT ON SEQUENCES TO \${r}\`,
  ])
    await owner.execute(${d.open}grant${d.close});
}

/** The role to grant on \`owner\`'s database: undefined where the app signs in as the
 *  owner itself. */
async function runtimeRole(
  owner: ${d.db},
  runtime: ${d.db} | undefined,
): Promise<string | undefined> {
  const role = process.env.RUNTIME_DB_ROLE || (runtime && (await signedInAs(runtime)));
  return role && role !== (await signedInAs(owner)) ? role : undefined;
}

async function grantRuntimeRole(
  db: ${d.db},
  root: string,
  chains: Chain[],
  runtime: ${d.db} | undefined,
): Promise<void> {
  const role = await runtimeRole(db, runtime);
  if (role === undefined) return;
  const manifest = readGrants(root);
  const schemas = chains.map((c) => c.schema);
  // The system schema holds tables the owner creates at runtime (the timer
  // watermark, the seed marker) even when no chain migrates into it, and the
  // runtime role reads them: it is granted like a chain's.
  if (manifest.systemSchema !== undefined && !schemas.includes(manifest.systemSchema)) {
    await db.execute(${d.open}\`CREATE SCHEMA IF NOT EXISTS \${q(manifest.systemSchema)}\`${d.close});
    schemas.push(manifest.systemSchema);
  }
  // Together, so that a running replica never holds a right it is about to lose.
  await ${d.transaction}(async (tx) => {
    const owner = ${d.inTx};
${
  secured
    ? `    const query = rowPolicyQuery(owner);
    await ${policy("preparePlatformRole")}(query, role);
    // The platform role sees more rows, and may do no more with a table.
    const roles = [role, ${policy("platformRoleOf")}(role)];
    for (const role of roles) for (const schema of schemas) await grantSchema(owner, schema, role);
    for (const r of manifest.revoke) for (const role of roles) {`
    : `    for (const schema of schemas) await grantSchema(owner, schema, role);
    for (const r of manifest.revoke) {`
}
      if (!schemas.includes(r.schema)) continue;
      // Everything, so that a TRUNCATE or TRIGGER right somebody once granted goes too.
      const table = \`\${q(r.schema)}.\${q(r.table)}\`;
      const kept = ["SELECT", "INSERT", "UPDATE", "DELETE"].filter((right) => !r.revoke.includes(right));
      await owner.execute(${d.open}\`REVOKE ALL ON \${table} FROM \${q(role)}\`${d.close});
      await owner.execute(${d.open}\`GRANT \${kept.join(", ")} ON \${table} TO \${q(role)}\`${d.close});
      if (r.columns) {
        await owner.execute(${d.open}\`GRANT UPDATE (\${r.columns.map(q).join(", ")}) ON \${table} TO \${q(role)}\`${d.close});
      }
    }${
      security
        ? `
    ${secured ? "const closed = " : ""}await ${policy("applyRowPolicies")}(${secured ? "query" : "rowPolicyQuery(owner)"}, root, schemas, role);${
      secured
        ? `
    // A version of the app without \`rowSecurity: on\` reads no tenant's rows of these from here on.
    if (closed.length > 0) ${turnedOn}`
        : ""
    }`
        : ""
    }
  });
}

`;
};

/** `db/migrate.ts` — the boot-time runner.  Per chain it is Drizzle's own
 *  `node-postgres` migrator (a hash and `created_at` per applied file, the
 *  `created_at < when` watermark) with two differences: each chain keeps its
 *  ledger rows, keyed by the chain, in its own schema (`chains.json`), and a file whose first line is
 *  the no-transaction marker runs outside any transaction, each statement on
 *  its own, its ledger row written after its last statement.  Consecutive
 *  ordinary files of a chain still share one transaction, as Drizzle's do.  A
 *  failed non-transactional file is retried whole on the next boot; its
 *  statements are written to be re-runnable (`DROP INDEX CONCURRENTLY IF
 *  EXISTS` first). */
function renderMigrateTs(ledgerTable: string, security: RowSecurityPlan | undefined): string {
  return `// Auto-generated.  Boot-time migration runner over the chain journals.
//
// ${MIGRATIONS_DIR}/${CHAIN_MANIFEST} lists the migration chains in apply order:
// the deployable's own chain, then one chain per context (more than once, up to
// \`through\`, when another chain takes over its tables in between).  Each chain is a
// folder with its own meta/_journal.json and its own rows in the ledger
// "<schema>".${ledgerTable}, keyed by the chain's folder — a context's in the
// context's schema, so the context's history moves with it; the deployable's in
// the deployable's schema.  Within a chain the journal applies
// in order, exactly as drizzle-orm's node-postgres migrator does —
// consecutive pending files share one transaction — except a file whose first
// line is \`${NO_TRANSACTION_MARKER}\`.  Postgres refuses CREATE INDEX
// CONCURRENTLY inside a transaction block, so such a file runs statement by
// statement outside one, and is recorded after its last statement.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { is, type SQL, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
${rowPolicyImports(security)}
const NO_TRANSACTION = ${JSON.stringify(NO_TRANSACTION_MARKER)};

type Migration = ReturnType<typeof readMigrationFiles>[number];

interface Chain {
  folder: string;
  schema: string;
  /** The databases the chain goes in, on a deployable with several; absent,
   *  it goes in the one. */
  databases?: string[];
  /** The last migration of this pass over the chain.  A chain whose tables
   *  another chain takes over or refers to in between is listed once per pass. */
  through?: string;
}

function readChains(root: string): Chain[] {
  return (JSON.parse(readFileSync(join(root, ${JSON.stringify(CHAIN_MANIFEST)}), "utf8")) as { chains: Chain[] }).chains;
}

function inTransaction(m: Migration): boolean {
  return !(m.sql[0] ?? "").trimStart().startsWith(NO_TRANSACTION);
}

function ledger(schema: string): SQL {
  return sql.raw(\`"\${schema.replace(/"/g, '""')}"."${ledgerTable}"\`);
}

function record(schema: string, chain: string, m: Migration, entry: string | undefined): SQL {
  return sql\`insert into \${ledger(schema)} ("chain", "hash", "created_at", "entry") values (\${chain}, \${m.hash}, \${m.folderMillis}, \${entry ?? null})\`;
}

${REPLACED_CHECK}

async function migrateChain(db: NodePgDatabase<any>, root: string, chain: string, schema: string, through?: string): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder: join(root, chain) });
  const entries = journalEntries(join(root, chain));
  await db.execute(sql.raw(\`CREATE SCHEMA IF NOT EXISTS "\${schema.replace(/"/g, '""')}"\`));
  await db.execute(
    sql\`CREATE TABLE IF NOT EXISTS \${ledger(schema)} (id SERIAL PRIMARY KEY, chain text NOT NULL, hash text NOT NULL, created_at bigint)\`,
  );
  await db.execute(sql\`ALTER TABLE \${ledger(schema)} ADD COLUMN IF NOT EXISTS entry text\`);
  const applied = await db.execute<{ created_at: string | number | null; entry: string | null }>(
    sql\`select created_at, entry from \${ledger(schema)} where chain = \${chain} order by created_at desc\`,
  );
  refuseReplaced(chain, entries, applied.rows);
  const watermark = applied.rows[0] ? Number(applied.rows[0].created_at) : undefined;
  const end = passEnd(chain, entries, through);
  const pending = migrations.filter((m) => (watermark === undefined || watermark < m.folderMillis) && m.folderMillis <= end);
  for (let i = 0; i < pending.length; ) {
    const head = pending[i]!;
    if (!inTransaction(head)) {
      for (const stmt of head.sql) {
        if (stmt.trim().length > 0) await db.execute(sql.raw(stmt));
      }
      await db.execute(record(schema, chain, head, entries.get(head.folderMillis)?.entry));
      i++;
      continue;
    }
    let end = i;
    while (end < pending.length && inTransaction(pending[end]!)) end++;
    const batch = pending.slice(i, end);
    await db.transaction(async (tx) => {
      for (const m of batch) {
        for (const stmt of m.sql) ${
          security
            ? `{
          ${freeColumns}
          await tx.execute(sql.raw(stmt));
        }`
            : "await tx.execute(sql.raw(stmt));"
        }
        await tx.execute(record(schema, chain, m, entries.get(m.folderMillis)?.entry));
      }
    });
    i = end;
  }
}

${renderGrants(DRIZZLE_SQL, security)}/** Refuse to start on a \`db\` whose login could change a table the app promises never
 *  to.  Asked of every role the login can act as, inherited or by \`SET ROLE\`: a
 *  superuser, the owner of the table or of its schema, and a role with a right that
 *  changes stored rows or what an insert stores.  \`url\` and \`migratorUrl\` are the
 *  variables that name the app's login and the owner's. */
export async function requireRuntimeRole(
  db: NodePgDatabase<any>,
  config: { migrationsFolder: string; url?: string; migratorUrl?: string },
): Promise<void> {
  const { url = "DATABASE_URL", migratorUrl = "MIGRATOR_DATABASE_URL" } = config;
  const open: string[] = [];
  let login = "";
  for (const { schema, table, revoke, columns = [] } of readGrants(config.migrationsFolder).revoke) {
    const rights = [...revoke, "TRUNCATE", "TRIGGER"].join(", ");
    // Before Postgres 16 a role that creates roles can make itself a member of any.
    const { rows } = await db.execute<{ login: string; open: boolean }>(
      sql\`select session_user as login, exists (
                   select from pg_catalog.pg_class c
                     join pg_catalog.pg_namespace n on n.oid = c.relnamespace
                     join pg_catalog.pg_roles m on pg_has_role(session_user, m.oid, 'MEMBER')
                    where n.nspname = \${schema} and c.relname = \${table}
                      and (m.rolsuper or m.oid in (c.relowner, n.nspowner)
                           or (m.rolcreaterole and current_setting('server_version_num')::int < 160000)
                           or has_table_privilege(m.oid, c.oid, \${rights})
                           or (\${revoke.includes("UPDATE")} and exists (
                             select from pg_catalog.pg_attribute a
                              where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                                and a.attname <> all (string_to_array(\${columns.join(",")}, ','))
                                and has_column_privilege(m.oid, c.oid, a.attnum, 'UPDATE'))))
                 ) as open\`,
    );
    login = rows[0]!.login;
    if (rows[0]!.open) open.push(\`\${schema}.\${table} (\${revoke.join(", ")})\`);
  }
  if (open.length === 0) return;
  throw new Error(
    \`\${url} signs in as "\${login}", which can change what this app never changes: \${open.join(", ")}.  \` +
      \`Give the app a role of its own: create one that is no superuser, owns no schema or table and is in no group that has rights on them \` +
      \`(CREATE ROLE app LOGIN PASSWORD '…'), name it in \${url}, and name the owner of the tables in \${migratorUrl}.  \` +
      \`The owner migrates and gives the other role its rights at every start.\`,
  );
}

// Same signature as drizzle-orm's migrate(): any schema the app was built with.
// \`database\` names the database \`db\` connects to on a deployable with several:
// only the chains that go in it are applied there.  \`runtime\` is the app's own
// connection to the same database, whose role gets its rights on the tables.
export async function migrate(
  db: NodePgDatabase<any>,
  config: { migrationsFolder: string; database?: string; runtime?: NodePgDatabase<any> },
): Promise<void> {
  const chains = readChains(config.migrationsFolder).filter(
    (c) => config.database === undefined || c.databases === undefined || c.databases.includes(config.database),
  );
  for (const chain of chains) {
    await migrateChain(db, config.migrationsFolder, chain.folder, chain.schema, chain.through);
  }
  await grantRuntimeRole(db, config.migrationsFolder, chains, config.runtime);
}

/** Where the database differs from the tables the app was built with: a table
 *  or column the app reads is missing, or a column the app does not know is
 *  required of every insert.  An applied migration is never re-run, so a model
 *  change that was not recorded (\`ddd migrate add\`) shows up here and nowhere
 *  else.  Each table is looked for in every database in \`dbs\`. */
export async function schemaGaps(dbs: NodePgDatabase<any>[]): Promise<string[]> {
  const found = new Map<string, Map<string, boolean>>();
  for (const db of dbs) {
    const res = await db.execute<{ t: string; c: string; required: boolean }>(
      sql\`select n.nspname || '.' || c.relname as t, a.attname as c,
                 (a.attnotnull and not a.atthasdef and a.attidentity = '' and a.attgenerated = '') as required
            from pg_catalog.pg_attribute a
            join pg_catalog.pg_class c on c.oid = a.attrelid
            join pg_catalog.pg_namespace n on n.oid = c.relnamespace
           where a.attnum > 0 and not a.attisdropped and c.relkind in ('r', 'p')
             and n.nspname not in ('pg_catalog', 'information_schema')\`,
    );
    for (const row of res.rows) {
      const columns = found.get(row.t) ?? new Map<string, boolean>();
      columns.set(row.c, row.required);
      found.set(row.t, columns);
    }
  }
  const expected = new Map<string, Set<string>>();
  for (const table of Object.values(${T.schema})) {
    if (!is(table, PgTable)) continue;
    const { schema, name, columns } = getTableConfig(table);
    const key = \`\${schema ?? "public"}.\${name}\`;
    const known = expected.get(key) ?? new Set<string>();
    for (const column of columns) known.add(column.name);
    expected.set(key, known);
  }
  const gaps: string[] = [];
  for (const [table, columns] of expected) {
    const actual = found.get(table);
    if (!actual) {
      gaps.push(\`table \${table} is missing\`);
      continue;
    }
    for (const column of columns) {
      if (!actual.has(column)) gaps.push(\`column \${table}.\${column} is missing\`);
    }
    for (const [column, required] of actual) {
      if (required && !columns.has(column)) {
        gaps.push(\`column \${table}.\${column} is NOT NULL with no default and the app does not write it\`);
      }
    }
  }
  return gaps;
}

/** Run \`fn\` as the migrator when \`migratorUrl\` (MIGRATOR_DATABASE_URL, or a
 *  further database's) names one, else on \`db\`. */
export async function asMigrator<D extends NodePgDatabase<any>, T>(
  db: D,
  fn: (owner: D) => Promise<T>,
  migratorUrl = "MIGRATOR_DATABASE_URL",
): Promise<T> {
  const url = process.env[migratorUrl];
  if (!url) return fn(db);
  // Loaded by a computed specifier, so that a bundle for a host without \`pg\` still
  // builds; such a host never sets MIGRATOR_DATABASE_URL.
  const load = (...parts: string[]): Promise<any> => import(parts.join(""));
  const { default: pg } = await load("p", "g");
  const { drizzle } = await load("drizzle-orm", "/node-postgres");
  const pool = new pg.Pool({ connectionString: url });
  try {
    return await fn(drizzle(pool, { schema: (db as any)._.fullSchema }) as unknown as D);
  } finally {
    await pool.end();
  }
}
`;
}

/** `db/migrate-cli.ts` — the out-of-band entry `npm run db:migrate` runs
 *  (via `tsx`).  It opens a pool from `DATABASE_URL` and calls the same
 *  `migrate` the boot path calls, so the ledger, the watermark and the
 *  no-transaction handling are the boot runner's.  A separate file for the
 *  same reason as `db/seed-cli.ts`: `db/migrate.ts` is bundled into
 *  `dist/index.js` and must carry no self-executing entry. */
const MIGRATE_CLI_TS = `// Auto-generated.  Do not edit by hand.
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { migrate } from "${NODE_MODULES.migrate}";

// Standalone migration (npm run db:migrate).  The server boot path calls the
// same migrate() from index.ts.
async function main(): Promise<void> {
  const url = process.env.MIGRATOR_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error("MIGRATOR_DATABASE_URL or DATABASE_URL is required to run migrations.");
  }
  const pool = new pg.Pool({ connectionString: url });
  // The app's own role gets its rights on the tables.
  const runtime = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : undefined;
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: "./${NODE_FILES.migrations}",
      runtime: runtime && drizzle(runtime),
    });
  } finally {
    await pool.end();
    await runtime?.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
`;

/** The rest of a several-databases `platform/migrate-cli.ts`: each database gets
 *  the chains that go in it, as at boot.  The runner is told which database it is
 *  on; left untold it applies every chain to the one it is given.  Every address
 *  is read before the first migration, so a missing one changes nothing. */
const migrateDatabasesMain = (address: string, migrateOne: string, runtime = false): string => `
// Standalone migration (npm run db:migrate) of every database.  The server boot
// path calls the same migrate() from index.ts.
async function main(): Promise<void> {
  const targets = DATABASES.map((d) => {
${address}
    return { name: d.name, url${runtime ? ", runtimeUrl: process.env[d.url]" : ""} };
  });
  for (const { name, url${runtime ? ", runtimeUrl" : ""} } of targets) {
${migrateOne}
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
`;

const MIGRATE_DATABASES_CLI_TS = `// Auto-generated.  Do not edit by hand.
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { DATABASES } from "${NODE_MODULES.databases}";
import { migrate } from "${NODE_MODULES.migrate}";
${migrateDatabasesMain(
  `    const url = process.env[d.migratorUrl] || process.env[d.url];
    if (!url) throw new Error(\`\${d.migratorUrl} or \${d.url} is required to run migrations.\`);`,
  `    const pool = new pg.Pool({ connectionString: url });
    // The app's own role gets its rights on the tables.
    const runtime = runtimeUrl ? new pg.Pool({ connectionString: runtimeUrl }) : undefined;
    try {
      await migrate(drizzle(pool), {
        migrationsFolder: "./${NODE_FILES.migrations}",
        database: name,
        runtime: runtime && drizzle(runtime),
      });
    } finally {
      await pool.end();
      await runtime?.end();
    }`,
  true,
)}`;

const MIGRATE_MIKRO_DATABASES_CLI_TS = `// Auto-generated.  Do not edit by hand.
import { MikroORM } from "@mikro-orm/postgresql";
import { mikroConfigFor } from "${NODE_MODULES.mikroConfig}";
import { DATABASES } from "${NODE_MODULES.databases}";
import { asMigrator, migrate } from "${NODE_MODULES.migrate}";
${migrateDatabasesMain(
  `    const url = process.env[d.url];
    if (!url) throw new Error(\`\${d.url} is required to run migrations.\`);`,
  `    const orm = await MikroORM.init(mikroConfigFor(url, name));
    try {
      // The app's own role gets its rights on the tables.
      await asMigrator(
        orm.em,
        (owner) => migrate(owner, { migrationsFolder: "./${NODE_FILES.migrations}", database: name, runtime: orm.em }),
        DATABASES.find((d) => d.name === name)?.migratorUrl,
      );
    } finally {
      await orm.close();
    }`,
)}`;

/** `db/migrate.ts` on `persistence: mikroorm` — the same runner as
 *  {@link renderMigrateTs} over the same chains, journals and ledger rows (the
 *  `sha256` of a file's text, the journal's \`when\`), executed through the
 *  MikroORM EntityManager. */
function renderMigrateMikroTs(ledgerTable: string, security: RowSecurityPlan | undefined): string {
  return `// Auto-generated.  Boot-time migration runner over the chain journals.
//
// ${MIGRATIONS_DIR}/${CHAIN_MANIFEST} lists the migration chains in apply order:
// the deployable's own chain, then one chain per context (more than once, up to
// \`through\`, when another chain takes over its tables in between).  Each chain is a
// folder with its own meta/_journal.json and its own rows, keyed by the
// chain's folder, in "<schema>".${ledgerTable} — the ledger the Drizzle runner
// keeps (the same chain, hash and created_at per file), so a database either node adapter
// migrated is current for the other.  Within a chain, consecutive pending
// files share one transaction, except a file whose first line is
// \`${NO_TRANSACTION_MARKER}\`: Postgres refuses CREATE INDEX CONCURRENTLY
// inside a transaction block, so such a file runs statement by statement
// outside one, and is recorded after its last statement.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type EntityManager, MikroORM } from "@mikro-orm/postgresql";
${rowPolicyImports(security)}
const NO_TRANSACTION = ${JSON.stringify(NO_TRANSACTION_MARKER)};
const BREAKPOINT = ${JSON.stringify(STATEMENT_BREAKPOINT)};

interface Migration {
  sql: string[];
  hash: string;
  folderMillis: number;
}

interface Chain {
  folder: string;
  schema: string;
  /** The databases the chain goes in, on a deployable with several; absent,
   *  it goes in the one. */
  databases?: string[];
  /** The last migration of this pass over the chain.  A chain whose tables
   *  another chain takes over or refers to in between is listed once per pass. */
  through?: string;
}

function readChains(root: string): Chain[] {
  return (JSON.parse(readFileSync(join(root, ${JSON.stringify(CHAIN_MANIFEST)}), "utf8")) as { chains: Chain[] }).chains;
}

function readMigrations(folder: string): Migration[] {
  const journal = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as {
    entries: { tag: string; when: number }[];
  };
  return journal.entries.map((e) => {
    const text = readFileSync(join(folder, \`\${e.tag}.sql\`), "utf8");
    return {
      sql: text.split(BREAKPOINT),
      hash: createHash("sha256").update(text).digest("hex"),
      folderMillis: e.when,
    };
  });
}

function inTransaction(m: Migration): boolean {
  return !(m.sql[0] ?? "").trimStart().startsWith(NO_TRANSACTION);
}

function quoted(schema: string): string {
  return \`"\${schema.replace(/"/g, '""')}"\`;
}

function ledger(schema: string): string {
  return \`\${quoted(schema)}."${ledgerTable}"\`;
}

function literal(text: string): string {
  return \`'\${text.replace(/'/g, "''")}'\`;
}

// The hash is hex and the watermark an integer, so both inline safely.
function record(schema: string, chain: string, m: Migration, entry: string | undefined): string {
  return \`insert into \${ledger(schema)} ("chain", "hash", "created_at", "entry") values (\${literal(chain)}, '\${m.hash}', \${m.folderMillis}, \${entry === undefined ? "null" : literal(entry)})\`;
}

${REPLACED_CHECK}

async function migrateChain(em: EntityManager, root: string, chain: string, schema: string, through?: string): Promise<void> {
  const migrations = readMigrations(join(root, chain));
  const entries = journalEntries(join(root, chain));
  const db = em.fork();
  await db.execute(\`CREATE SCHEMA IF NOT EXISTS \${quoted(schema)}\`);
  await db.execute(
    \`CREATE TABLE IF NOT EXISTS \${ledger(schema)} (id SERIAL PRIMARY KEY, chain text NOT NULL, hash text NOT NULL, created_at bigint)\`,
  );
  await db.execute(\`ALTER TABLE \${ledger(schema)} ADD COLUMN IF NOT EXISTS entry text\`);
  const applied = await db.execute<{ created_at: string | number | null; entry: string | null }[]>(
    \`select created_at, entry from \${ledger(schema)} where chain = \${literal(chain)} order by created_at desc\`,
  );
  refuseReplaced(chain, entries, applied);
  const watermark = applied[0] ? Number(applied[0].created_at) : undefined;
  const end = passEnd(chain, entries, through);
  const pending = migrations.filter((m) => (watermark === undefined || watermark < m.folderMillis) && m.folderMillis <= end);
  for (let i = 0; i < pending.length; ) {
    const head = pending[i]!;
    if (!inTransaction(head)) {
      for (const stmt of head.sql) {
        if (stmt.trim().length > 0) await db.execute(stmt);
      }
      await db.execute(record(schema, chain, head, entries.get(head.folderMillis)?.entry));
      i++;
      continue;
    }
    let end = i;
    while (end < pending.length && inTransaction(pending[end]!)) end++;
    const batch = pending.slice(i, end);
    await db.transactional(async (tx) => {
      for (const m of batch) {
        for (const stmt of m.sql) if (stmt.trim().length > 0) ${
          security
            ? `{
          ${freeColumns}
          await tx.execute(stmt);
        }`
            : "await tx.execute(stmt);"
        }
        await tx.execute(record(schema, chain, m, entries.get(m.folderMillis)?.entry));
      }
    });
    i = end;
  }
}

${renderGrants(MIKRO_SQL, security)}/** Run \`fn\` as the migrator when \`migratorUrl\` (MIGRATOR_DATABASE_URL, or a
 *  further database's) names one, else on \`em\`. */
export async function asMigrator<T>(
  em: EntityManager,
  fn: (owner: EntityManager) => Promise<T>,
  migratorUrl = "MIGRATOR_DATABASE_URL",
): Promise<T> {
  const url = process.env[migratorUrl];
  if (!url) return fn(em);
  // The config refuses to load without DATABASE_URL, which a test sets first.
  const { default: config } = await import("${NODE_MODULES.mikroConfig}");
  // Its own context name: a transaction of the app never becomes the migrator's.
  const orm = await MikroORM.init({ ...config, clientUrl: url, contextName: "migrator" });
  try {
    return await fn(orm.em);
  } finally {
    await orm.close();
  }
}

// \`database\` names the database \`em\` connects to on a deployable with several:
// only the chains that go in it are applied there.  \`runtime\` is the app's own
// connection to the same database, whose role gets its rights on the tables.
export async function migrate(
  em: EntityManager,
  config: { migrationsFolder: string; database?: string; runtime?: EntityManager },
): Promise<void> {
  const chains = readChains(config.migrationsFolder).filter(
    (c) => config.database === undefined || c.databases === undefined || c.databases.includes(config.database),
  );
  for (const chain of chains) {
    await migrateChain(em, config.migrationsFolder, chain.folder, chain.schema, chain.through);
  }
  await grantRuntimeRole(em, config.migrationsFolder, chains, config.runtime);
}
`;
}

/** `db/migrate-cli.ts` on `persistence: mikroorm` — {@link MIGRATE_CLI_TS}'s
 *  twin over the MikroORM connection. */
const MIGRATE_MIKRO_CLI_TS = `// Auto-generated.  Do not edit by hand.
import { MikroORM } from "@mikro-orm/postgresql";
import mikroConfig from "${NODE_MODULES.mikroConfig}";
import { asMigrator, migrate } from "${NODE_MODULES.migrate}";

// Standalone migration (npm run db:migrate).  The server boot path calls the
// same migrate() from index.ts.
async function main(): Promise<void> {
  const orm = await MikroORM.init(mikroConfig);
  try {
    // The app's own role gets its rights on the tables.
    await asMigrator(orm.em, (owner) =>
      migrate(owner, { migrationsFolder: "./${NODE_FILES.migrations}", runtime: orm.em }),
    );
  } finally {
    await orm.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
`;
