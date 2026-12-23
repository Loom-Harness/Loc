// The operator jobs of a node deployable (`src/ir/plan/ops-jobs.ts`): entry
// points beside the server, shipped in the same image and run by hand or by a
// scheduler (docs/tenancy.md → "Purging a closed org", docs/boundaries.md).
//
//   host/purge-org.ts     delete one closed org's rows
//   host/purge-audit.ts   delete audit entries past the retention period
//
// They are not routes: the runtime role may not delete from an append-only table,
// so a job connects as the role that owns the tables (MIGRATOR_DATABASE_URL, the
// one migrations run as).  `platform/purge.store.ts` holds every statement.
//
// Each purge is ONE statement of data-modifying CTEs.  Postgres checks foreign
// keys after the whole statement, so the tables need no order and a cycle of
// references between an org's rows deletes too; a row of another org still
// referencing one of them fails the statement, and nothing is deleted.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { LogEvents } from "../../../generator/_obs/log-events.js";
import { NODE_FILES, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { AuditTable, InDatabases, OrgTable } from "../../../ir/plan/ops-jobs.js";
import { type DatabaseBinding, databaseEnvs } from "../../../ir/util/databases.js";
import { lines } from "../../../util/code-builder.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";

const quoted = (id: string): string => `"${id.replace(/"/g, '""')}"`;
const tableSql = (t: { schema: string | undefined; name: string }): string =>
  t.schema === undefined ? quoted(t.name) : `${quoted(t.schema)}.${quoted(t.name)}`;

/** The rows of `t` that belong to `{org}`.  An org id is compared without case: a
 *  token may spell the uuid in either, and the column stores what the token said. */
function orgPredicate(t: OrgTable): string {
  const is = (expr: string): string => `lower(${expr}) = lower({org}::text)`;
  switch (t.org.kind) {
    case "column":
      return is(`${quoted(t.org.column)}::text`);
    case "document":
      return is(`"data"->>'${t.org.field}'`);
    case "owner":
      return `${quoted(t.org.column)} IN (SELECT "id" FROM ${tableSql(t.org.owner)} WHERE ${orgPredicate(t.org.owner)})`;
  }
}

/** One statement deleting `rows` of each table and answering how many of each. */
function deleteStatement(
  tables: readonly { schema: string | undefined; name: string; where: string }[],
): string {
  const deletes = tables.map(
    (t, i) => `d${i} AS (DELETE FROM ${tableSql(t)} WHERE ${t.where} RETURNING 1)`,
  );
  const counts = tables.map((t, i) => {
    const name = `${t.schema === undefined ? "" : `${t.schema}.`}${t.name}`.replace(/'/g, "''");
    return `SELECT '${name}' AS "table", (SELECT count(*)::int FROM d${i}) AS "rows"`;
  });
  return `WITH ${deletes.join(",\n")}\n${counts.join("\nUNION ALL ")}`;
}

/** `text` as a template literal: one table per line, as it is read. */
const templateText = (text: string): string => `\`${text.replace(/[\\`$]/g, "\\$&")}\``;

export interface OpsJobs {
  readonly persistence: "drizzle" | "mikroorm";
  /** Every database of the deployable, first one first. */
  readonly databases: readonly DatabaseBinding[];
  /** Present when the deployable hosts a registry whose orgs can be closed. */
  readonly org?: {
    readonly tables: readonly InDatabases<OrgTable>[];
    /** The database the registry is in. */
    readonly registryDatabase: string;
  };
  readonly audit: readonly InDatabases<AuditTable>[];
}

/** The statement of each database that holds one of `tables`. */
function perDatabase<X extends { schema: string | undefined; name: string }>(
  databases: readonly DatabaseBinding[],
  tables: readonly InDatabases<X>[],
  where: (t: X) => string,
): [string, string][] {
  return databases.flatMap((db): [string, string][] => {
    const here = tables.filter((t) => t.databases === undefined || t.databases.includes(db.name));
    if (here.length === 0) return [];
    const rows = here.map(({ table: t }) => ({ schema: t.schema, name: t.name, where: where(t) }));
    return [[db.name, deleteStatement(rows)]];
  });
}

