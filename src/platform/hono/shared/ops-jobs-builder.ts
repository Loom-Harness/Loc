// The operator jobs of a node deployable (`src/ir/plan/ops-jobs.ts`): entry
// points beside the server, shipped in the same image and run by hand or by a
// scheduler (docs/tenancy.md → "Purging a closed tenant", docs/boundaries.md).
//
//   host/purge-tenant.ts  delete one closed tenant's rows and files
//   host/purge-audit.ts   delete audit entries and access records past the
//                         retention period
//   host/dead-letters.ts  list, retry or discard the parked deliveries that have
//                         no tenant
//
// They are not routes: the runtime role may not delete from an append-only table,
// so a job connects as the role that owns the tables (MIGRATOR_DATABASE_URL, the
// one migrations run as).  `platform/purge.store.ts` holds every statement.
//
// Each purge is ONE statement of data-modifying CTEs.  Postgres checks foreign
// keys after the whole statement, so the tables need no order and a cycle of
// references between a tenant's rows deletes too; a row of another tenant still
// referencing one of them fails the statement, and nothing is deleted.
//
// The tenant purge is safe to run again after a crash.  In each database the rows
// and the files they hold go in one transaction, the files last: until it
// commits, the rows still name every file, and deleting a file twice is fine.

import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, refType, tsNamed } from "../../../generator/_imports/ts.js";
import { LogEvents } from "../../../generator/_obs/log-events.js";
import { tsInstantWire } from "../../../generator/typescript/codec-spelling.js";
import { fileKeyDigest } from "../../../generator/typescript/file-keys.js";
import { NODE_FILES, NODE_MODULES, resourceModule } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { type StoredName, storedNameSql } from "../../../ir/plan/delivery.js";
import type {
  AgedTable,
  InDatabases,
  ReferenceIntoTenant,
  TableName,
  TenantPurge,
  TenantTable,
} from "../../../ir/plan/ops-jobs.js";
import { type DatabaseBinding, databaseEnvs } from "../../../ir/util/databases.js";
import { lines } from "../../../util/code-builder.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";
import { TENANT_COLUMN } from "../../../util/tenant-names.js";

const quoted = (id: string): string => `"${id.replace(/"/g, '""')}"`;
const tableSql = (t: TableName): string =>
  t.schema === undefined ? quoted(t.name) : `${quoted(t.schema)}.${quoted(t.name)}`;

/** The rows of `t` that belong to `{tenant}`. */
const tenantPredicate = (t: TenantTable): string => `${quoted(t.tenantColumn)} = {tenant}::uuid`;

/** The rows outside `{tenant}` that name one of its rows through `r`. */
const referringRows = (r: ReferenceIntoTenant): string =>
  `${quoted(r.column)} IN (SELECT "id" FROM ${tableSql(r.target)} WHERE ${tenantPredicate(r.target)})` +
  (r.tenantColumn === undefined
    ? ""
    : ` AND (${quoted(r.tenantColumn)} = {tenant}::uuid) IS NOT TRUE`);

/** `text` as a template literal. */
const templateText = (text: string): string => `\`${text.replace(/[\\`$]/g, "\\$&")}\``;

export interface OpsJobs {
  readonly persistence: "drizzle" | "mikroorm";
  /** Every database of the deployable, first one first. */
  readonly databases: readonly DatabaseBinding[];
  /** Present when the deployable hosts a registry whose tenants can be closed. */
  readonly tenant?: TenantPurge & {
    /** The database the registry is in. */
    readonly registryDatabase: string;
    /** The object store that holds uploaded files. */
    readonly files?: { readonly resource: string; readonly sourceType: string };
    /** Places outside the deployable's tables that may hold the tenant's data. */
    readonly notCovered: readonly string[];
  };
  readonly aged: readonly InDatabases<AgedTable>[];
  /** The parked deliveries that are listed to nobody in the app. */
  readonly parked?: ParkedForOperator;
}

export interface ParkedForOperator {
  /** The outbox table (quoted). */
  readonly table: string;
  /** Under a tenancy: those with no tenant. */
  readonly untenanted: boolean;
  /** Those whose name is two events' now (`ambiguousNames`). */
  readonly ambiguous: readonly StoredName[];
}

/** `const <name>`: per database, its rows of `tables` as `row` spells them. */
function perDatabase<X>(
  jobs: OpsJobs,
  doc: string,
  name: string,
  type: string,
  tables: readonly InDatabases<X>[],
  row: (t: X) => string,
): string[] {
  return [
    `/** ${doc} */`,
    `const ${name}: Readonly<Record<string, readonly ${type}[]>> = {`,
    ...jobs.databases.flatMap((db) => {
      const here = tables.filter((t) => t.databases === undefined || t.databases.includes(db.name));
      return [
        `  ${JSON.stringify(db.name)}: [`,
        ...here.map(({ table }) => `    ${row(table)},`),
        `  ],`,
      ];
    }),
    `};`,
    ``,
  ];
}

