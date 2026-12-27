// First-boot database seeding for the Hono backend (database-seeding.md).
// Emits `db/seed.ts` from the context's `SeedIR` list.
//
// Per D-SEED-PATH the default path is **through the domain `create`**: each
// row becomes `await <agg>Repo.insert(await new<Agg>(work, { … }))`, so the aggregate's
// constructor invariants run (a bad seed throws at boot rather than writing a
// corrupt row).  Field values are rendered by the shared `renderTsExpr`, so
// value objects (`Money { … }` → `new Money(…)`), enum refs (`OrderStatus.Draft`),
// `money("…")` (→ `new Decimal("…")`) and `now()` all render correctly.
//
// Per D-SEED-IDEMPOTENCY v1 is **ship-once per dataset**: a `_seed`
// marker table holds one row per applied dataset; `runSeeds` skips a dataset
// whose marker is present.  `default` always runs; other datasets run only
// when named in `SEED_DATA` (comma-separated).
//
// The `raw` table-insert path is wired too: `raw` rows bypass the domain
// `create` and emit a direct `db.execute(sql.raw(INSERT …))` via the shared
// `renderSeedRowInsert`.  Cross-row references use explicit ids per
// D-SEED-XREF (an `@handle` indirection was considered and not adopted).
// Not yet handled (later slices): create-shape validation.