/** `platform/purge.store.ts`. */
export function renderPurgeStore(jobs: OpsJobs): string {
  const mikro = jobs.persistence === "mikroorm";
  const type = (name: string): string => refType(tsNamed(NODE_MODULES.store, name));
  const table = (name: string, doc: string, rows: [string, string][]): string[] => [
    `/** ${doc}, by database. */`,
    `const ${name}: Readonly<Record<string, string>> = {`,
    ...rows.map(([db, text]) => `  ${JSON.stringify(db)}: ${templateText(text)},`),
    `};`,
    ``,
  ];
  const run = mikro
    ? [
        `  const parts = text.split(token);`,
        `  const rows = (await conn.getConnection().execute(parts.join("?"), parts.slice(1).map(() => value))) as Purged[];`,
      ]
    : [
        `  const parts = text.split(token).flatMap((part, i) => (i === 0 ? [${T.sql}.raw(part)] : [${T.sql}.param(value), ${T.sql}.raw(part)]));`,
        `  const rows = (await conn.execute(${T.sql}.join(parts))).rows as unknown as Purged[];`,
      ];
  const opener = (o: {
    name: string;
    doc: string;
    method: string;
    param: string;
    table: string;
    token: string;
    value: string;
  }): string[] => [
    `/** ${o.doc} */`,
    `export function ${o.name}(db: ${type("Db")}, _within: ${type("SystemScope")}, database: string) {`,
    `  const conn = ${ref(tsNamed(NODE_MODULES.store, "sqlOf"))}<Conn>(db);`,
    `  return {`,
    `    async ${o.method}(${o.param}): Promise<Purged[]> {`,
    `      const text = ${o.table}[database];`,
    `      return text === undefined ? [] : remove(conn, text, ${JSON.stringify(o.token)}, ${o.value});`,
    `    },`,
    `  };`,
    `}`,
    ``,
  ];
  return lines(
    `// What the operator jobs delete.  Each purge is one statement: it deletes from`,
    `// every table or from none, and answers how many rows went from each.`,
    ``,
    `export interface Purged {`,
    `  table: string;`,
    `  rows: number;`,
    `}`,
    ``,
    `type Conn = ${mikro ? TT.EntityManager : TT.NodePgDatabase};`,
    ``,
    ...(jobs.org
      ? table(
          "ORG_ROWS",
          "Deletes every row of the org `{org}`",
          perDatabase(jobs.databases, jobs.org.tables, orgPredicate),
        )
      : []),
    ...(jobs.audit.length > 0
      ? table(
          "OLD_AUDIT_ENTRIES",
          "Deletes every audit entry written before `{cutoff}`",
          perDatabase(jobs.databases, jobs.audit, () => `"at" < {cutoff}::timestamptz`),
        )
      : []),
    `async function remove(conn: Conn, text: string, token: string, value: string): Promise<Purged[]> {`,
    ...run,
    `  return rows.filter((r) => r.rows > 0);`,
    `}`,
    ``,
    ...(jobs.org
      ? opener({
          name: "openOrgRows",
          doc: "Every row of one org in `database`; the registry row is not one of them.",
          method: "purge",
          param: "org: string",
          table: "ORG_ROWS",
          token: "{org}",
          value: "org",
        })
      : []),
    ...(jobs.audit.length > 0
      ? opener({
          name: "openAuditEntries",
          doc: "The audit entries in `database`.",
          method: "purgeBefore",
          param: "cutoff: Date",
          table: "OLD_AUDIT_ENTRIES",
          token: "{cutoff}",
          value: "cutoff.toISOString()",
        })
      : []),
  );
}

/** `platform/job-databases.ts`: the connections a job runs on. */
export function renderJobDatabases(jobs: OpsJobs): string {
  const mikro = jobs.persistence === "mikroorm";
  const several = jobs.databases.length > 1;
  const db = refType(tsNamed(NODE_MODULES.store, "Db"));
  const rows = jobs.databases.map((d) => {
    const env = databaseEnvs(d);
    return `  { name: ${JSON.stringify(d.name)}, url: ${JSON.stringify(env.url)}, migratorUrl: ${JSON.stringify(env.migratorUrl)} },`;
  });
  const config = several
    ? `${ref(tsNamed(NODE_MODULES.mikroConfig, "mikroConfigFor"))}(url, name)`
    : "{ ...mikroConfig, clientUrl: url }";
  const open = mikro
    ? [
        `      const orm = await MikroORM.init(${config});`,
        `      closers.push(() => orm.close());`,
        `      databases.set(name, orm.em);`,
      ]
    : [
        `      const pool = new pg.Pool({ connectionString: url });`,
        `      closers.push(() => pool.end());`,
        `      databases.set(name, drizzle(pool));`,
      ];
  return lines(
    `// The databases an operator job works on, each opened as the role that owns its`,
    `// tables: the runtime role may not delete from an append-only table.`,
    ...(mikro
      ? [
          `import { MikroORM } from "@mikro-orm/postgresql";`,
          ...(several ? [] : [`import mikroConfig from "${NODE_MODULES.mikroConfig}";`]),
        ]
      : [`import { drizzle } from "drizzle-orm/node-postgres";`, `import pg from "pg";`]),
    ``,
    `const DATABASES = [`,
    ...rows,
    `] as const;`,
    ``,
    `/** Run \`job\` on every database's connection, then close them. */`,
    `export async function withOwnerDatabases(job: (databases: ReadonlyMap<string, ${db}>) => Promise<void>): Promise<void> {`,
    `  const databases = new Map<string, ${db}>();`,
    `  const closers: (() => Promise<unknown>)[] = [];`,
    `  try {`,
    `    for (const { name, url: runtimeUrl, migratorUrl } of DATABASES) {`,
    `      const url = process.env[migratorUrl] ?? process.env[runtimeUrl];`,
    "      if (!url) throw new Error(`${migratorUrl} or ${runtimeUrl} is required.`);",
    ...open,
    `    }`,
    `    await job(databases);`,
    `  } finally {`,
    `    for (const close of closers) await close();`,
    `  }`,
    `}`,
    ``,
  );
}