/** `t` as a message names it. */
const named = (t: TableName): string => [t.schema, t.name].filter(Boolean).join(".");

const ofReferences = (
  tenant: TenantPurge,
  cascades: boolean,
): readonly InDatabases<ReferenceIntoTenant>[] =>
  tenant.references.filter((r) => r.table.cascades === cascades);

const tableEntry = (table: TableName, where: string): string =>
  `{ table: ${templateText(tableSql(table))}, where: ${templateText(where)} }`;

/** The key of an uploaded file that names its tenant and uploader. */
const FILE_KEY_SQL =
  "[0-9a-f]{32}~[0-9a-f]{32}~[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** `platform/purge.store.ts`. */
export function renderPurgeStore(jobs: OpsJobs): string {
  const mikro = jobs.persistence === "mikroorm";
  const type = (name: string): string => refType(tsNamed(NODE_MODULES.store, name));
  const sqlOf = ref(tsNamed(NODE_MODULES.store, "sqlOf"));
  const { tenant } = jobs;
  const run = mikro
    ? [
        `  const statement = parts.map((p) => (typeof p === "string" ? p : "?")).join("");`,
        `  const params = parts.flatMap((p) => (typeof p === "string" ? [] : [p.param]));`,
        `  return (await conn.getConnection().execute(statement, params, "all", conn.getTransactionContext())) as Row[];`,
      ]
    : [
        `  const chunks = parts.map((p) => (typeof p === "string" ? ${T.sql}.raw(p) : ${T.sql}.param(p.param)));`,
        `  return (await conn.execute(${T.sql}.join(chunks))).rows as unknown as Row[];`,
      ];
  return lines(
    `// What the operator jobs read and delete.  A purge is one statement: it deletes`,
    `// from every table or from none, and answers how many rows went from each.`,
    ``,
    `interface TableRows {`,
    `  table: string;`,
    `  rows: number;`,
    `}`,
    ``,
    ...(tenant
      ? [
          `/** Rows outside a tenant that keep rows of it: how many, through which key, and whose. */`,
          `export interface Blocker {`,
          `  key: string;`,
          `  /** Null for shared data. */`,
          `  tenant: string | null;`,
          `  rows: number;`,
          `}`,
          ``,
        ]
      : []),
    `/** A table and which of its rows a job is about. */`,
    `interface Rows {`,
    `  readonly table: string;`,
    `  readonly where: string;`,
    `}`,
    ``,
    `type Conn = ${mikro ? TT.EntityManager : TT.NodePgDatabase};`,
    ``,
    ...(tenant
      ? [
          ...perDatabase(
            jobs,
            "The rows of the tenant `{tenant}`, by database.",
            "TENANT_ROWS",
            "Rows",
            tenant.purged,
            (t) => tableEntry(t, tenantPredicate(t)),
          ),
          ...perDatabase(
            jobs,
            "Rows of others that go with a row of the tenant they name, by database.",
            "CASCADED",
            "Rows",
            ofReferences(tenant, true),
            (r) => tableEntry(r, referringRows(r)),
          ),
          ...perDatabase(
            jobs,
            "Rows of others that keep the row of the tenant they name, by database.",
            "BLOCKERS",
            "{ readonly table: string; readonly key: string; readonly tenant: string; readonly where: string }",
            ofReferences(tenant, false),
            (r) =>
              `{ table: ${templateText(tableSql(r))}, key: ${JSON.stringify(`${named(r)}.${r.column} -> ${named(r.target)}`)}, ` +
              `tenant: ${templateText(r.tenantColumn === undefined ? "NULL" : `${quoted(r.tenantColumn)}::text`)}, ` +
              `where: ${templateText(referringRows(r))} }`,
          ),
          ...perDatabase(
            jobs,
            "The tables the tenant purge deletes nothing from, by database.",
            "KEPT_TABLES",
            "string",
            tenant.kept,
            (t) => templateText(tableSql(t)),
          ),
          ...perDatabase(
            jobs,
            "Lineage of tenants' rows that names no tenant: written before it did, by database.",
            "UNATTRIBUTED",
            "Rows",
            tenant.unattributed,
            (t) =>
              tableEntry(
                t,
                `"tenant_id" IS NULL AND "target_type" IN (${t.types.map((n) => `'${n}'`).join(", ")})`,
              ),
          ),
        ]
      : []),
    ...(jobs.aged.length > 0
      ? perDatabase(
          jobs,
          "The audit entries and access records last written before `{cutoff}`, by database.",
          "AGED_ROWS",
          "Rows",
          jobs.aged,
          (t) =>
            tableEntry(t, t.at.map((c) => `${quoted(c)} < {cutoff}::timestamptz`).join(" AND ")),
        )
      : []),
    `/** Run \`text\` with every \`{name}\` of \`values\` bound as a parameter. */`,
    `async function query<Row>(conn: Conn, text: string, values: Readonly<Record<string, string>>): Promise<Row[]> {`,
    `  const parts = text.split(/(\\{[a-z]+\\})/).map((part) => {`,
    `    const value = values[part.slice(1, -1)];`,
    `    return part.startsWith("{") && value !== undefined ? { param: value } : part;`,
    `  });`,
    ...run,
    `}`,
    ``,
    `/** One count per table, without the empty ones: two lists can name one table. */`,
    `function nonZero(rows: TableRows[]): TableRows[] {`,
    `  const byTable = new ${jsGlobal("Map")}<string, number>();`,
    `  for (const r of rows) byTable.set(r.table, (byTable.get(r.table) ?? 0) + r.rows);`,
    `  return [...byTable].flatMap(([table, rows]) => (rows > 0 ? [{ table, rows }] : []));`,
    `}`,
    `const label = (table: string): string => \`'\${table.replaceAll('"', "").replaceAll("'", "''")}'\`;`,
    ``,
    `/** Delete \`rows\` in one statement. */`,
    `async function remove(conn: Conn, rows: readonly Rows[], values: Readonly<Record<string, string>>): Promise<TableRows[]> {`,
    `  if (rows.length === 0) return [];`,
    `  const deletes = rows.map((r, i) => \`d\${i} AS (DELETE FROM \${r.table} WHERE \${r.where} RETURNING 1)\`);`,
    `  const counts = rows.map((r, i) => \`SELECT \${label(r.table)} AS "table", (SELECT count(*)::int FROM d\${i}) AS "rows"\`);`,
    `  return nonZero(await query<TableRows>(conn, \`WITH \${deletes.join(",\\n")}\\n\${counts.join("\\nUNION ALL ")}\`, values));`,
    `}`,
    ``,
    ...(tenant
      ? [
          `/** How many of \`rows\` there are, by table. */`,
          `async function count(conn: Conn, rows: readonly Rows[], values: Readonly<Record<string, string>>): Promise<TableRows[]> {`,
          `  if (rows.length === 0) return [];`,
          `  const counts = rows.map((r) => \`SELECT \${label(r.table)} AS "table", count(*)::int AS "rows" FROM \${r.table} AS r WHERE \${r.where}\`);`,
          `  return nonZero(await query<TableRows>(conn, counts.join("\\nUNION ALL "), values));`,
          `}`,
          ``,
          `/** The rows the purge leaves, in every table of \`database\`. */`,
          `const keptRows = (database: string): Rows[] => [`,
          `  ...(KEPT_TABLES[database] ?? []).map((table) => ({ table, where: "true" })),`,
          `  ...(TENANT_ROWS[database] ?? []).map((r) => ({ table: r.table, where: \`(\${r.where}) IS NOT TRUE\` })),`,
          `];`,
          ``,
          ...(tenant.files
            ? [
                `/** The tables whose rows hold files. */`,
                `const FILE_HOLDERS: ReadonlySet<string> = new ${jsGlobal("Set")}([`,
                ...tenant.holders.map((t) => `  ${templateText(tableSql(t))},`),
                `]);`,
                `const FILE_KEY = "${FILE_KEY_SQL}";`,
                `const keysIn = (r: Rows): string =>`,
                `  \`SELECT m[1] AS key FROM \${r.table} AS r, regexp_matches(r::text, '(\${FILE_KEY})', 'g') AS m WHERE \${r.where}\`;`,
                ``,
                ...fileKeyDigest(ref(tsNamed("node:crypto", "createHash"))),
                ``,
                `/** The keys of the tenant's files that \`rows\` hold. */`,
                `async function filesIn(conn: Conn, rows: readonly Rows[], tenant: string): Promise<string[]> {`,
                `  if (rows.length === 0) return [];`,
                `  const found = await query<{ key: string }>(conn, rows.map(keysIn).join("\\nUNION "), { tenant });`,
                `  return [...new Set<string>(found.map((r) => r.key))].filter((key) => isKeyOf(tenant, key));`,
                `}`,
                ``,
                `/** Was \`key\` minted for \`tenant\`?  The id is tried as a token may spell it. */`,
                `function isKeyOf(tenant: string, key: string): boolean {`,
                `  const [owner, , uuid] = key.split("~");`,
                `  return [tenant, tenant.toLowerCase(), tenant.toUpperCase()].some((id) => owner === digest(uuid ?? "", id));`,
                `}`,
                ``,
              ]
            : []),
          `/** Everything \`database\` holds of one tenant; the registry row is not part of it. */`,
          `export function openTenantRows(db: ${type("Db")}, _within: ${type("SystemScope")}, database: string) {`,
          `  const conn = ${sqlOf}<Conn>(db);`,
          `  const own = TENANT_ROWS[database] ?? [];`,
          `  // Deleted by name as well as by their key, so that they are counted.`,
          `  const leaving = [...own, ...(CASCADED[database] ?? [])];`,
          `  return {`,
          `    /** How many rows the purge would delete, by table. */`,
          `    count: (tenant: string): Promise<TableRows[]> => count(conn, leaving, { tenant }),`,
          `    /** The rows of others that keep rows of the tenant: while there is one, no purge can run. */`,
          `    async blockers(tenant: string): Promise<Blocker[]> {`,
          `      const found = BLOCKERS[database] ?? [];`,
          `      if (found.length === 0) return [];`,
          `      const texts = found.map(`,
          `        (b) =>`,
          `          \`SELECT '\${b.key.replaceAll("'", "''")}' AS "key", \${b.tenant} AS "tenant", count(*)::int AS "rows" FROM \${b.table} WHERE \${b.where} GROUP BY 2\`,`,
          `      );`,
          `      return query<Blocker>(conn, texts.join("\\nUNION ALL "), { tenant });`,
          `    },`,
          `    /** How many rows the purge leaves that still name the tenant, by table. */`,
          `    kept: (tenant: string): Promise<TableRows[]> =>`,
          `      count(`,
          `        conn,`,
          `        keptRows(database).map((r) => ({ table: r.table, where: \`\${r.where} AND strpos(lower(r::text), lower({tenant}::text)) > 0\` })),`,
          `        { tenant },`,
          `      ),`,
          `    /** How many rows of any tenant's lineage name none, by table: whose they are`,
          `     *  cannot be told, so no purge deletes them. */`,
          `    unattributed: (): Promise<TableRows[]> => count(conn, UNATTRIBUTED[database] ?? [], {}),`,
          ...(tenant.files
            ? [
                `    /** The keys of the tenant's files that its rows hold. */`,
                `    files: (tenant: string): Promise<string[]> => filesIn(conn, own, tenant),`,
                `    /** Those of \`keys\` that a row the purge leaves holds too.  Only an aggregate's`,
                `     *  row holds a file; a delivery or audit row repeats its key. */`,
                `    async heldElsewhere(tenant: string, keys: readonly string[]): Promise<string[]> {`,
                `      const holders = keptRows(database).filter((r) => FILE_HOLDERS.has(r.table));`,
                `      if (keys.length === 0 || holders.length === 0) return [];`,
                `      const text = \`SELECT DISTINCT key FROM (\${holders.map(keysIn).join("\\nUNION ALL ")}) AS held WHERE key IN (SELECT jsonb_array_elements_text({keys}::jsonb))\`;`,
                `      return (await query<{ key: string }>(conn, text, { tenant, keys: JSON.stringify(keys) })).map((r) => r.key);`,
                `    },`,
              ]
            : []),
          `    /** Delete the tenant's rows${tenant.files ? ", then hand the files they held to \\`deleteFiles\\`" : ""}.  One`,
          ...(tenant.files
            ? [
                `     *  transaction over one snapshot: until it commits the rows still name every`,
                `     *  file, so a failure or a crash loses none and the purge can run again. */`,
              ]
            : [`     *  statement: all of them or none. */`]),
          ...(tenant.files
            ? [
                `    purge: (tenant: string, deleteFiles: (keys: string[]) => Promise<void>): Promise<TableRows[]> =>`,
                mikro
                  ? `      conn.fork().transactional(async (tx) => {`
                  : `      conn.transaction(async (tx) => {`,
                `        const files = await filesIn(${mikro ? "tx as Conn" : "tx as unknown as Conn"}, own, tenant);`,
                `        const rows = await remove(${mikro ? "tx as Conn" : "tx as unknown as Conn"}, leaving, { tenant });`,
                `        await deleteFiles(files);`,
                `        return rows;`,
                mikro
                  ? `      }, { isolationLevel: ${ref(tsNamed("@mikro-orm/postgresql", "IsolationLevel"))}.REPEATABLE_READ }),`
                  : `      }, { isolationLevel: "repeatable read" }),`,
              ]
            : [
                `    purge: (tenant: string): Promise<TableRows[]> => remove(conn, leaving, { tenant }),`,
              ]),
          `  };`,
          `}`,
          ``,
        ]
      : []),
    ...(jobs.aged.length > 0
      ? [
          `/** The audit entries and access records in \`database\`. */`,
          `export function openAuditEntries(db: ${type("Db")}, _within: ${type("SystemScope")}, database: string) {`,
          `  const conn = ${sqlOf}<Conn>(db);`,
          `  return {`,
          `    purgeBefore: (cutoff: Date): Promise<TableRows[]> =>`,
          `      remove(conn, AGED_ROWS[database] ?? [], { cutoff: ${tsInstantWire("cutoff")} }),`,
          `  };`,
          `}`,
          ``,
        ]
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
    : `{ ...${T.mikroConfig}, clientUrl: url }`;
  const open = mikro
    ? [
        `      const orm = await ${T.MikroORM}.init(${config});`,
        `      closers.push(() => orm.close());`,
        `      databases.set(name, orm.em);`,
      ]
    : [
        `      const pool = new ${T.pg}.Pool({ connectionString: url });`,
        `      closers.push(() => pool.end());`,
        `      databases.set(name, ${T.drizzle}(pool));`,
      ];
  return lines(
    `// The databases an operator job works on, each opened as the role that owns its`,
    `// tables: the runtime role may not delete from an append-only table.`,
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
    `      const url = process.env[migratorUrl] || process.env[runtimeUrl];`,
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

/** `host/purge-tenant.ts`. */
export function renderPurgeTenantJob(purge: NonNullable<OpsJobs["tenant"]>): string {
  const withDbs = ref(tsNamed(NODE_MODULES.jobDatabases, "withOwnerDatabases"));
  const scope = ref(tsNamed(NODE_MODULES.store, "systemScope"));
  const registry = ref(tsNamed(NODE_MODULES.orgStore, "openOrgs"));
  const rows = ref(tsNamed(NODE_MODULES.purgeStore, "openTenantRows"));
  const blocker = refType(tsNamed(NODE_MODULES.purgeStore, "Blocker"));
  const { files } = purge;
  const deleteFile = files
    ? ref(tsNamed(resourceModule(files.sourceType), `${files.resource}$delete`))
    : undefined;
  const log = (event: { event: string; level: string }, fields: string): string =>
    `${T.baseLogger}.${event.level}({ event: ${JSON.stringify(event.event)}, tenant_context: tenant, database, ${fields} });`;
  return lines(
    `// Operator job: delete every row and file of one CLOSED tenant.  It cannot be`,
    `// undone, so without --confirm it only says what it would delete.  After a crash,`,
    `// run it again.`,
    `//`,
    `//   node dist/purge-tenant.js <tenant id> [--confirm]`,
    `//`,
    `// The registry row stays: it is what says the tenant is closed.  \`kept\` counts the`,
    `// rows left that still name the tenant, \`unattributed\` lineage from before it named`,
    `// one, and \`not_covered\` names what no job reaches.`,
    ``,
    `const NOT_COVERED: readonly string[] = [`,
    ...purge.notCovered.map((n) => `  ${JSON.stringify(n)},`),
    `];`,
    ``,
    `/** The rows of others that keep rows of \`tenant\`, one line for each key and tenant. */`,
    `function refusal(tenant: string, blockers: readonly ${blocker}[]): Error {`,
    '  const lines = blockers.map((b) => `  ${b.key}: ${b.rows} row(s) of ${b.tenant === null ? "no tenant" : `tenant ${b.tenant}`}`);',
    '  return new Error(`tenant ${tenant} cannot be purged: rows outside it refer to its rows.  Nothing was deleted.\\n${lines.join("\\n")}`);',
    `}`,
    ``,
    `async function main(): Promise<void> {`,
    `  const args = process.argv.slice(2);`,
    `  const confirmed = args.includes("--confirm");`,
    `  const [tenant, ...rest] = args.filter((a) => a !== "--confirm");`,
    `  if (!tenant || tenant.startsWith("-") || rest.length > 0) throw new Error("usage: purge-tenant <tenant id> [--confirm]");`,
    `  await ${withDbs}(async (databases) => {`,
    `    const within = ${scope}("purge a closed tenant");`,
    `    const registry = databases.get(${JSON.stringify(purge.registryDatabase)})!;`,
    `    if ((await ${registry}(registry, within).stateOf(tenant)) !== "closed") {`,
    "      throw new Error(`tenant ${tenant} is not closed: only a closed tenant is purged.`);",
    `    }`,
    `    const stores = [...databases].map(([database, db]) => ({ database, rows: ${rows}(db, within, database) }));`,
    ...(files
      ? [
          `    // A file that a row outside the purge holds too stays, with that row.`,
          `    const split = async (held: readonly string[]) => {`,
          `      const kept = new Set<string>();`,
          `      for (const s of stores) for (const key of await s.rows.heldElsewhere(tenant, held)) kept.add(key);`,
          `      return { gone: held.filter((key) => !kept.has(key)), kept: [...kept] };`,
          `    };`,
        ]
      : []),
    `    // Every database is asked before one row goes from any.`,
    `    const blockers = async (): Promise<${blocker}[]> => (await Promise.all(stores.map((s) => s.rows.blockers(tenant)))).flat();`,
    `    const found = await blockers();`,
    `    // A row written since then fails the delete, and is named the same way.`,
    `    const late = async (err: unknown): Promise<never> => {`,
    `      const since = await blockers();`,
    `      throw since.length > 0 ? refusal(tenant, since) : err;`,
    `    };`,
    `    if (confirmed && found.length > 0) throw refusal(tenant, found);`,
    `    for (const { database, rows } of stores) {`,
    `      const kept = await rows.kept(tenant);`,
    `      const unattributed = await rows.unattributed();`,
    `      if (!confirmed) {`,
    ...(files ? [`        const files = await split(await rows.files(tenant));`] : []),
    `        ${log(LogEvents.tenantPurgePlanned, `rows: await rows.count(tenant), ${files ? "files: files.gone.length, files_kept: files.kept.length" : "files: 0, files_kept: 0"}, kept, unattributed, blocked_by: found, not_covered: NOT_COVERED`)}`,
    `        continue;`,
    `      }`,
    ...(files
      ? [
          `      let files = { gone: [] as string[], kept: [] as string[] };`,
          `      const purged = await rows.purge(tenant, async (held) => {`,
          `        files = await split(held);`,
          `        for (const key of files.gone) await ${deleteFile}(key);`,
          `      }).catch(late);`,
        ]
      : [`      const purged = await rows.purge(tenant).catch(late);`]),
    `      ${log(LogEvents.tenantPurged, `rows: purged, ${files ? "files: files.gone.length, files_kept: files.kept.length" : "files: 0, files_kept: 0"}, kept, unattributed, not_covered: NOT_COVERED`)}`,
    `    }`,
    `  });`,
    `  if (!confirmed) console.error("Nothing was deleted.  Run it again with --confirm to delete these rows for good.");`,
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
    `// Operator job: delete the audit entries and access records older than`,
    `// ${env} days.  It cannot be undone, so there is no default: without`,
    `// the variable it refuses.`,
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
    `      const rows = await ${entries}(db, within, database).purgeBefore(cutoff);`,
    `      ${T.baseLogger}.${LogEvents.auditPurged.level}({ event: ${JSON.stringify(LogEvents.auditPurged.event)}, cutoff, database, rows });`,
    `    }`,
    `  });`,
    `}`,
    ``,
    ...runJob,
  );
}

/** `platform/parked.store.ts`: the parked deliveries nobody sees in the app.
 *  Every statement narrows to them, so a tenant's own dead letters are never
 *  touched here. */
export function renderParkedStore(
  parked: ParkedForOperator,
  persistence: OpsJobs["persistence"],
): string {
  const { table: outbox, ambiguous } = parked;
  const several = ambiguous.length > 0;
  const db = refType(tsNamed(NODE_MODULES.store, "Db"));
  const sqlOf = ref(tsNamed(NODE_MODULES.store, "sqlOf"));
  const ROW =
    "id::text as id, type as event, destination as listener, attempts, occurred_at, last_error as reason";
  const FRESH = "dead_at = null, next_attempt_at = null, attempts = 0";
  /** The rows a statement answers.  `{outbox}` is the table, `{unowned}` the narrowing
   *  and `{= x}` the value of the expression `x`. */
  const rowsOf = (statement: string): string => {
    const text = statement.replace("{outbox}", () => outbox);
    if (persistence === "mikroorm") {
      const params = [...text.matchAll(/\{= ([^}]+)\}/g)].map((m) => m[1]);
      const [before, after] = text
        .replaceAll(/\{= [^}]+\}/g, "?")
        .split("{unowned}")
        .map((part) => JSON.stringify(part));
      return `(await ${sqlOf}<${TT.EntityManager}>(conn).execute(${before} + UNOWNED${after === '""' ? "" : ` + ${after}`}${params.length > 0 ? `, [${params.join(", ")}]` : ""})) as Parked[]`;
    }
    const sql = T.sql;
    const spelled = statement
      .replace("{outbox}", () => `\${${sql}.raw(${JSON.stringify(outbox)})}`)
      .replace("{unowned}", () => `\${${sql}.raw(UNOWNED)}`)
      .replaceAll(/\{= ([^}]+)\}/g, (_, x) => `\${${x}}`);
    return `(await ${sqlOf}<${TT.NodePgDatabase}>(conn).execute(${sql}\`${spelled}\`)).rows as unknown as Parked[]`;
  };
  const unowned = [
    ...(parked.untenanted ? [`${TENANT_COLUMN} IS NULL`] : []),
    ...ambiguous.map((r) => `(${storedNameSql(r)})`),
  ];
  const where = `${unowned.length > 1 ? `(${unowned.join(" OR ")})` : unowned[0]} AND dead_at IS NOT NULL`;
  return lines(
    several
      ? `// What the parked-delivery job reads and changes: the deliveries that no list of`
      : `// What the parked-delivery job reads and changes: the deliveries that have no`,
    several
      ? `// the app shows.  A payload is never read.`
      : `// tenant.  A payload is never read.`,
    ``,
    `export interface Parked {`,
    `  id: string;`,
    `  event: string;`,
    `  listener: string | null;`,
    `  attempts: number;`,
    `  occurred_at: string;`,
    `  reason: string | null;`,
    `}`,
    ``,
    `const UNOWNED = ${JSON.stringify(where)};`,
    ``,
    ...(several
      ? [
          `/** The events a row stored under the bare name may be, by that name and its`,
          ` *  listener. */`,
          `const NAMESAKES: Readonly<Record<string, readonly string[]>> = {`,
          ...ambiguous.map(
            (r) =>
              `  ${JSON.stringify(namesakeKey(r.event, r.destination))}: ${JSON.stringify(r.to)},`,
          ),
          `};`,
          ``,
          `/** The events a parked row may be, where its name says more than one. */`,
          `export function candidatesOf(row: Parked): readonly string[] {`,
          '  return NAMESAKES[`${row.event} ${row.listener ?? ""}`] ?? [];',
          `}`,
          ``,
        ]
      : []),
    `export async function listParked(conn: ${db}): Promise<Parked[]> {`,
    `  return ${rowsOf(`select ${ROW} from {outbox} where {unowned} order by occurred_at, id`)};`,
    `}`,
    ``,
    `/** Put one back for the relay; it answers the row, or nothing when there is none. */`,
    `export async function retryParked(conn: ${db}, id: string): Promise<Parked | undefined> {`,
    `  const changed = ${rowsOf(`update {outbox} set ${FRESH} where id::text = {= id} and {unowned} returning ${ROW}`)};`,
    `  return changed[0];`,
    `}`,
    ``,
    ...(several
      ? [
          `/** The same for a row that may be several events, as the one \`event\` names. */`,
          `export async function retryParkedAs(conn: ${db}, row: Parked, event: string): Promise<Parked | undefined> {`,
          `  if (!candidatesOf(row).includes(event)) return undefined;`,
          `  const changed = ${rowsOf(`update {outbox} set type = {= event}, payload = jsonb_set(payload, '{type}', to_jsonb({= event}::text)), ${FRESH} where id::text = {= row.id} and {unowned} returning ${ROW}`)};`,
          `  return changed[0];`,
          `}`,
          ``,
        ]
      : []),
    `export async function discardParked(conn: ${db}, id: string): Promise<Parked | undefined> {`,
    `  const gone = ${rowsOf(`delete from {outbox} where id::text = {= id} and {unowned} returning ${ROW}`)};`,
    `  return gone[0];`,
    `}`,
    ``,
  );
}

const namesakeKey = (event: string, listener = ""): string => `${event} ${listener}`;

/** `host/dead-letters.ts`. */
export function renderParkedJob(parked: ParkedForOperator): string {
  const store = (name: string) => ref(tsNamed(NODE_MODULES.parkedStore, name));
  const withDbs = ref(tsNamed(NODE_MODULES.jobDatabases, "withOwnerDatabases"));
  const several = parked.ambiguous.length > 0;
  const candidates = several ? store("candidatesOf") : "";
  const log = (event: { event: string; level: string }): string =>
    `${T.baseLogger}.${event.level}({ event: ${JSON.stringify(event.event)}, delivery_id: row.id, database, event_type: row.event, listener: row.listener });`;
  return lines(
    ...(several
      ? [
          `// Operator job: the parked deliveries that no dead-letter list of the app shows:`,
          `// ${parked.untenanted ? "those with no tenant, and " : ""}those stored under a name that two events have now.`,
          `// The list names the two, and carries no payload.  retry and discard take one id`,
          `// and --confirm; discard cannot be undone.`,
        ]
      : [
          `// Operator job: the parked deliveries that have no tenant, which no tenant's`,
          `// dead-letter list shows.  The list carries no payload.  retry and discard take`,
          `// one id and --confirm; discard cannot be undone.`,
        ]),
    `//`,
    `//   node dist/dead-letters.js list`,
    `//   node dist/dead-letters.js retry <id>${several ? " [--as=<Context>.<Event>]" : ""} --confirm`,
    `//   node dist/dead-letters.js discard <id> --confirm`,
    ``,
    `const USAGE = "usage: dead-letters list | retry <id>${several ? " [--as=<Context>.<Event>]" : ""} --confirm | discard <id> --confirm";`,
    ``,
    `async function main(): Promise<void> {`,
    `  const args = process.argv.slice(2);`,
    `  const confirmed = args.includes("--confirm");`,
    ...(several
      ? [
          `  const as = args.find((a) => a.startsWith("--as="))?.slice("--as=".length);`,
          `  const [verb, id, ...rest] = args.filter((a) => a !== "--confirm" && !a.startsWith("--as="));`,
          `  if (as !== undefined && verb !== "retry") throw new Error(USAGE);`,
        ]
      : [`  const [verb, id, ...rest] = args.filter((a) => a !== "--confirm");`]),
    `  if (rest.length > 0 || !(verb === "list" ? id === undefined : (verb === "retry" || verb === "discard") && id)) throw new Error(USAGE);`,
    `  if (verb !== "list" && !confirmed) throw new Error("Nothing was changed.  Run it again with --confirm.");`,
    `  await ${withDbs}(async (databases) => {`,
    `    let found = false;`,
    `    for (const [database, db] of databases) {`,
    `      if (verb === "list") {`,
    `        for (const row of await ${store("listParked")}(db)) {`,
    `          const age_seconds = Math.round((Date.now() - new Date(row.occurred_at).getTime()) / 1000);`,
    ...(several ? [`          const one_of = ${candidates}(row);`] : []),
    `          console.log(JSON.stringify({ id: row.id, database, ${parked.untenanted && !several ? "tenant: null, " : ""}event: row.event, ${several ? "...(one_of.length > 0 ? { one_of } : {}), " : ""}listener: row.listener, attempts: row.attempts, age_seconds, reason: row.reason }));`,
    `        }`,
    `        continue;`,
    `      }`,
    ...(several
      ? [
          `      const named = verb === "retry" ? (await ${store("listParked")}(db)).find((r) => r.id === id) : undefined;`,
          `      const one_of = named ? ${candidates}(named) : [];`,
          `      if (named && one_of.length > 0 && !one_of.includes(as ?? ""))`,
          "        throw new Error(`'${named.event}' is one of ${one_of.join(\", \")}: say which with --as=${one_of[0]}`);",
          `      if (named && one_of.length === 0 && as !== undefined)`,
          "        throw new Error(`'${named.event}' is one event: retry it without --as`);",
          `      const row = await (named && as !== undefined ? ${store("retryParkedAs")}(db, named, as) : (verb === "retry" ? ${store("retryParked")} : ${store("discardParked")})(db, id!));`,
        ]
      : [
          `      const row = await (verb === "retry" ? ${store("retryParked")} : ${store("discardParked")})(db, id!);`,
        ]),
    `      if (!row) continue;`,
    `      found = true;`,
    `      if (verb === "retry") ${log(LogEvents.parkedDeliveryRetried)}`,
    `      else ${log(LogEvents.parkedDeliveryDiscarded)}`,
    `    }`,
    several
      ? '    if (verb !== "list" && !found) throw new Error(`no parked delivery the app does not list has the id ${id}`);'
      : '    if (verb !== "list" && !found) throw new Error(`no parked delivery without a tenant has the id ${id}`);',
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
    ...(jobs?.tenant ? [{ script: "purge:tenant", file: NODE_FILES.purgeTenant }] : []),
    ...(jobs && jobs.aged.length > 0
      ? [{ script: "purge:audit", file: NODE_FILES.purgeAudit }]
      : []),
    ...(jobs?.parked ? [{ script: "dead-letters", file: NODE_FILES.deadLettersJob }] : []),
  ];
}