import type { SystemTables } from "../../../ir/plan/system-tables.js";
import type {
  EnrichedBoundedContextIR,
  ExprIR,
  FieldIR,
  SeedRowIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { columnOf } from "../../../ir/util/column-name.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, upperFirst } from "../../../util/naming.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";
import { ref } from "../../_imports/symbol.js";
import { jsGlobal, refType, tsNamed } from "../../_imports/ts.js";
import {
  asMoneySeedLiteral,
  type Dataset,
  type Entry,
  groupByDataset,
  seederAggregates,
  usedAggregates,
} from "../../_persistence/seed-datasets.js";
import { renderSeedRowInsert } from "../../sql-pg.js";
import { gateNames } from "../gates-builder.js";
import {
  aggregateGatesModule,
  authModule,
  barrel,
  NODE_FILES,
  NODE_MODULES,
  repositoryModule,
} from "../layout.js";
import { openOnWork } from "../open-repository.js";
import { renderTsExpr } from "../render-expr.js";
import { DB, refsTsSymbol, TT } from "../ts-symbols.js";

export function emitTypescriptSeeds(
  ctx: EnrichedBoundedContextIR,
  out: Map<string, string>,
  tables: SystemTables,
  schemaFor: SchemaFor = () => undefined,
  /** The database a context keeps its state in, on a deployable with several:
   *  `runSeeds(db, database)` runs that database's datasets only. */
  databaseOf: (context: string) => string | undefined = () => undefined,
  order: DatasetOrder = declaredOrder,
): void {
  emitSeeds(
    ctx,
    out,
    {
      // drizzle: raw INSERTs go through the drizzle `sql.raw` execute.
      inTransaction: (dataset) => `await db.transaction(${dataset});`,
      rawInsert: (sql) => `  await db.execute(sql.raw(${JSON.stringify(sql)}));`,
      renderFile: renderSeedFile,
      renderCli: renderSeedCliFile,
    },
    schemaFor,
    tables,
    databaseOf,
    order,
  );
}

/** MikroORM variant (persistence: mikroorm) — same domain `create` path (the
 *  mikro `<Agg>Repository` takes the EntityManager), with raw INSERTs + the
 *  `_seed` marker going through `em.execute(...)` instead
 *  of drizzle's `sql.raw`.
 *
 *  The raw INSERTs name context tables UNQUALIFIED, like the `EntitySchema`s
 *  (`tableName: "<plural>"`, no `schema`): the connection's `search_path`
 *  (`mikro-orm.config.ts`) lists every schema the migration chain creates
 *  tables in, so an unqualified name resolves to the migrated table. */
export function emitMikroSeeds(
  ctx: EnrichedBoundedContextIR,
  out: Map<string, string>,
  tables: SystemTables,
  databaseOf: (context: string) => string | undefined = () => undefined,
  order: DatasetOrder = declaredOrder,
): void {
  emitSeeds(
    ctx,
    out,
    {
      inTransaction: (dataset) =>
        `await db.fork({ keepTransactionContext: true }).transactional(${dataset});`,
      // `em.execute`, not the connection's: it runs in the open transaction.
      rawInsert: (sql) => `  await db.execute(${JSON.stringify(sql)});`,
      renderFile: renderMikroSeedFile,
      renderCli: renderMikroSeedCliFile,
    },
    () => undefined,
    tables,
    databaseOf,
    order,
  );
}

/** Postgres schema an aggregate's table lives in (its dataSource's), or
 *  `undefined` for a system that routes everything through `public`.  The RAW
 *  seed path builds its INSERT as a string, so — unlike the domain path, which
 *  goes through the drizzle table object and is qualified by construction — it
 *  has to be told.  Without it the statement said `INSERT INTO "widgets"` for a
 *  table created as `"catalog"."widgets"`, i.e. every `seed raw` row failed at
 *  first boot with `relation "widgets" does not exist` (python/java qualified
 *  theirs from the start; this brought node and .NET into line). */
export type SchemaFor = (aggName: string) => string | undefined;

/** The order the datasets run in (`seedOrder`, `src/ir/plan/seed-order.ts`). */
export type DatasetOrder = (datasets: readonly Dataset[]) => Dataset[];
const declaredOrder: DatasetOrder = (datasets) => [...datasets];

interface SeedBackend {
  /** Run a dataset, a function of the handle, in one transaction: its rows and its
   *  marker are there together or not at all, so a start that failed part-way adds
   *  nothing twice when it is tried again. */
  inTransaction: (dataset: string) => string;
  /** Emit the raw-INSERT statement for a `raw` seed row (already SQL). */
  rawInsert: (sql: string) => string;
  renderFile: (
    body: string,
    callLines: string[],
    aggs: string[],
    voEnumNames: string[],
    tables: SystemTables,
    /** A dataset creates through the domain. */
    creates: boolean,
  ) => string;
  /** `severalDatabases`: the deployable keeps state in several databases, and
   *  the CLI seeds each one over its own connection. */
  renderCli: (severalDatabases: boolean) => string;
}

function emitSeeds(
  ctx: EnrichedBoundedContextIR,
  out: Map<string, string>,
  backend: SeedBackend,
  schemaFor: SchemaFor,
  tables: SystemTables,
  databaseOf: (context: string) => string | undefined,
  order: DatasetOrder,
): void {
  const datasets = order(groupByDataset(ctx));
  if (datasets.length === 0) return;

  // The shared seeder model (M-T6.52) — which aggregates are seedable, and
  // each one's ordered create-call parameter TYPES.  For an event-sourced
  // aggregate these are the `create` action's own params, not the field
  // set — the `Agg.create({ … })` object-literal call below is already
  // shaped correctly either way (see `aggregate.ts`'s event-sourced create
  // factory, `input: { <esCreate.params> }`); this only has to get the
  // TYPE right for the datetime-coercion check in `renderField`.
  const seederAggs = seederAggregates(ctx);
  const seedable = new Set(seederAggs.keys());
  const typesByAgg = new Map<string, Map<string, TypeIR>>(
    [...seederAggs.values()].map((s) => [
      s.name,
      new Map(s.createParams.map((p) => [p.name, p.type] as const)),
    ]),
  );

  // The gated create of each.  It judges the system principal with no origin (no claims,
  // no tenant), which is also the `currentUser` a create body reads.
  const createFn = new Map(
    ctx.aggregates.map((a) => [
      a.name,
      ref(tsNamed(aggregateGatesModule(a.name), gateNames(a, ctx).create)),
    ]),
  );

  const fnBlocks: string[] = [];
  const callLines: string[] = [];
  for (const ds of datasets) {
    const entries = ds.entries.filter((e) => seedable.has(e.row.aggregate));
    if (entries.length === 0) continue;
    fnBlocks.push(
      renderDatasetFn(
        ds.name,
        ds.marker,
        ds.ident,
        entries,
        typesByAgg,
        new Map(ctx.aggregates.map((a) => [a.name, a.fields])),
        backend.rawInsert,
        schemaFor,
        createFn,
        databaseOf(ds.context),
      ),
    );
    // On a deployable with several databases each dataset runs in its
    // context's database, with that database's marker.
    const database = databaseOf(ds.context);
    const call = backend.inTransaction(`(tx) => seed${upperFirst(ds.ident)}(tx, requested)`);
    callLines.push(
      database === undefined
        ? `  ${call}`
        : `  if (database === ${JSON.stringify(database)}) ${call}`,
    );
  }
  if (callLines.length === 0) return;

  const body = lines(...fnBlocks);
  const voEnumNames = [
    ...valueObjectPool(ctx).map((v) => v.name),
    ...enumPool(ctx).map((e) => e.name),
  ];
  const aggs = usedAggregates(datasets, seedable);
  out.set(
    NODE_FILES.seed,
    backend.renderFile(body, callLines, aggs, voEnumNames, tables, aggs.length > 0),
  );
  out.set(
    NODE_FILES.seedCli,
    backend.renderCli(datasets.some((ds) => databaseOf(ds.context) !== undefined)),
  );
}

const WITH_WORK = ref(tsNamed(NODE_MODULES.work, "withWork"));
const REACTION_TO = ref(tsNamed(authModule("callers"), "reactionTo"));

/** What the datasets that create through the domain share. */
const CREATING = [
  "/** What a seed raises goes nowhere: first-boot rows are not news. */",
  `const unheard: ${refType(tsNamed(NODE_MODULES.work, "Delivery"))} = {`,
  "  record: async () => [],",
  "  deliver: async () => {},",
  "  failed(_raised, error) {",
  "    throw error;",
  "  },",
  "  unwritten(_caller, error) {",
  "    throw error;",
  "  },",
  "};",
  "",
  "/** Create row `nth` of `dataset`.  One that is refused stops the start, and says which. */",
  "async function atRow(dataset: string, nth: number, aggregate: string, create: () => Promise<unknown>): Promise<void> {",
  "  try {",
  "    await create();",
  "  } catch (cause) {",
  "    const why = cause instanceof Error ? cause.message : String(cause);",
  "    throw new Error(`seed ${dataset}, row ${nth} (${aggregate}): ${why}`, { cause });",
  "  }",
  "}",
  "",
];

/** The column of each name a raw row gives a value to: a field's, or one of the
 *  table's own (`id`, the `kind` of a shared table). */
const columnIn =
  (fields: readonly FieldIR[]) =>
  (name: string): string => {
    const field = fields.find((f) => f.name === name);
    return field ? columnOf(field) : name;
  };

/** Render one `async function seed<Dataset>(db, requested)`. */
function renderDatasetFn(
  dataset: string,
  marker: string,
  ident: string,
  entries: Entry[],
  typesByAgg: Map<string, Map<string, TypeIR>>,
  /** The stored fields of each aggregate a row names. */
  fieldsOf: ReadonlyMap<string, readonly FieldIR[]>,
  rawInsert: (sql: string) => string,
  schemaFor: SchemaFor,
  createFn: ReadonlyMap<string, string>,
  /** The name of the context's database, on a deployable with several. */
  database: string | undefined,
): string {
  // One repository instance per distinct aggregate used on the domain path.
  const domainAggs = [...new Set(entries.filter((e) => !e.raw).map((e) => e.row.aggregate))];
  const repoDecls = domainAggs.map(
    (a) => `  const ${repoVar(a)} = ${openOnWork(`${a}Repository`)};`,
  );
  const saveLines = entries.map((e, i) =>
    e.raw
      ? // raw path (D-SEED-XREF): direct INSERT with explicit id + FK columns,
        // qualified with the aggregate's dataSource schema (see `SchemaFor`).
        rawInsert(
          renderSeedRowInsert(
            e.table,
            e.row.fields,
            schemaFor(e.row.aggregate),
            columnIn(fieldsOf.get(e.row.aggregate) ?? []),
          ),
        )
      : `  await atRow(${JSON.stringify(marker)}, ${i + 1}, ${JSON.stringify(e.row.aggregate)}, async () => ${repoVar(e.row.aggregate)}.insert(await ${createFn.get(e.row.aggregate)}(work, ${renderInput(e.row, typesByAgg.get(e.row.aggregate))})));`,
  );
  const rows = [...repoDecls, ...saveLines];
  const connection =
    database === undefined
      ? "db"
      : `(name) => (name === ${JSON.stringify(database)} ? db : undefined)`;
  return lines(
    `async function seed${upperFirst(ident)}(db: ${DB}, requested: Set<string>): Promise<void> {`,
    `  if (!datasetEnabled(${JSON.stringify(dataset)}, requested)) return;`,
    `  if (await alreadySeeded(db, ${JSON.stringify(marker)})) return;`,
    // The app writes its own first rows: nobody asks, as for a timer's tick.
    ...(domainAggs.length > 0
      ? [
          `  await ${WITH_WORK}(${connection}, ${REACTION_TO}(null, ${JSON.stringify(`seed ${marker}`)}), unheard, async (work) => {`,
          ...rows.map((l) => `  ${l}`),
          "  });",
        ]
      : rows),
    `  await markSeeded(db, ${JSON.stringify(marker)});`,
    `}`,
    "",
  );
}

/** `{ field: <expr>, … }` create-input literal from a seed row. */
function renderInput(row: SeedRowIR, types: Map<string, TypeIR> | undefined): string {
  if (row.fields.length === 0) return "{}";
  const entries = row.fields.map((f) => `${f.name}: ${renderField(f.value, types?.get(f.name))}`);
  return `{ ${entries.join(", ")} }`;
}

function renderField(value: ExprIR, type: TypeIR | undefined): string {
  // Seed expressions never reference `this` — the default render context
  // (literals / enum-value / value-object-ctor / money / now()) suffices.
  // A datetime-typed string literal coerces through the Date ctor: the domain
  // `create` takes `createdAt: Date`, not the ISO string.
  const inner = type?.kind === "optional" ? type.inner : type;
  if (
    inner?.kind === "primitive" &&
    inner.name === "datetime" &&
    value.kind === "literal" &&
    value.lit === "string"
  ) {
    return `new Date(${renderTsExpr(value)})`;
  }
  return renderTsExpr(asMoneySeedLiteral(value, type));
}

function repoVar(agg: string): string {
  return `${lowerFirst(agg)}Repo`;
}

/** Assemble the full `db/seed.ts`, narrowing imports to what the body uses. */
function renderSeedFile(
  body: string,
  callLines: string[],
  aggs: string[],
  voEnumNames: string[],
  tables: SystemTables,
  creates: boolean,
): string {
  // Strip string/template contents so symbols mentioned only in SQL literals
  // (e.g. the dataset names) don't count as references for import narrowing.
  const scan = body.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/`(?:\\.|[^`\\])*`/g, "``");
  const usesDecimal = refsTsSymbol(scan, "Decimal");
  // Value objects + enums live in domain/value-objects.  Intersect the
  // context's declared names against the rendered body so the import is
  // exactly what's used (and never an aggregate/repository class).
  const voEnum = [...new Set(voEnumNames)]
    .filter((n) => new RegExp(`\\b${n}\\b`).test(scan))
    .sort();

  const header = lines(
    "// Auto-generated.  Do not edit by hand.",
    usesDecimal && `import Decimal from "decimal.js";`,
    `import { sql } from "drizzle-orm";`,
    `import type { NodePgDatabase } from "drizzle-orm/node-postgres";`,
    `import * as schema from "${barrel("schema")}";`,
    ...aggs.map((a) => `import { ${a}Repository } from "${repositoryModule(a)}";`),
    voEnum.length > 0 && `import { ${voEnum.join(", ")} } from "${barrel("value-objects")}";`,
  );

  const createSchema = tables.schemaRef();
  return (
    lines(
      header,
      "",
      `type ${DB} = ${TT.NodePgDatabase}<typeof schema>;`,
      "",
      ...(creates ? CREATING : []),
      `// \`default\` always runs; other datasets opt in via ${RUNTIME_ENV.seed} (comma-separated).`,
      "function datasetEnabled(dataset: string, requested: Set<string>): boolean {",
      `  return dataset === "default" || requested.has(dataset);`,
      "}",
      "",
      `async function alreadySeeded(db: ${DB}, dataset: string): Promise<boolean> {`,
      "  const r = await db.execute(",
      `    sql\`SELECT 1 FROM ${tables.ref("seed")} WHERE "dataset" = \${dataset} OR "dataset" = split_part(\${dataset}, '/', 2)\`,`,
      "  );",
      "  return r.rows.length > 0;",
      "}",
      "",
      `async function markSeeded(db: ${DB}, dataset: string): Promise<void> {`,
      `  await db.execute(sql\`INSERT INTO ${tables.ref("seed")} ("dataset") VALUES (\${dataset})\`);`,
      "}",
      "",
      "/** First-boot seed data.  Ship-once per dataset via",
      ` *  the ${tables.ref("seed")} marker; re-runs are no-ops. */`,
      callLines.some((l) => l.includes("database ==="))
        ? `export async function runSeeds(db: ${DB}, database: string): Promise<void> {`
        : `export async function runSeeds(db: ${DB}): Promise<void> {`,
      "  await db.execute(",
      ...(createSchema === undefined
        ? []
        : [
            `    sql\`CREATE SCHEMA IF NOT EXISTS ${createSchema}\`,`,
            "  );",
            "  await db.execute(",
          ]),
      `    sql\`CREATE TABLE IF NOT EXISTS ${tables.ref("seed")} ("dataset" text PRIMARY KEY, "applied_at" timestamptz NOT NULL DEFAULT now())\`,`,
      "  );",
      `  const requested = new ${jsGlobal("Set")}(`,
      `    (process.env.${RUNTIME_ENV.seed} ?? "")`,
      '      .split(",")',
      "      .map((s) => s.trim())",
      "      .filter(Boolean),",
      "  );",
      ...callLines,
      "}",
      "",
      body,
    ) + "\n"
  );
}