const runJob = [
  `main().catch((err: unknown) => {`,
  `  console.error(err instanceof Error ? err.message : err);`,
  `  process.exitCode = 1;`,
  `});`,
  ``,
];

/** `host/purge-org.ts`. */
export function renderPurgeOrgJob(org: NonNullable<OpsJobs["org"]>): string {
  const withDbs = ref(tsNamed(NODE_MODULES.jobDatabases, "withOwnerDatabases"));
  const scope = ref(tsNamed(NODE_MODULES.store, "systemScope"));
  const closed = ref(tsNamed(NODE_MODULES.closedOrgStore, "openClosedOrgs"));
  const rows = ref(tsNamed(NODE_MODULES.purgeStore, "openOrgRows"));
  return lines(
    `// Operator job: delete every row of one CLOSED org.  It cannot be undone.`,
    `//`,
    `//   node dist/purge-org.js <org id>`,
    `//`,
    `// The registry row stays: it is what says the org is closed.`,
    ``,
    `async function main(): Promise<void> {`,
    `  const org = process.argv[2];`,
    `  if (!org) throw new Error("usage: purge-org <org id>");`,
    `  await ${withDbs}(async (databases) => {`,
    `    const within = ${scope}("purge a closed org");`,
    `    const registry = databases.get(${JSON.stringify(org.registryDatabase)})!;`,
    `    if (!(await ${closed}(registry, within).isClosed(org))) {`,
    "      throw new Error(`org ${org} is not closed: only a closed org's rows are purged.`);",
    `    }`,
    `    for (const [database, db] of databases) {`,
    `      const purged = await ${rows}(db, within, database).purge(org);`,
    `      ${T.baseLogger}.${LogEvents.orgPurged.level}({ event: ${JSON.stringify(LogEvents.orgPurged.event)}, org_context: org, database, purged });`,
    `    }`,
    `  });`,
    `}`,
    ``,
    ...runJob,
  );
}

/** `host/purge-audit.ts`. */
export function renderPurgeAuditJob(): string {
  const withDbs = ref(tsNamed(NODE_MODULES.jobDatabases, "withOwnerDatabases"));
  const scope = ref(tsNamed(NODE_MODULES.store, "systemScope"));
  const entries = ref(tsNamed(NODE_MODULES.purgeStore, "openAuditEntries"));
  const env = RUNTIME_ENV.auditRetentionDays;
  return lines(
    `// Operator job: delete the audit entries older than ${env} days.  It`,
    `// cannot be undone, so there is no default: without the variable it refuses.`,
    `//`,
    `//   ${env}=2555 node dist/purge-audit.js`,
    ``,
    `async function main(): Promise<void> {`,
    `  const days = Number(process.env.${env});`,
    `  if (!Number.isInteger(days) || days <= 0) {`,
    `    throw new Error("${env} is required: how many days an audit entry is kept, a whole number above 0.");`,
    `  }`,
    `  const cutoff = new Date(Date.now() - days * 86_400_000);`,
    `  await ${withDbs}(async (databases) => {`,
    `    const within = ${scope}("audit retention");`,
    `    for (const [database, db] of databases) {`,
    `      const purged = await ${entries}(db, within, database).purgeBefore(cutoff);`,
    `      ${T.baseLogger}.${LogEvents.auditPurged.level}({ event: ${JSON.stringify(LogEvents.auditPurged.event)}, cutoff, database, purged });`,
    `    }`,
    `  });`,
    `}`,
    ``,
    ...runJob,
  );
}

/** The job entry points `jobs` has, as the npm script that runs each from source
 *  and its file. */
export function jobEntries(jobs: OpsJobs | undefined): { script: string; file: string }[] {
  return [
    ...(jobs?.org ? [{ script: "purge:org", file: NODE_FILES.purgeOrg }] : []),
    ...(jobs && jobs.audit.length > 0
      ? [{ script: "purge:audit", file: NODE_FILES.purgeAudit }]
      : []),
  ];
}