/** The standalone `npm run db:seed` entry, emitted as its OWN file so the
 *  importable `db/seed.ts` module carries no self-executing code.  The
 *  previous in-module `import.meta.url === pathToFileURL(process.argv[1])`
 *  guard misfired once tsup bundled seed.ts into dist/index.js — there the
 *  module's `import.meta.url` IS the entrypoint, so seeds ran at module
 *  load, BEFORE the top-level migrate, and first boot died on
 *  `relation ... does not exist` (caught live by conformance-parity). */
function renderSeedCliFile(severalDatabases: boolean): string {
  if (severalDatabases)
    return (
      lines(
        "// Auto-generated.  Do not edit by hand.",
        `import { drizzle } from "drizzle-orm/node-postgres";`,
        `import pg from "pg";`,
        `import * as schema from "${barrel("schema")}";`,
        `import { runSeeds } from "${NODE_MODULES.seed}";`,
        `import { DATABASES } from "${NODE_MODULES.databases}";`,
        "",
        "// Standalone seeding (`npm run db:seed`), each database over its own",
        "// connection — the server boot path calls the exported `runSeeds(db, name)`",
        "// from boot.ts instead, after migrations.",
        "async function main(): Promise<void> {",
        "  for (const { name, url } of DATABASES) {",
        "    const connectionString = process.env[url];",
        "    if (!connectionString) throw new Error(`${url} is required to run seeds.`);",
        "    const pool = new pg.Pool({ connectionString });",
        "    try {",
        "      await runSeeds(drizzle(pool, { schema }), name);",
        "    } finally {",
        "      await pool.end();",
        "    }",
        "  }",
        "}",
        "",
        "void main();",
      ) + "\n"
    );
  return (
    lines(
      "// Auto-generated.  Do not edit by hand.",
      `import { drizzle } from "drizzle-orm/node-postgres";`,
      `import pg from "pg";`,
      `import * as schema from "${barrel("schema")}";`,
      `import { runSeeds } from "${NODE_MODULES.seed}";`,
      "",
      "// Standalone seeding (`npm run db:seed`) — the server boot path calls",
      "// the exported `runSeeds(db)` from boot.ts instead, after migrations.",
      "async function main(): Promise<void> {",
      "  if (!process.env.DATABASE_URL) {",
      '    throw new Error("DATABASE_URL is required to run seeds.");',
      "  }",
      "  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });",
      "  const db = drizzle(pool, { schema });",
      "  try {",
      "    await runSeeds(db);",
      "  } finally {",
      "    await pool.end();",
      "  }",
      "}",
      "",
      "void main();",
    ) + "\n"
  );
}

// ---------------------------------------------------------------------------
// MikroORM seed file + CLI (persistence: mikroorm).  Same dataset functions
// (the gated create → `<Agg>Repository.insert`, on a `work` over the
// EntityManager), but the `_seed` marker + raw INSERTs go through
// `em.execute(...)` rather than drizzle's `sql.raw`.
// ---------------------------------------------------------------------------

/** Assemble the MikroORM `db/seed.ts`, narrowing imports to what the body uses. */
function renderMikroSeedFile(
  body: string,
  callLines: string[],
  aggs: string[],
  voEnumNames: string[],
  tables: SystemTables,
  creates: boolean,
): string {
  const scan = body.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/`(?:\\.|[^`\\])*`/g, "``");
  const usesDecimal = refsTsSymbol(scan, "Decimal");
  const voEnum = [...new Set(voEnumNames)]
    .filter((n) => new RegExp(`\\b${n}\\b`).test(scan))
    .sort();

  const header = lines(
    "// Auto-generated.  Do not edit by hand.",
    usesDecimal && `import Decimal from "decimal.js";`,
    ...aggs.map((a) => `import { ${a}Repository } from "${repositoryModule(a)}";`),
    voEnum.length > 0 && `import { ${voEnum.join(", ")} } from "${barrel("value-objects")}";`,
  );

  const createSchema = tables.schemaRef();
  return (
    lines(
      header,
      "",
      `type ${DB} = ${TT.EntityManager};`,
      "",
      ...(creates ? CREATING : []),
      `// \`default\` always runs; other datasets opt in via ${RUNTIME_ENV.seed} (comma-separated).`,
      "function datasetEnabled(dataset: string, requested: Set<string>): boolean {",
      `  return dataset === "default" || requested.has(dataset);`,
      "}",
      "",
      `async function alreadySeeded(db: ${DB}, dataset: string): Promise<boolean> {`,
      `  const r = (await db.execute('SELECT 1 FROM ${tables.ref("seed")} WHERE "dataset" = ? OR "dataset" = split_part(?, \\'/\\', 2)', [dataset, dataset])) as unknown[];`,
      "  return r.length > 0;",
      "}",
      "",
      `async function markSeeded(db: ${DB}, dataset: string): Promise<void> {`,
      `  await db.execute('INSERT INTO ${tables.ref("seed")} ("dataset") VALUES (?)', [dataset]);`,
      "}",
      "",
      "/** First-boot seed data.  Ship-once per dataset via",
      ` *  the ${tables.ref("seed")} marker; re-runs are no-ops. */`,
      callLines.some((l) => l.includes("database ==="))
        ? `export async function runSeeds(db: ${DB}, database: string): Promise<void> {`
        : `export async function runSeeds(db: ${DB}): Promise<void> {`,
      "  await db.execute(",
      ...(createSchema === undefined
        ? []
        : [`    'CREATE SCHEMA IF NOT EXISTS ${createSchema}',`, "  );", "  await db.execute("]),
      `    'CREATE TABLE IF NOT EXISTS ${tables.ref("seed")} ("dataset" text PRIMARY KEY, "applied_at" timestamptz NOT NULL DEFAULT now())',`,
      "  );",
      `  const requested = new ${jsGlobal("Set")}(`,
      `    (process.env.${RUNTIME_ENV.seed} ?? "")`,
      '      .split(",")',
      "      .map((s) => s.trim())",
      "      .filter(Boolean),",
      "  );",
      ...callLines,
      "}",
      "",
      body,
    ) + "\n"
  );
}

/** The standalone `npm run db:seed` entry for MikroORM — inits the ORM and
 *  runs the exported `runSeeds(em)` against the migrated schema. */
function renderMikroSeedCliFile(severalDatabases: boolean): string {
  if (severalDatabases)
    return (
      lines(
        "// Auto-generated.  Do not edit by hand.",
        `import { MikroORM } from "@mikro-orm/postgresql";`,
        `import { mikroConfigFor } from "${NODE_MODULES.mikroConfig}";`,
        `import { runSeeds } from "${NODE_MODULES.seed}";`,
        `import { DATABASES } from "${NODE_MODULES.databases}";`,
        "",
        "// Standalone seeding (`npm run db:seed`), each database over its own",
        "// connection — the server boot path calls the exported `runSeeds(db, name)`",
        "// from boot.ts instead, after migrations.",
        "async function main(): Promise<void> {",
        "  for (const { name, url } of DATABASES) {",
        "    const connectionString = process.env[url];",
        "    if (!connectionString) throw new Error(`${url} is required to run seeds.`);",
        "    const orm = await MikroORM.init(mikroConfigFor(connectionString, name));",
        "    try {",
        "      await runSeeds(orm.em, name);",
        "    } finally {",
        "      await orm.close();",
        "    }",
        "  }",
        "}",
        "",
        "void main();",
      ) + "\n"
    );
  return (
    lines(
      "// Auto-generated.  Do not edit by hand.",
      `import { MikroORM } from "@mikro-orm/postgresql";`,
      `import mikroConfig from "${NODE_MODULES.mikroConfig}";`,
      `import { runSeeds } from "${NODE_MODULES.seed}";`,
      "",
      "// Standalone seeding (`npm run db:seed`) — the server boot path calls",
      "// the exported `runSeeds(db)` from boot.ts instead, after migrations.",
      "async function main(): Promise<void> {",
      "  const orm = await MikroORM.init(mikroConfig);",
      "  try {",
      "    await runSeeds(orm.em);",
      "  } finally {",
      "    await orm.close();",
      "  }",
      "}",
      "",
      "void main();",
    ) + "\n"
  );
}
