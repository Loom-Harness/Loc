// Shared harness for the migration-EVOLUTION gate (M-T2.13) across the five SQL
// backends.
//
// The per-PR compile/first-boot tiers prove a migration EMITS and APPLIES to a
// fresh database.  Nothing proved a migration *evolves* correctly on data that
// already exists — the silent-data-loss class.  This harness runs the two
// runtime checks the mission asks for, per backend, against a real Postgres:
//
//   CHECK 1 — migrate-vs-create equivalence.  The schema after applying the
//     FULL migration chain (Initial v1 → delta v2) must be byte-for-byte
//     equivalent to the schema of a FRESH create of the head (v2) model.  A
//     drift means an `ALTER` diverged from what a `CREATE` of the same shape
//     produces.
//
//   CHECK 2 — populated forward-migrate.  Seed a v1 row through the REST
//     surface, evolve the `.ddd` to v2, apply the derived forward migration,
//     and assert the row SURVIVES with correct values (renamed column keeps its
//     value, back-filled NOT-NULL column is populated, nullable add is NULL).
//     A destructive/lossy column change the derive should have gated shows up
//     here as a lost or wrong row.
//
// The two `.ddd` versions live in test/e2e/fixtures/migration-evolution/{base,
// evolved}.ddd; the v1→v2 delta is a value-preserving rename + a back-filled
// NOT-NULL add + a nullable add (see evolved.ddd).  Only the boot mechanics
// differ per backend, so those stay in a per-backend `BackendDriver`; the
// Postgres lifecycle, the schema fingerprint, and both assertion sequences live
// here and are backend-agnostic.

import { type ChildProcess, execFileSync, execSync } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "..", "..", "..");
export const cli = path.join(repoRoot, "bin", "cli.js");
const fixtureDir = path.join(repoRoot, "test", "e2e", "fixtures", "migration-evolution");

/** A non-`.ddd` fixture file, verbatim. */
export function readFixtureFile(name: string): string {
  return fs.readFileSync(path.join(fixtureDir, name), "utf8");
}

export function readFixture(
  name:
    | "base"
    | "evolved"
    | "vo-collection-base"
    | "vo-collection-evolved"
    | "child-tenant-base"
    | "child-tenant-owned"
    | "childless-tph-base"
    | "instance-tenant-base"
    | "instance-tenant-owned"
    | "childless-tph-evolved"
    | "field-default-base"
    | "field-default-evolved"
    | "guid-backfill-evolved"
    | "single-child-base"
    | "single-child-evolved"
    | "reshape-fk-base"
    | "reshape-fk-evolved"
    | "fk-toggle-checked"
    | "fk-toggle-unchecked"
    | "journal-order-base"
    | "journal-order-evolved"
    | "unique-evo-base"
    | "move-base"
    | "move-evolved"
    | "move-evolved-target-first"
    | "shared-db"
    | "stored-event-base"
    | "stored-event-evolved"
    | "projection-fill-base"
    | "projection-fill-evolved",
): string {
  return fs.readFileSync(path.join(fixtureDir, `${name}.ddd`), "utf8");
}

import { asRoot } from "../../_helpers/versioned.js";
import { platformSource } from "../../fixtures/corpus/backends.js";
// Re-exported so the sibling suites importing it from this harness keep working.
// See `docker-probe.ts` for why the old inline `docker info` probe reported a
// busy daemon as a missing one.
// Imported as well as re-exported: a bare `export … from` does NOT bind the
// names locally, so the `hasDocker()` call below was an unresolved identifier
// (TS2304, and a ReferenceError on the docker-absent path).
import { hasDocker, requireDocker } from "./docker-probe.js";
import { listedRows } from "./listed-rows.js";

export { hasDocker, requireDocker };

export async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, () => {
      const addr = srv.address();
      if (typeof addr === "object" && addr) {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close();
        reject(new Error("could not pick a free port"));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Postgres — ONE server, TWO databases.  CHECK 1 needs the chain schema and the
// fresh-create schema side by side, so the harness stands up a single server
// and creates two databases in it (`chain`, `fresh`).  Honours
// `LOOM_MIGRATION_PG_URL` (the CI `services:` container) and otherwise spins a
// docker sidecar — same convention as the tenancy harness.
// ---------------------------------------------------------------------------

export interface PgServer {
  host: string;
  port: number;
  user: string;
  password: string;
  stop: () => void;
}

/** One database on the server — what a backend boot connects to. */
export interface PgConn {
  host: string;
  port: number;
  user: string;
  password: string;
  db: string;
}

export async function startPgServer(): Promise<PgServer> {
  const override = process.env.LOOM_MIGRATION_PG_URL;
  if (override) {
    const u = new URL(override);
    return {
      host: u.hostname,
      port: Number(u.port || "5432"),
      user: decodeURIComponent(u.username || "postgres"),
      password: decodeURIComponent(u.password || "postgres"),
      stop: () => {},
    };
  }
  if (!hasDocker()) {
    throw new Error(
      "migration-evolution e2e: docker unreachable and no LOOM_MIGRATION_PG_URL override given.",
    );
  }
  const name = `loom-migration-pg-${process.pid}`;
  const port = await freePort();
  execSync(
    `docker run -d --rm --name ${name} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=app ` +
      `-p ${port}:5432 postgres:18-alpine`,
    { stdio: "pipe", timeout: 60_000 },
  );
  const server: PgServer = {
    host: "127.0.0.1",
    port,
    user: "postgres",
    password: "postgres",
    stop: () => {
      try {
        execSync(`docker rm -f ${name}`, { stdio: "pipe", timeout: 15_000 });
      } catch {
        /* best-effort */
      }
    },
  };
  // Ready means a query answers over TCP from the host — the path every query
  // takes.  `pg_isready` inside the container answers the entrypoint's
  // TEMPORARY init server (unix socket only), which then shuts down and
  // restarts, so the first TCP query after it raced the restart.  The init
  // server listens on no TCP port, so a TCP answer can only come from the
  // real one.
  const deadline = Date.now() + 90_000;
  let last = "";
  for (;;) {
    try {
      psql(server, "postgres", "SELECT 1");
      return server;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
      if (Date.now() > deadline) {
        server.stop();
        throw new Error(`migration-evolution e2e: postgres never answered over TCP: ${last}`);
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

function serverUrl(s: PgServer, db: string): string {
  return `postgres://${encodeURIComponent(s.user)}:${encodeURIComponent(s.password)}@${s.host}:${s.port}/${db}`;
}

/** Run one SQL statement via host `psql` (preinstalled on GitHub runners; the
 *  tenancy-hierarchy gate relies on the same).  Returns trimmed stdout. */
export function psql(s: PgServer, db: string, sql: string): string {
  try {
    return execFileSync("psql", [serverUrl(s, db), "-tAqc", sql], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
    })
      .toString()
      .trim();
  } catch (e) {
    const err = e as { code?: string; stderr?: Buffer; message?: string };
    const hint = err.code === "ENOENT" ? " (postgresql-client is not on PATH)" : "";
    throw new Error(`psql failed${hint}: ${err.stderr?.toString() ?? err.message ?? e}`);
  }
}

/** Drop-and-recreate a database for a clean slate. */
export function resetDatabase(s: PgServer, db: string): void {
  psql(s, "postgres", `DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
  psql(s, "postgres", `CREATE DATABASE "${db}"`);
}

export function connFor(s: PgServer, db: string): PgConn {
  return { host: s.host, port: s.port, user: s.user, password: s.password, db };
}

// Migration-runner bookkeeping tables each backend maintains, one per chain in
// the chain's schema — excluded from the fingerprint so CHECK 1 compares only
// the DOMAIN schema.  node: `__migrations`; python and .NET Dapper:
// `_migrations`; .NET EF: `__EFMigrationsHistory`; java:
// `flyway_schema_history`; elixir/Ecto: `schema_migrations`.
const TRACKING_SCHEMAS = ["pg_catalog", "information_schema"];
const TRACKING_TABLES = [
  "__migrations",
  "_migrations",
  "__efmigrationshistory",
  "flyway_schema_history",
  "schema_migrations",
];

/** The schemas that hold a migration-runner history table, sorted. */
export function historySchemas(s: PgServer, db: string): string[] {
  const names = TRACKING_TABLES.map((t) => `'${t}'`).join(", ");
  const out = psql(
    s,
    db,
    `SELECT string_agg(DISTINCT table_schema, ',' ORDER BY table_schema) FROM information_schema.tables WHERE lower(table_name) IN (${names})`,
  );
  return out === "" ? [] : out.split(",");
}

/**
 * A normalized, ORDER-INDEPENDENT fingerprint of a database's domain schema:
 * one sorted line per column (`schema.table | column | type | nullable |
 * default`), one per primary key, and one per CHECK constraint.  Columns are
 * sorted by NAME, not physical ordinal — a rename leaves a column in place
 * while an add appends, so the physical order legitimately differs between the
 * chain and a fresh create; the SET of columns and their types/nullability/PKs
 * must not.
 *
 * CHECK constraints joined the fingerprint with the `enumValues` constraint
 * (see `CheckKind`), and they are the half most likely to diverge: a fresh
 * create inlines them in the CREATE TABLE while the chain adds them as an
 * ALTER, and on Phoenix those are two different renderers — exactly the
 * fresh-vs-chain split that once lost this fixture's INDEXES.  `NOT VALID` is
 * deliberately NOT part of the line: an inlined constraint is validated and an
 * ALTER-added one is not, which is a correct difference (there is nothing to
 * validate on an empty table), not a schema divergence.  Postgres's own
 * generated NOT NULL checks are excluded — `is_nullable` already carries that.
 */
export function fingerprintSchema(s: PgServer, db: string): string {
  const notSchemas = TRACKING_SCHEMAS.map((x) => `'${x}'`).join(",");
  const notTables = TRACKING_TABLES.map((x) => `'${x}'`).join(",");
  const q = `
SELECT string_agg(line, E'\\n' ORDER BY line) FROM (
  SELECT format('COL %s.%s | %s | %s(%s,%s) | nullable=%s | default=%s',
                c.table_schema, c.table_name, c.column_name, c.data_type,
                -- M-T2.14: bounds are part of a numeric column's identity —
                -- 'numeric' alone made CHECK 1 structurally blind to a
                -- DECIMAL vs NUMERIC(19,4) disagreement between the migrated
                -- chain and a fresh create (audit F15's gate half).
                coalesce(c.numeric_precision::text,'-'), coalesce(c.numeric_scale::text,'-'),
                c.is_nullable, coalesce(c.column_default,'-')) AS line
  FROM information_schema.columns c
  JOIN information_schema.tables t
    ON t.table_schema=c.table_schema AND t.table_name=c.table_name AND t.table_type='BASE TABLE'
  WHERE c.table_schema NOT IN (${notSchemas}) AND lower(c.table_name) NOT IN (${notTables})
  UNION ALL
  SELECT format('PK  %s.%s | %s',
                tc.table_schema, tc.table_name,
                string_agg(kcu.column_name, ',' ORDER BY kcu.ordinal_position))
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu
    ON tc.constraint_name=kcu.constraint_name AND tc.table_schema=kcu.table_schema
  WHERE tc.constraint_type='PRIMARY KEY'
    AND tc.table_schema NOT IN (${notSchemas}) AND lower(tc.table_name) NOT IN (${notTables})
  GROUP BY tc.table_schema, tc.table_name
  UNION ALL
  SELECT format('CHK %s.%s | %s | %s',
                n.nspname, cl.relname, con.conname,
                -- ' NOT VALID' stripped: see the doc comment.
                replace(pg_get_constraintdef(con.oid, true), ' NOT VALID', ''))
  FROM pg_constraint con
  JOIN pg_class cl ON cl.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = cl.relnamespace
  WHERE con.contype = 'c'
    -- Postgres 17+ materialises NOT NULL as a CHECK row; 'is_nullable' on the
    -- column line already carries that, and counting it twice would make the
    -- fingerprint server-version dependent.
    AND pg_get_constraintdef(con.oid, true) NOT LIKE '%IS NOT NULL%'
    AND n.nspname NOT IN (${notSchemas}) AND lower(cl.relname) NOT IN (${notTables})
) s`;
  return psql(s, db, q);
}

// ---------------------------------------------------------------------------
// Codegen — write the fixture with the platform substituted, record it with
// `ddd migrate add` into the migration chain beside it (`migrations/`), then
// `generate system` into an output tree.  The v1 generation records the
// initial migrations; the v2 generation over the SAME tree records the forward
// migration on top of them.  A FRESH tree's chain starts at Initial(v2) — the
// fresh-create side of CHECK 1.
// ---------------------------------------------------------------------------

/** What `__PLATFORM__` expands to for a driver's `platform`.  A driver names
 *  either a platform (`node`, `dotnet`, …) or a persistence ADAPTER of one:
 *  `dapper` is the .NET backend on `persistence: dapper` — the realization
 *  clause the behavioural dapper runner injects the same way
 *  (`test/behavioral/run-dapper.mjs`).  Resolved HERE, in `generate`, rather
 *  than in each driver, so every gate in this file — present and future —
 *  runs on the adapter by passing `driver.platform` through unchanged. */
const PLATFORM_CLAUSES: Readonly<Record<string, string>> = {
  dapper: "dotnet { persistence: dapper }",
};

export function platformClause(platform: string): string {
  return PLATFORM_CLAUSES[platform] ?? platformSource(platform);
}

export function generate(
  source: string,
  platform: string,
  outDir: string,
  opts: { allowDestructive?: boolean } = {},
): void {
  const dddPath = path.join(outDir, "app.ddd");
  fs.writeFileSync(
    dddPath,
    asRoot(source.replaceAll("__PLATFORM__", platformSource(platformClause(platform)))),
  );
  // One recorded generation per call, named by its position in the chain (a
  // call that changes nothing records nothing and leaves the name free).
  const recorded = chainEntries(outDir).length;
  try {
    const flag = opts.allowDestructive ? " --allow-destructive" : "";
    execSync(`node ${cli} migrate add gen-${recorded + 1} ${dddPath}${flag}`, {
      stdio: "pipe",
      cwd: repoRoot,
    });
    execSync(
      `node ${cli} scaffold ${dddPath} -o ${outDir} && node ${cli} generate system ${dddPath} -o ${outDir}`,
      {
        stdio: "pipe",
        cwd: repoRoot,
      },
    );
  } catch (e) {
    const err = e as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(
      `generate system failed for ${platform}:\n${err.stdout?.toString() ?? ""}\n${err.stderr?.toString() ?? ""}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Boot readiness + REST assertion sequences (backend-agnostic).
// ---------------------------------------------------------------------------

/** Every file under a migrations root, as a path relative to it — one
 *  folder per migration chain (`contexts/<Context>/`, `deployables/<name>/`),
 *  plus the chain manifest — in the order a runner applies them: the
 *  deployable's chain first, then the context chains, each in file order. */
export function migrationEntries(root: string): string[] {
  const rank = (f: string) => (f.startsWith(`deployables${path.sep}`) ? 0 : 1);
  return (fs.readdirSync(root, { recursive: true, withFileTypes: true }) as fs.Dirent[])
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)))
    .filter((f) => !f.includes(`${path.sep}meta${path.sep}`))
    .sort((x, y) => rank(x) - rank(y) || (x < y ? -1 : x > y ? 1 : 0));
}

/** The recorded entries of the context chains alone: the tables a model
 *  declares, without the runtime tables a deployable's own chain records. */
function contextEntries(root: string): string[] {
  return migrationEntries(root).filter((f) => !f.startsWith(`deployables${path.sep}`));
}

/** The migration chain `generate` records into, beside `app.ddd`. */
export function chainDir(outDir: string): string {
  return path.join(outDir, "migrations");
}

/** Every recorded chain entry under `outDir` (context and deployable chains
 *  alike), as paths, oldest version first. */
export function chainEntries(outDir: string): string[] {
  const root = chainDir(outDir);
  if (!fs.existsSync(root)) return [];
  const version = (p: string): bigint => BigInt(path.basename(p).split("_")[0]!);
  return (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".json"))
    .map((f) => path.join(root, f))
    .sort((a, b) => (version(a) < version(b) ? -1 : version(a) > version(b) ? 1 : 0));
}

export async function waitForReady(
  base: string,
  bootLog: () => string,
  ms = 120_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      const r = await fetch(`${base}/ready`);
      if (r.status === 200) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      throw new Error(`backend never became ready; log:\n${bootLog().slice(0, 8192)}`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

function rows<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  if (body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)) {
    return (body as { items: T[] }).items;
  }
  throw new Error(`expected a list or {items:[…]} envelope, got: ${JSON.stringify(body)}`);
}

/** The seeded v1 row's value fingerprint — asserted to survive forward-migration. */
export const SEED = { name: "Widget", price: 9.99, status: "draft", stage: "draft" } as const;

/** POST a v1 Product and return its id.  `more` holds the fields its model has
 *  beside `name` and `price`: a create refuses one it does not declare. */
export async function seedV1Product(
  base: string,
  more: Record<string, string> = { status: SEED.status, stage: SEED.stage },
): Promise<string> {
  const r = await fetch(`${base}/api/products`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: SEED.name, price: String(SEED.price), ...more }),
  });
  expect(r.status, `seed create: ${await r.clone().text()}`).toBe(201);
  const { id } = (await r.json()) as { id: string };
  expect(id, "created product id").toBeTruthy();
  return id;
}

interface V2Product {
  id: string;
  name: string;
  unitPrice: string | number;
  sku: string;
  label: string;
  description: string | null;
  shelf?: unknown;
  status: string;
  stage: string;
}

/**
 * CHECK 2 — the seeded v1 row survived the forward migration with correct
 * values: same id, name preserved, `price` renamed to `unitPrice` with its
 * value intact (compared numerically — wire money scale varies per backend),
 * `sku` back-filled to "SEED", `description` NULL (the nullable add).
 */
export async function assertForwardMigrated(base: string, id: string): Promise<void> {
  const r = await fetch(`${base}/api/products/${id}`);
  expect(r.status, `forward-migrated read: ${await r.clone().text()}`).toBe(200);
  const p = (await r.json()) as V2Product;
  expect(p.name, "name preserved").toBe(SEED.name);
  expect(Number(p.unitPrice), "renamed price value preserved as unitPrice").toBeCloseTo(
    SEED.price,
    2,
  );
  expect(p.sku, "NOT-NULL add back-filled").toBe("SEED");
  // An expression backfill: filled from the row's own `name` outside the DDL
  // transaction, then made NOT NULL.
  expect(p.label, "NOT-NULL add back-filled from an expression").toBe(SEED.name);
  expect(p.description, "nullable add is NULL").toBeNull();
  expect(p.shelf ?? null, "optional value-object add is absent").toBeNull();
  // The enum narrowing (`status: string` → `status: Status`) did not touch the
  // stored value: the CHECK the migration adds is `NOT VALID`, so the seeded
  // row rides through untouched.
  expect(p.status, "value preserved across the string → enum narrowing").toBe(SEED.status);
  // The declared enum value rename (`Stage.draft -> drafted`) rewrote the
  // stored value; without it the row would hold a value the enum no longer
  // declares (and `migrate add` would have refused the narrowing).
  expect(p.stage, "stored enum value renamed by the declared step").toBe("drafted");

  // The row must still be the ONLY row (no phantom/duplicate from the migration).
  const list = rows<V2Product>(await (await fetch(`${base}/api/products`)).json());
  expect(
    list.filter((x) => x.id === id).length,
    "exactly one surviving row for the seeded id",
  ).toBe(1);
}

/** CHECK 1 — the chain schema and the fresh-create schema are equivalent. */
export function assertSchemaEquivalent(fpChain: string, fpFresh: string): void {
  expect(fpChain, "chain-migrated schema must be non-empty").toBeTruthy();
  expect(
    fpChain,
    `migrate-chain schema drifted from a fresh create of the head model.\n` +
      `--- chain (Initial v1 → delta v2) ---\n${fpChain}\n` +
      `--- fresh (Initial v2) ---\n${fpFresh}`,
  ).toBe(fpFresh);
}

// ---------------------------------------------------------------------------
// Per-backend driver — the only backend-specific surface.  Boot mechanics and
// the out-of-band migrate step (Ecto) live here; the orchestration below is
// shared.
// ---------------------------------------------------------------------------

export interface BootHandle {
  base: string;
  bootLog: () => string;
  stop: () => void;
}

export interface BackendDriver {
  /** `__PLATFORM__` substitution value (node/python/java/dotnet/elixir). */
  platform: string;
  /** Toolchain presence check + its name (for the skip message). */
  toolchain: { name: string; check: () => boolean };
  /** One-time dependency install / compile against a freshly-generated tree. */
  install: (appDir: string) => void;
  /** Rebuild compiled artifacts after a regenerate (java bootJar); no-op else. */
  rebuild?: (appDir: string) => void;
  /**
   * Apply pending migrations OUT OF BAND where boot does not (Ecto:
   * ecto.create + ecto.migrate).  No-op for backends that migrate at boot
   * (node/python/dotnet/java).  Called before each boot against `pg`.
   */
  migrate?: (appDir: string, pg: PgConn) => void;
  /** Boot the app against `pg` on `port`.  Backends that migrate at boot do so here. */
  boot: (appDir: string, pg: PgConn, port: number) => BootHandle;
  /** Ready-poll budget (cold builds vary widely per backend). */
  readyTimeoutMs: number;
}

/** Kill a detached child's whole process group, best-effort. */
export function killChild(child: ChildProcess | undefined): void {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

/** Wire a spawned child's stdout/stderr into an accumulating boot log + BootHandle. */
export function handleFor(
  child: ChildProcess,
  base: string,
): { handle: BootHandle; child: ChildProcess } {
  let log = "";
  child.stdout?.on("data", (c: Buffer) => {
    log += c.toString("utf8");
  });
  child.stderr?.on("data", (c: Buffer) => {
    log += c.toString("utf8");
  });
  return { child, handle: { base, bootLog: () => log, stop: () => killChild(child) } };
}

// ---------------------------------------------------------------------------
// The shared gate — runs both checks end to end for one backend.
//
//   Tree A (evolution): generate v1 → install → boot on `chain` → seed → stop
//     → regenerate v2 over the same tree → rebuild/migrate → boot on `chain`
//     → CHECK 2 (row survived) → fingerprint(chain).
//   Tree B (fresh): generate v2 fresh → install → migrate → boot on `fresh`
//     → fingerprint(fresh).
//   CHECK 1: fingerprint(chain) ≡ fingerprint(fresh).
// ---------------------------------------------------------------------------

export async function runMigrationEvolutionGate(driver: BackendDriver): Promise<void> {
  if (!driver.toolchain.check()) {
    throw new Error(
      `migration-evolution ${driver.platform}: \`${driver.toolchain.name}\` not on PATH.`,
    );
  }
  const base = readFixture("base");
  const evolved = readFixture("evolved");

  const treeA = fs.mkdtempSync(path.join(os.tmpdir(), `loom-mev-${driver.platform}-chain-`));
  const treeB = fs.mkdtempSync(path.join(os.tmpdir(), `loom-mev-${driver.platform}-fresh-`));
  const appA = path.join(treeA, "d");
  const appB = path.join(treeB, "d");

  let server: PgServer | undefined;
  const boots: BootHandle[] = [];
  const boot = async (appDir: string, pg: PgConn): Promise<BootHandle> => {
    driver.migrate?.(appDir, pg);
    const port = await freePort();
    const h = driver.boot(appDir, pg, port);
    boots.push(h);
    await waitForReady(h.base, h.bootLog, driver.readyTimeoutMs);
    return h;
  };

  try {
    server = await startPgServer();
    resetDatabase(server, "chain");
    resetDatabase(server, "fresh");
    const chain = connFor(server, "chain");
    const fresh = connFor(server, "fresh");

    // --- Tree A: v1 → seed → evolve → forward-migrate ---
    generate(base, driver.platform, treeA);
    driver.install(appA);
    const v1 = await boot(appA, chain);
    // Each migration chain keeps its own history, in the chain's schema:
    // context Catalog's in `catalog`, and nothing keeps one in `public`.  A
    // node deployable records its runtime tables in a chain of its own, `d`.
    expect(historySchemas(server, "chain"), "the schemas holding a migration history").toEqual(
      driver.platform === "node" ? ["catalog", "d"] : ["catalog"],
    );
    const id = await seedV1Product(v1.base);
    v1.stop();
    await settle();

    generate(evolved, driver.platform, treeA); // records the v1 → v2 delta on the chain
    driver.rebuild?.(appA);
    const v2 = await boot(appA, chain);
    await assertForwardMigrated(v2.base, id); // CHECK 2
    const fpChain = fingerprintSchema(server, "chain");
    v2.stop();
    await settle();

    // --- Tree B: fresh create of the head (v2) model ---
    generate(evolved, driver.platform, treeB);
    driver.install(appB);
    const fb = await boot(appB, fresh);
    const fpFresh = fingerprintSchema(server, "fresh");
    fb.stop();

    assertSchemaEquivalent(fpChain, fpFresh); // CHECK 1
  } finally {
    for (const b of boots) b.stop();
    server?.stop();
    for (const dir of [treeA, treeB]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  }
}

/** Give a killed detached child a moment to release its port before the reboot. */
function settle(): Promise<void> {
  return new Promise((r) => setTimeout(r, 1_500));
}

// ---------------------------------------------------------------------------
// M-T2.14 (numeric-types audit F15) — the pre-#2575 money-bounds CATCH-UP.
//
// #2575 bounded money's DDL to NUMERIC(19,4), but the diff comparator was
// kind-only, so a database created BEFORE it (bare DECIMAL money column, and a
// baseline snapshot with no bounds) never received an alterColumnType — the
// table and every ORM model reading it disagreed forever.  This gate builds
// that exact pre-#2575 world with psql alone (no backend boot — seconds, not
// minutes), then proves the two halves of the fix:
//   (a) regeneration now DIFFS the bound change out, but refuses to apply it
//       silently — the catch-up rounds >4-dp rows, so it is destructive and
//       aborts without --allow-destructive;
//   (b) with the flag, the delta applies: information_schema reports (19,4)
//       and an existing 6-dp row survives rounded, exactly as reviewed.
// ---------------------------------------------------------------------------
export async function runMoneyBoundsCatchUpGate(): Promise<void> {
  const base = readFixture("base");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-money-bounds-"));
  let server: PgServer | undefined;
  try {
    generate(base, "node", tree);
    const migDir = path.join(tree, "d", "migrations");
    const initial = contextEntries(migDir).find((f) => f.endsWith(".sql"));
    if (!initial) throw new Error(`no initial migration emitted under ${migDir}`);
    const initialSql = fs.readFileSync(path.join(migDir, initial), "utf8");
    if (!initialSql.includes("DECIMAL(19, 4)")) {
      throw new Error("fixture no longer carries a money column — the gate needs one");
    }

    server = await startPgServer();
    resetDatabase(server, "catchup");

    // A genuine pre-#2575 database: the same schema with the money bound
    // erased — exactly what the old DDL emitter created.
    psql(server, "catchup", initialSql.replaceAll("DECIMAL(19, 4)", "DECIMAL"));

    // …and the matching pre-#2575 baseline: strip the bounds from the money
    // column in the recorded chain entry's schema (schema/table/column
    // discovered from the entry itself, not hard-coded).
    const hasMoney = (p: string): boolean =>
      JSON.parse(fs.readFileSync(p, "utf8")).schema?.tables?.some(
        (t: { columns?: { type?: { kind?: string } }[] }) =>
          t.columns?.some((c) => c.type?.kind === "decimal"),
      ) ?? false;
    const entryPath = chainEntries(tree).find(hasMoney);
    if (!entryPath)
      throw new Error(`no recorded migration with a money column under ${chainDir(tree)}`);
    const entry = JSON.parse(fs.readFileSync(entryPath, "utf8"));
    const snap = entry.schema;
    let stripped = 0;
    let moneyTable = "";
    let moneyColumn = "";
    let moneySchema: string | undefined;
    for (const t of snap.tables ?? []) {
      for (const c of t.columns ?? []) {
        if (c.type?.kind === "decimal" && c.type.precision !== undefined) {
          c.type = { kind: "decimal" };
          stripped++;
          moneyTable = t.name;
          moneyColumn = c.name;
          moneySchema = t.schema;
        }
      }
    }
    if (stripped !== 1)
      throw new Error(`expected exactly one bounded money column, saw ${stripped}`);
    fs.writeFileSync(entryPath, JSON.stringify(entry, null, 2));
    const qualifiedTable = moneySchema ? `"${moneySchema}"."${moneyTable}"` : `"${moneyTable}"`;

    // A row only the unbounded column can hold: 6 fractional digits.
    // `status` and `stage` are NOT NULL with no default (they carry the base
    // fixture's string → enum narrowing and its enum value rename), so a raw
    // INSERT has to supply them.  Any declared value does here — this gate is
    // about the money column's BOUNDS.
    psql(
      server,
      "catchup",
      `INSERT INTO ${qualifiedTable} ("id", "name", "status", "stage", "${moneyColumn}") ` +
        `VALUES (gen_random_uuid(), 'pre-2575 row', 'draft', 'draft', 9.999995)`,
    );

    // (a) The catch-up is diffed out but GATED: regeneration without the flag
    // must abort naming the destructive review path.
    let refused = "";
    try {
      generate(base, "node", tree);
    } catch (e) {
      refused = (e as Error).message;
    }
    if (!/destructive/i.test(refused)) {
      throw new Error(
        `expected regeneration to abort as destructive without --allow-destructive; got: ${
          refused || "success"
        }`,
      );
    }

    // (b) With the flag: a delta migration exists and applies.
    generate(base, "node", tree, { allowDestructive: true });
    const delta = contextEntries(migDir)
      .filter((f) => f.endsWith(".sql") && f !== initial)
      .sort();
    if (delta.length !== 1) {
      throw new Error(`expected exactly one delta migration, saw [${delta.join(", ")}]`);
    }
    psql(server, "catchup", fs.readFileSync(path.join(migDir, delta[0]!), "utf8"));

    const bounds = psql(
      server,
      "catchup",
      `SELECT numeric_precision || ',' || numeric_scale FROM information_schema.columns ` +
        `WHERE table_name = '${moneyTable}' AND column_name = '${moneyColumn}'`,
    );
    if (bounds !== "19,4") {
      throw new Error(`money column bounds after catch-up: expected 19,4 got '${bounds}'`);
    }
    const value = psql(server, "catchup", `SELECT "${moneyColumn}" FROM ${qualifiedTable}`);
    if (value !== "10.0000") {
      throw new Error(`expected the 6-dp row to survive rounded to 10.0000, got '${value}'`);
    }
  } finally {
    server?.stop();
    try {
      fs.rmSync(tree, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

// ---------------------------------------------------------------------------
// Value-collection evolution gate (M-T2.15 / #2864 D1).
//
// Adding a value-object COLLECTION field to an aggregate already in the
// baseline used to emit, alongside the correct id-less child table, a phantom
// root column:
//
//   ALTER TABLE "ord"."orders" ADD COLUMN "lines" JSONB[] NULL;
//   ALTER TABLE "ord"."orders" ALTER COLUMN "lines" SET NOT NULL;
//
// No backend creates that column on a fresh generate and no ORM maps it, so
// nothing ever writes it — every INSERT after the migration failed the NOT NULL
// constraint permanently.  On a POPULATED table the `SET NOT NULL` failed at
// apply time instead, which is why this gate seeds a row BEFORE migrating: it
// catches both halves of the defect, and only a live Postgres can show either.
//
// Deliberately does NOT boot the backend — the defect is in the emitted DDL, so
// psql alone is a complete and much faster proof.
// ---------------------------------------------------------------------------
export async function runValueCollectionEvolutionGate(): Promise<void> {
  const v1 = readFixture("vo-collection-base");
  const v2 = readFixture("vo-collection-evolved");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-vo-collection-"));
  let server: PgServer | undefined;
  try {
    generate(v1, "node", tree);
    const migDir = path.join(tree, "d", "migrations");
    const initial = contextEntries(migDir).find((f) => f.endsWith(".sql"));
    if (!initial) throw new Error(`no initial migration emitted under ${migDir}`);

    // The Initial migration is the control: it must already omit the phantom
    // column.  If this ever fails the defect has moved into the create path and
    // the rest of the gate would be testing the wrong thing.
    const initialSql = fs.readFileSync(path.join(migDir, initial), "utf8");
    expect(initialSql).not.toMatch(/"lines"/);

    server = await startPgServer();
    resetDatabase(server, "vocollection");
    psql(server, "vocollection", initialSql);

    // A pre-existing row — the state that turns the phantom `SET NOT NULL` from
    // "every future insert fails" into "the migration itself fails".
    psql(
      server,
      "vocollection",
      `INSERT INTO "ord"."orders" ("id", "note", "row_version") ` +
        `VALUES ('11111111-1111-1111-1111-111111111111', 'seeded', 1)`,
    );

    // (a) The evolution is NOT destructive.  Pre-fix this threw, naming
    // `ADD COLUMN ord.orders.lines NOT NULL (no default)` — adding a
    // value-collection field is a pure table add and needs no flag.
    generate(v2, "node", tree);

    const deltas = contextEntries(migDir)
      .filter((f) => f.endsWith(".sql") && f !== initial)
      .sort();
    if (deltas.length !== 1) {
      throw new Error(`expected exactly one delta migration, saw [${deltas.join(", ")}]`);
    }
    const deltaSql = fs.readFileSync(path.join(migDir, deltas[0]!), "utf8");

    // (b) The delta creates the child table and touches no column on the root.
    expect(deltaSql).toMatch(/CREATE TABLE "ord"\."order_lines"/);
    expect(deltaSql).not.toMatch(/ALTER TABLE "ord"\."orders"/);
    expect(deltaSql).not.toMatch(/"lines"/);

    // (c) It applies to the POPULATED database.
    psql(server, "vocollection", deltaSql);

    // (d) `orders` still has exactly its v1 columns — no phantom `lines`.
    const cols = psql(
      server,
      "vocollection",
      `SELECT string_agg(column_name, ',' ORDER BY ordinal_position) ` +
        `FROM information_schema.columns ` +
        `WHERE table_schema = 'ord' AND table_name = 'orders'`,
    );
    expect(cols).toBe("id,note,row_version");

    // (e) The seeded row survived, and a NEW row still inserts — the assertion
    // the whole finding is about.
    expect(psql(server, "vocollection", `SELECT "note" FROM "ord"."orders"`)).toBe("seeded");
    psql(
      server,
      "vocollection",
      `INSERT INTO "ord"."orders" ("id", "note", "row_version") ` +
        `VALUES ('22222222-2222-2222-2222-222222222222', 'post-migration', 1)`,
    );
    psql(
      server,
      "vocollection",
      `INSERT INTO "ord"."order_lines" ("order_id", "ordinal", "sku", "qty") ` +
        `VALUES ('22222222-2222-2222-2222-222222222222', 0, 'SKU-1', 3)`,
    );
    const joined = psql(
      server,
      "vocollection",
      `SELECT o."note" || '/' || l."sku" || '/' || l."qty" FROM "ord"."orders" o ` +
        `JOIN "ord"."order_lines" l ON l."order_id" = o."id"`,
    );
    expect(joined).toBe("post-migration/SKU-1/3");
  } finally {
    server?.stop();
    try {
      fs.rmSync(tree, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

// ---------------------------------------------------------------------------
// Childless-TPH evolution gate.
//
// A `sharedTable` base with no shared-table subtype owns an ordinary table
// with no `kind` discriminator.  Adding the first subtype migrates it to the
// discriminated layout, and dropping the last subtype migrates it back.  One
// tree, one database, three generations (fixtures: childless-tph-{base,
// evolved}.ddd):
//
//   v1 — childless: the Initial creates `assets` with no `kind`.
//   v2 — `Lathe` arrives: `kind TEXT NOT NULL` + `spindles` are added with NO
//        flag (the childless table has no write path, so it is empty), and the
//        migrated schema equals a fresh create of v2.  A Lathe row inserts.
//   v3 — `Lathe` is gone again: refused without `--allow-destructive` (its
//        rows lose their subtype), applied with it, and the migrated schema
//        equals a fresh create of v1.
//
// Deliberately does NOT boot the backend — the claim is about the emitted DDL
// chain, so psql alone is a complete proof.
// ---------------------------------------------------------------------------
export async function runChildlessTphEvolutionGate(): Promise<void> {
  const v1 = readFixture("childless-tph-base");
  const v2 = readFixture("childless-tph-evolved");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-childless-tph-"));
  const freshTrees: string[] = [];
  let server: PgServer | undefined;
  const sqlFiles = (dir: string): string[] =>
    migrationEntries(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
  const migDirOf = (t: string): string => path.join(t, "d", "migrations");
  // Fingerprint of a fresh create of `source`, loaded into its own database.
  const freshFingerprint = (pg: PgServer, source: string, db: string): string => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-childless-tph-fresh-"));
    freshTrees.push(fresh);
    generate(source, "node", fresh);
    resetDatabase(pg, db);
    for (const f of sqlFiles(migDirOf(fresh))) {
      psql(pg, db, fs.readFileSync(path.join(migDirOf(fresh), f), "utf8"));
    }
    return fingerprintSchema(pg, db);
  };
  const assetColumns = (pg: PgServer): string =>
    psql(
      pg,
      "childlesstph",
      `SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns ` +
        `WHERE table_schema = 'shop' AND table_name = 'assets'`,
    );
  try {
    const pg = await startPgServer();
    server = pg;
    resetDatabase(pg, "childlesstph");
    const migDir = migDirOf(tree);
    const applyNew = (applied: Set<string>): string[] => {
      const fresh = sqlFiles(migDir).filter((f) => !applied.has(f));
      for (const f of fresh) {
        psql(pg, "childlesstph", fs.readFileSync(path.join(migDir, f), "utf8"));
        applied.add(f);
      }
      return fresh;
    };
    const applied = new Set<string>();

    // v1 — the childless base's table carries no discriminator.
    generate(v1, "node", tree);
    applyNew(applied);
    expect(assetColumns(pg)).toBe("id,label,row_version");

    // v2 — the first subtype: recorded with no flag, adds `kind` + `spindles`.
    generate(v2, "node", tree);
    const v2Deltas = applyNew(applied);
    expect(v2Deltas).toHaveLength(1);
    expect(assetColumns(pg)).toBe("id,kind,label,row_version,spindles");
    psql(
      pg,
      "childlesstph",
      `INSERT INTO "shop"."assets" ("id", "kind", "label", "spindles") ` +
        `VALUES ('11111111-1111-1111-1111-111111111111', 'Lathe', 'L-1', 4)`,
    );
    assertSchemaEquivalent(
      fingerprintSchema(pg, "childlesstph"),
      freshFingerprint(pg, v2, "childlesstph_fresh2"),
    );

    // v3 — the last subtype goes: its rows lose their subtype, so the drop is
    // destructive and needs the flag.
    expect(() => generate(v1, "node", tree)).toThrow(/destructive/);
    generate(v1, "node", tree, { allowDestructive: true });
    expect(applyNew(applied)).toHaveLength(1);
    expect(assetColumns(pg)).toBe("id,label,row_version");
    assertSchemaEquivalent(
      fingerprintSchema(pg, "childlesstph"),
      freshFingerprint(pg, v1, "childlesstph_fresh1"),
    );
  } finally {
    server?.stop();
    for (const dir of [tree, ...freshTrees]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Field-default evolution gate (M-T2.16 / #2864 G1, decision D-3).
//
// `status: string = "pending"` never reached the DDL, so the obvious way to add
// a required column to a live table was destructive: the add came out as a bare
//
//   ALTER TABLE "ord"."orders" ADD COLUMN "status" TEXT NOT NULL;
//
// which Postgres rejects on any populated table.  The author had to pass
// --allow-destructive and fill in a `-- TODO backfill` comment by hand, or
// restate the value in a `migration "…" { Order.status := "pending" }` block.
//
// D-3 rejects a persistent column default — a second source of truth for a
// value the domain layer owns — and takes the middle path: the DEFAULT exists
// only for the width of the add, then is dropped in the same migration.  That
// makes three claims at once, and only a live Postgres can settle them
// together, because they are claims about a table that ALREADY HAS ROWS:
//
//   (a) the migration applies to a populated table with no flag;
//   (b) the pre-existing rows come out holding the declared value, with no
//       backfill written by the author;
//   (c) the column is left with NO default — so a database grown by migration
//       and one built from a fresh CREATE TABLE are the same database.
//
// (c) is the half a unit test cannot really reach: it is an assertion about
// `information_schema`, compared against a schema Postgres built independently.
//
// Deliberately does NOT boot the backend — the whole finding lives in the
// emitted DDL, so psql alone is a complete and much faster proof.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Guid backfill evolution gate.
//
// A required `guid` column added to a populated table needs a value for the
// rows already there, and the only backfill shape that names one is a UUID
// written as a string literal.  Postgres reads the quoted constant straight
// into the uuid column, so the claim is that the migration applies to the
// populated table with no flag and the pre-existing row holds that UUID.
// Like the field-default gate, it needs no backend boot: psql applies the
// emitted DDL.
// ---------------------------------------------------------------------------
export async function runGuidBackfillEvolutionGate(): Promise<void> {
  const v1 = readFixture("field-default-base");
  const v2 = readFixture("guid-backfill-evolved");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-guid-backfill-"));
  let server: PgServer | undefined;
  try {
    generate(v1, "node", tree);
    const migDir = path.join(tree, "d", "migrations");
    const initial = contextEntries(migDir).find((f) => f.endsWith(".sql"));
    if (!initial) throw new Error(`no initial migration emitted under ${migDir}`);
    const pg = await startPgServer();
    server = pg;
    resetDatabase(pg, "guidbackfill");
    psql(pg, "guidbackfill", fs.readFileSync(path.join(migDir, initial), "utf8"));
    psql(
      pg,
      "guidbackfill",
      `INSERT INTO "ord"."orders" ("id", "note", "row_version") ` +
        `VALUES ('11111111-1111-1111-1111-111111111111', 'seeded', 1)`,
    );

    // Not destructive: generating v2 records the add without --allow-destructive.
    generate(v2, "node", tree);
    const deltas = contextEntries(migDir)
      .filter((f) => f.endsWith(".sql") && f !== initial)
      .sort();
    if (deltas.length !== 1) {
      throw new Error(`expected exactly one delta migration, saw [${deltas.join(", ")}]`);
    }
    psql(pg, "guidbackfill", fs.readFileSync(path.join(migDir, deltas[0]!), "utf8"));
    expect(psql(pg, "guidbackfill", `SELECT "ref"::text FROM "ord"."orders"`)).toBe(
      "22222222-2222-4222-8222-222222222222",
    );
    expect(
      psql(
        pg,
        "guidbackfill",
        `SELECT data_type || ' null=' || is_nullable FROM information_schema.columns ` +
          `WHERE table_schema = 'ord' AND table_name = 'orders' AND column_name = 'ref'`,
      ),
    ).toBe("uuid null=NO");
  } finally {
    server?.stop();
    try {
      fs.rmSync(tree, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

// ---------------------------------------------------------------------------
// Single-child uniqueness gate.
//
// A single containment (`contains shipment: Shipment`) holds at most one child
// per parent, so its parent FK index is UNIQUE.  Two claims, settled on a real
// Postgres: a schema that grew from a COLLECTION containment (plain index) to
// a single one applies the rebuilt index to a populated table, and the
// database then refuses a second child row for the same parent.
// ---------------------------------------------------------------------------
export async function runSingleChildUniqueGate(): Promise<void> {
  const v1 = readFixture("single-child-base");
  const v2 = readFixture("single-child-evolved");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-single-child-"));
  let server: PgServer | undefined;
  // A generation's non-transactional unit holds `CREATE INDEX CONCURRENTLY`,
  // which Postgres refuses inside the implicit transaction of a
  // multi-statement query: it is applied one statement at a time, as the
  // generated runner does.
  const applyFile = (pg: PgServer, db: string, sql: string): void => {
    if (!sql.startsWith("-- migrate:no-transaction")) {
      psql(pg, db, sql);
      return;
    }
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const body = stmt.replace("-- migrate:no-transaction", "").trim();
      if (body) psql(pg, db, body);
    }
  };
  try {
    generate(v1, "node", tree);
    const migDir = path.join(tree, "d", "migrations");
    const before = new Set(contextEntries(migDir).filter((f) => f.endsWith(".sql")));
    const pg = await startPgServer();
    server = pg;
    resetDatabase(pg, "singlechild");
    for (const f of [...before].sort()) {
      applyFile(pg, "singlechild", fs.readFileSync(path.join(migDir, f), "utf8"));
    }
    const order = "11111111-1111-4111-8111-111111111111";
    psql(
      pg,
      "singlechild",
      `INSERT INTO "ord"."orders" ("id", "code", "row_version") VALUES ('${order}', 'O-1', 1); ` +
        `INSERT INTO "ord"."shipments" ("id", "order_id", "carrier") ` +
        `VALUES ('22222222-2222-4222-8222-222222222222', '${order}', 'UPS')`,
    );

    generate(v2, "node", tree);
    const deltas = contextEntries(migDir)
      .filter((f) => f.endsWith(".sql") && !before.has(f))
      .sort();
    if (deltas.length === 0) throw new Error("expected a delta migration rebuilding the index");
    for (const f of deltas) {
      applyFile(pg, "singlechild", fs.readFileSync(path.join(migDir, f), "utf8"));
    }
    expect(
      psql(
        pg,
        "singlechild",
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'ord' AND indexname = 'shipments_order_id_idx'`,
      ),
    ).toMatch(/^CREATE UNIQUE INDEX/);
    let refused = "";
    try {
      psql(
        pg,
        "singlechild",
        `INSERT INTO "ord"."shipments" ("id", "order_id", "carrier") ` +
          `VALUES ('33333333-3333-4333-8333-333333333333', '${order}', 'DHL')`,
      );
    } catch (e) {
      refused = e instanceof Error ? e.message : String(e);
    }
    expect(refused, "a second child row for one parent").toMatch(/duplicate key value/);
  } finally {
    server?.stop();
    try {
      fs.rmSync(tree, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

// ---------------------------------------------------------------------------
// Reshape FK gate.
//
// A reshape renames the old table to `<t>__pre_reshape`, and Postgres carries
// every FK into it across the rename — so a SURVIVING table that references
// the reshaped one would keep pointing at the backup, and every new row
// referencing a new-shape id would fail its FK.  The claim: after a
// relational → document flip of `Cart`, an `Order` written against a cart in
// the NEW `carts` table is accepted, while a stored order (whose cart sits in
// the backup until the data move) survives.
// ---------------------------------------------------------------------------
export async function runReshapeFkGate(): Promise<void> {
  const v1 = readFixture("reshape-fk-base");
  const v2 = readFixture("reshape-fk-evolved");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-reshape-fk-"));
  let server: PgServer | undefined;
  const applyFile = (pg: PgServer, db: string, sql: string): void => {
    if (!sql.startsWith("-- migrate:no-transaction")) {
      psql(pg, db, sql);
      return;
    }
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const body = stmt.replace("-- migrate:no-transaction", "").trim();
      if (body) psql(pg, db, body);
    }
  };
  try {
    generate(v1, "node", tree);
    const migDir = path.join(tree, "d", "migrations");
    const before = new Set(contextEntries(migDir).filter((f) => f.endsWith(".sql")));
    const pg = await startPgServer();
    server = pg;
    resetDatabase(pg, "reshapefk");
    for (const f of [...before].sort()) {
      applyFile(pg, "reshapefk", fs.readFileSync(path.join(migDir, f), "utf8"));
    }
    const oldCart = "11111111-1111-4111-8111-111111111111";
    const owner = "55555555-5555-4555-8555-555555555555";
    psql(
      pg,
      "reshapefk",
      `INSERT INTO "ord"."owners" ("id", "name") VALUES ('${owner}', 'Ann'); ` +
        `INSERT INTO "ord"."carts" ("id", "label", "owner_id", "row_version") VALUES ('${oldCart}', 'old', '${owner}', 1); ` +
        `INSERT INTO "ord"."orders" ("id", "code", "cart_id", "row_version") ` +
        `VALUES ('22222222-2222-4222-8222-222222222222', 'O-1', '${oldCart}', 1)`,
    );

    const dddPath = path.join(tree, "app.ddd");
    const applied = new Set(before);
    /** Records `model` as `name`, generates, and applies only what is new. */
    const release = (model: string, name: string): void => {
      fs.writeFileSync(
        dddPath,
        asRoot(model.replaceAll("__PLATFORM__", platformSource(platformClause("node")))),
      );
      execSync(
        `node ${cli} migrate add ${name} ${dddPath} --allow-destructive && ` +
          `node ${cli} scaffold ${dddPath} -o ${tree} && node ${cli} generate system ${dddPath} -o ${tree}`,
        { stdio: "pipe", cwd: repoRoot },
      );
      const added = contextEntries(migDir)
        .filter((f) => f.endsWith(".sql") && !applied.has(f))
        .sort();
      if (added.length === 0) throw new Error(`expected "${name}" to add a migration`);
      for (const f of added) {
        applyFile(pg, "reshapefk", fs.readFileSync(path.join(migDir, f), "utf8"));
        applied.add(f);
      }
    };
    // A reference added by its own entry: its key has another name than one
    // created with its table.
    release(v2.replace(", shape: { Cart: document }", ""), "spare");
    // The reshape is a release of its own: the old rows wait in the backup.
    release(v2, "reshape");
    expect(psql(pg, "reshapefk", `SELECT label FROM "ord"."carts__pre_reshape"`)).toBe("old");
    // A cart in the NEW document table, and an order that references it.
    const newCart = "33333333-3333-4333-8333-333333333333";
    psql(
      pg,
      "reshapefk",
      `INSERT INTO "ord"."carts" ("id", "data", "row_version") VALUES ('${newCart}', '{"label":"new"}', 1); ` +
        `INSERT INTO "ord"."orders" ("id", "code", "cart_id", "spare_id", "row_version") ` +
        `VALUES ('44444444-4444-4444-8444-444444444444', 'O-2', '${newCart}', '${newCart}', 1)`,
    );
    expect(psql(pg, "reshapefk", `SELECT count(*) FROM "ord"."orders"`)).toBe("2");
    expect(
      psql(
        pg,
        "reshapefk",
        `SELECT string_agg(confrelid::regclass::text, ',') FROM pg_constraint ` +
          `WHERE contype = 'f' AND conrelid = '"ord"."orders"'::regclass`,
      ),
    ).toBe("ord.carts,ord.carts");
    // The backup does not refuse a delete the running app makes.
    psql(pg, "reshapefk", `DELETE FROM "ord"."owners" WHERE "id" = '${owner}'`);
    // The data move, then the backup's drop as the next release.
    psql(
      pg,
      "reshapefk",
      `INSERT INTO "ord"."carts" ("id", "data", "row_version") ` +
        `SELECT "id", jsonb_build_object('label', "label", 'owner', "owner_id"), "row_version" FROM "ord"."carts__pre_reshape"`,
    );
    release(v2, "drop-backup");
    expect(psql(pg, "reshapefk", `SELECT to_regclass('"ord"."carts__pre_reshape"') IS NULL`)).toBe(
      "t",
    );
    expect(psql(pg, "reshapefk", `SELECT count(*) FROM "ord"."carts"`)).toBe("2");
  } finally {
    server?.stop();
    try {
      fs.rmSync(tree, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

/** A model takes a tenancy while a workflow keeps instances.  Whose they are is
 *  unknown, and a null tenant says "of no tenant", which every tenant may read: so
 *  the migration that adds the column fails on a stored row or stream, and applies
 *  where none is stored. */
export async function runInstanceTenantGate(): Promise<void> {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-instance-tenant-"));
  let server: PgServer | undefined;
  const db = "instancetenant";
  try {
    generate(readFixture("instance-tenant-base"), "node", tree);
    const migDir = path.join(tree, "d", "migrations");
    const sqlFiles = (): string[] =>
      contextEntries(migDir)
        .filter((f) => f.endsWith(".sql"))
        .sort();
    const first = sqlFiles();
    const ddd = path.join(tree, "app.ddd");
    fs.writeFileSync(ddd, asRoot(readFixture("instance-tenant-owned")));
    for (const command of [`migrate add tenancy ${ddd}`, `generate system ${ddd} -o ${tree}`])
      execSync(`node ${cli} ${command}`, { stdio: "pipe", cwd: repoRoot });
    const second = sqlFiles().filter((f) => !first.includes(f));
    expect(second.length).toBeGreaterThan(0);

    const pg = await startPgServer();
    server = pg;
    const apply = (files: readonly string[]): void => {
      for (const f of files) {
        const sql = fs.readFileSync(path.join(migDir, f), "utf8");
        // A concurrent index build runs a statement at a time, outside a transaction.
        const statements = sql.startsWith("-- migrate:no-transaction")
          ? sql.replace("-- migrate:no-transaction", "").split("--> statement-breakpoint")
          : [sql];
        for (const statement of statements) if (statement.trim()) psql(pg, db, statement);
      }
    };
    const job = "11111111-1111-4111-8111-111111111111";
    const stored = [
      `INSERT INTO "work"."follows" ("job_id") VALUES ('${job}')`,
      `INSERT INTO "work"."work_events" ("stream_type", "stream_id", "version", "type", "data") VALUES ('Trail', '${job}', 1, 'Went', '{}')`,
    ];
    for (const row of stored) {
      resetDatabase(pg, db);
      apply(first);
      psql(pg, db, row);
      expect(() => apply(second), row).toThrow(/tenant_id_known/);
    }
    resetDatabase(pg, db);
    apply(first);
    apply(second);
    expect(
      psql(
        pg,
        db,
        `SELECT string_agg(table_name || ' ' || data_type || ' ' || is_nullable, ', ' ORDER BY table_name) ` +
          `FROM information_schema.columns WHERE column_name = 'tenant_id' AND table_schema = 'work'`,
      ),
    ).toBe("follows uuid YES, work_events uuid YES");
    const unowned = `INSERT INTO "work"."follows" ("job_id") VALUES ('${job}')`;
    psql(pg, db, unowned);
    expect(() => psql(pg, db, unowned)).toThrow(/follows_key/);
  } finally {
    server?.stop();
    fs.rmSync(tree, { recursive: true, force: true });
  }
}

/** An aggregate with parts, a value list and a join becomes tenant data: each stored
 *  child row takes the tenant of its owner's row, the keys that name the tenant hold, and
 *  the schema is the one a fresh database gets. */
export async function runChildTenantGate(): Promise<void> {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-child-tenant-"));
  let server: PgServer | undefined;
  const db = "childtenant";
  const ddd = path.join(tree, "app.ddd");
  const run = (command: string): string =>
    execSync(`node ${cli} ${command}`, { stdio: "pipe", cwd: repoRoot }).toString();
  try {
    const out = path.join(tree, "out");
    const migDir = path.join(out, "d", "migrations");
    const sqlFiles = (): string[] =>
      contextEntries(migDir)
        .filter((f) => f.endsWith(".sql"))
        .sort((a, b) => a.replace(".sql", "").localeCompare(b.replace(".sql", "")));
    fs.writeFileSync(ddd, asRoot(readFixture("child-tenant-base")));
    run(`migrate add initial ${ddd}`);
    run(`generate system ${ddd} -o ${out}`);
    const first = sqlFiles();
    fs.writeFileSync(ddd, asRoot(readFixture("child-tenant-owned")));
    // No flag: nothing stored is lost and nothing can fail.
    run(`migrate add own ${ddd}`);
    run(`generate system ${ddd} -o ${out}`);
    const second = sqlFiles().filter((f) => !first.includes(f));
    expect(second.length).toBe(2);

    const pg = await startPgServer();
    server = pg;
    const apply = (files: readonly string[], dir = migDir): void => {
      for (const f of files) {
        const sql = fs.readFileSync(path.join(dir, f), "utf8");
        const statements = sql.startsWith("-- migrate:no-transaction")
          ? sql.replace("-- migrate:no-transaction", "").split("--> statement-breakpoint")
          : [`BEGIN;${sql};COMMIT;`];
        for (const statement of statements) if (statement.trim()) psql(pg, db, statement);
      }
    };
    const [a, b] = ["a1", "b2"].map((x) => `00000000-0000-4000-8000-0000000000${x}`);
    const id = (n: number): string => `11111111-1111-4111-8111-1111111111${n}`;
    resetDatabase(pg, db);
    apply(first);
    psql(
      pg,
      db,
      `INSERT INTO work.orgs (id, name) VALUES ('${a}', 'a'), ('${b}', 'b');
       INSERT INTO work.tags (id, name) VALUES ('${id(10)}', 't');
       INSERT INTO work.docs (id, title) VALUES ('${id(20)}', 'd');
       INSERT INTO work.doc_marks (doc_id, ordinal, label, weight) VALUES ('${id(20)}', 0, 'm', 1);
       INSERT INTO work.doc_tags (doc_id, tag_id) VALUES ('${id(20)}', '${id(10)}');
       INSERT INTO work.line (id, doc_id, text) VALUES ('${id(30)}', '${id(20)}', 'l');
       INSERT INTO work.sub (id, line_id, word) VALUES ('${id(40)}', '${id(30)}', 's');
       INSERT INTO work.cases (id, org_id) VALUES ('${id(50)}', '${a}'), ('${id(51)}', '${b}');
       INSERT INTO work.act (id, case_id, text) VALUES ('${id(60)}', '${id(50)}', 'x'), ('${id(61)}', '${id(51)}', 'y');
       INSERT INTO work.memos (id, text) VALUES ('${id(70)}', 'm');`,
    );
    apply(second);
    const tenantsOf = (table: string): string =>
      psql(
        pg,
        db,
        `SELECT string_agg(right(tenant_id::text, 2), ',' ORDER BY id) FROM work.${table}`,
      );
    for (const table of ["docs", "line", "sub"]) expect(tenantsOf(table), table).toBe("a1");
    for (const table of ["cases", "act"]) expect(tenantsOf(table), table).toBe("a1,b2");
    for (const table of ["doc_marks", "doc_tags"])
      expect(psql(pg, db, `SELECT right(tenant_id::text, 2) FROM work.${table}`), table).toBe("a1");
    // The key of a child names its owner's tenant, on the tables that were there and the new one.
    const other = "violates foreign key constraint";
    expect(() => psql(pg, db, `UPDATE work.sub SET tenant_id = '${b}'`)).toThrow(other);
    expect(() =>
      psql(
        pg,
        db,
        `INSERT INTO work.note (id, tenant_id, memo_id, text) VALUES ('${id(80)}', '${a}', '${id(70)}', 'n')`,
      ),
    ).toThrow(other);
    const chain = fingerprintSchema(pg, db);

    const fresh = path.join(tree, "fresh");
    fs.mkdirSync(fresh);
    const alone = path.join(fresh, "app.ddd");
    fs.writeFileSync(
      alone,
      fs.readFileSync(ddd, "utf8").replace(/\nmigration "own" \{[^}]*\}/, ""),
    );
    run(`migrate add initial ${alone}`);
    run(`generate system ${alone} -o ${fresh}/out`);
    const freshDir = path.join(fresh, "out", "d", "migrations");
    resetDatabase(pg, db);
    apply(
      contextEntries(freshDir).filter((f) => f.endsWith(".sql")),
      freshDir,
    );
    assertSchemaEquivalent(chain, fingerprintSchema(pg, db));
  } finally {
    server?.stop();
    fs.rmSync(tree, { recursive: true, force: true });
  }
}

/** A cross-context reference toggles between checked and `unchecked`: the
 *  recorded chain drops the foreign key (rows stay, a dangling id is then
 *  accepted) and adds it back (refused over a dangling row, applied once the
 *  row is gone), and each end state matches a fresh create. */
export async function runFkToggleGate(): Promise<void> {
  const checked = readFixture("fk-toggle-checked");
  const unchecked = readFixture("fk-toggle-unchecked");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-fk-toggle-"));
  let server: PgServer | undefined;
  const fkCount = (pg: PgServer): string =>
    psql(
      pg,
      "fktoggle",
      `SELECT count(*) FROM pg_constraint WHERE conname IN ('orders_product_id_fkey', 'orders_depot_id_fkey')`,
    );
  const record = (name: string, src: string, flags = ""): string => {
    const dddPath = path.join(tree, "app.ddd");
    fs.writeFileSync(
      dddPath,
      asRoot(src.replaceAll("__PLATFORM__", platformSource(platformClause("node")))),
    );
    execSync(`node ${cli} migrate add ${name} ${dddPath} ${flags}`, {
      stdio: "pipe",
      cwd: repoRoot,
    });
    return dddPath;
  };
  const apply = (pg: PgServer, files: string[], migDir: string): void => {
    for (const f of files) {
      const sql = fs.readFileSync(path.join(migDir, f), "utf8");
      if (!sql.startsWith("-- migrate:no-transaction")) {
        psql(pg, "fktoggle", sql);
        continue;
      }
      for (const stmt of sql.split("--> statement-breakpoint")) {
        const body = stmt.replace("-- migrate:no-transaction", "").trim();
        if (body) psql(pg, "fktoggle", body);
      }
    }
  };
  try {
    generate(checked, "node", tree);
    const migDir = path.join(tree, "d", "migrations");
    const sqlFiles = (): string[] =>
      contextEntries(migDir)
        .filter((f) => f.endsWith(".sql"))
        .sort();
    const pg = await startPgServer();
    server = pg;
    resetDatabase(pg, "fktoggle");
    let applied = sqlFiles();
    apply(pg, applied, migDir);
    expect(fkCount(pg)).toBe("2");
    const lamp = "11111111-1111-4111-8111-111111111111";
    psql(
      pg,
      "fktoggle",
      `INSERT INTO "catalog"."products" ("id", "name", "row_version") VALUES ('${lamp}', 'Lamp', 1); ` +
        `INSERT INTO "ordering"."depots" ("id", "name", "row_version") VALUES ('${lamp}', 'Hull', 1); ` +
        `INSERT INTO "ordering"."orders" ("id", "item", "product_id", "depot_id", "row_version") ` +
        `VALUES ('22222222-2222-4222-8222-222222222222', 'o1', '${lamp}', '${lamp}', 1)`,
    );

    // checked -> unchecked: the key goes, the row stays.
    let ddd = record("unchecked", unchecked);
    execSync(`node ${cli} generate system ${ddd} -o ${tree}`, { stdio: "pipe", cwd: repoRoot });
    let next = sqlFiles().filter((f) => !applied.includes(f));
    if (next.length === 0) throw new Error("expected a dropForeignKey migration");
    apply(pg, next, migDir);
    applied = sqlFiles();
    expect(fkCount(pg)).toBe("0");
    expect(psql(pg, "fktoggle", `SELECT count(*) FROM "ordering"."orders"`)).toBe("1");
    // Unchecked: a dangling id is stored as given.
    psql(
      pg,
      "fktoggle",
      `INSERT INTO "ordering"."orders" ("id", "item", "product_id", "depot_id", "row_version") VALUES ` +
        `('33333333-3333-4333-8333-333333333333', 'o2', '99999999-9999-4999-8999-999999999999', '${lamp}', 1), ` +
        `('44444444-4444-4444-8444-444444444444', 'o3', '${lamp}', '99999999-9999-4999-8999-999999999999', 1)`,
    );

    // unchecked -> checked: adding the key is destructive over data, so the
    // gate refuses it, and applies once the dangling row is gone.
    expect(() => record("checked", checked)).toThrow();
    ddd = record("checked", checked, "--allow-destructive");
    execSync(`node ${cli} generate system ${ddd} -o ${tree}`, { stdio: "pipe", cwd: repoRoot });
    next = sqlFiles().filter((f) => !applied.includes(f));
    if (next.length === 0) throw new Error("expected an addForeignKey migration");
    expect(() => apply(pg, next, migDir)).toThrow();
    psql(pg, "fktoggle", `DELETE FROM "ordering"."orders" WHERE "item" = 'o2'`);
    // The same-context key alone still refuses the row it dangles from.
    expect(() => apply(pg, next, migDir)).toThrow();
    psql(pg, "fktoggle", `DELETE FROM "ordering"."orders" WHERE "item" = 'o3'`);
    apply(pg, next, migDir);
    expect(fkCount(pg)).toBe("2");
    expect(psql(pg, "fktoggle", `SELECT count(*) FROM "ordering"."orders"`)).toBe("1");
  } finally {
    server?.stop();
    try {
      fs.rmSync(tree, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

export async function runFieldDefaultEvolutionGate(): Promise<void> {
  const v1 = readFixture("field-default-base");
  const v2 = readFixture("field-default-evolved");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-field-default-"));
  const freshTree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-field-default-fresh-"));
  let server: PgServer | undefined;
  try {
    generate(v1, "node", tree);
    const migDir = path.join(tree, "d", "migrations");
    const initial = contextEntries(migDir).find((f) => f.endsWith(".sql"));
    if (!initial) throw new Error(`no initial migration emitted under ${migDir}`);
    const initialSql = fs.readFileSync(path.join(migDir, initial), "utf8");

    const pg = await startPgServer();
    server = pg;
    resetDatabase(pg, "fielddefault");
    psql(pg, "fielddefault", initialSql);

    // A row written under v1, when the column did not exist at all.  This is
    // what the whole finding is about: without the DEFAULT on the add, the
    // migration below fails outright on exactly this state.
    psql(
      pg,
      "fielddefault",
      `INSERT INTO "ord"."orders" ("id", "note", "row_version") ` +
        `VALUES ('11111111-1111-1111-1111-111111111111', 'seeded', 1)`,
    );

    // (a) Generating the evolution is NOT destructive.  Pre-fix this threw,
    // naming `ADD COLUMN ord.orders.status NOT NULL (no default)`.
    generate(v2, "node", tree);

    const deltas = contextEntries(migDir)
      .filter((f) => f.endsWith(".sql") && f !== initial)
      .sort();
    if (deltas.length !== 1) {
      throw new Error(`expected exactly one delta migration, saw [${deltas.join(", ")}]`);
    }
    const deltaSql = fs.readFileSync(path.join(migDir, deltas[0]!), "utf8");
    expect(deltaSql).toContain(
      `ALTER TABLE "ord"."orders" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'pending';`,
    );
    // The model default stays in the database (#6489): nothing drops it again.
    expect(deltaSql).not.toContain("DROP DEFAULT");
    // No hand-holding: the author wrote no backfill and got no TODO.
    expect(deltaSql).not.toContain("TODO backfill");

    // (b) It applies to the POPULATED database, and the pre-existing row comes
    // out holding the declared value.
    psql(pg, "fielddefault", deltaSql);
    expect(psql(pg, "fielddefault", `SELECT "status" FROM "ord"."orders"`)).toBe("pending");

    // (c) …and the column KEPT its default.  Compared against a schema Postgres
    // built independently from the v2 source, so this is "the two databases are
    // the same", not "the string I expected came back".
    generate(v2, "node", freshTree);
    const freshMigDir = path.join(freshTree, "d", "migrations");
    const freshInitial = contextEntries(freshMigDir).find((f) => f.endsWith(".sql"));
    if (!freshInitial) throw new Error(`no initial migration emitted under ${freshMigDir}`);
    const freshSql = fs
      .readFileSync(path.join(freshMigDir, freshInitial), "utf8")
      .replaceAll(`"ord"`, `"ord_fresh"`);
    psql(pg, "fielddefault", freshSql);
    // Ordered by NAME, not ordinal: `ALTER TABLE … ADD COLUMN` appends, so a
    // migrated table carries a later-added column last while a fresh CREATE
    // TABLE places it in declaration order.  That is true of every column any
    // migration has ever added and is not something a default can change — so
    // comparing physical position would assert a property no migration holds.
    // What D-3 claims is that each column is the SAME column: type,
    // nullability, and (the point here) default.
    const describeCols = (schema: string): string =>
      psql(
        pg,
        "fielddefault",
        `SELECT string_agg(column_name || ' ' || data_type || ' null=' || is_nullable || ` +
          `' default=' || coalesce(column_default, '<none>'), '; ' ORDER BY column_name) ` +
          `FROM information_schema.columns ` +
          `WHERE table_schema = '${schema}' AND table_name = 'orders'`,
      );
    expect(describeCols("ord")).toBe(describeCols("ord_fresh"));
    expect(describeCols("ord")).toContain("status text null=NO default='pending'::text");

    // The contract that follows from (c): a writer outside Loom that omits
    // the column (an old pod during a rolling deploy, raw SQL) takes the
    // model's own default on the migrated schema and on the fresh one alike.
    for (const [i, schema] of ["ord", "ord_fresh"].entries()) {
      const id = `4444444${i}-4444-4444-4444-444444444444`;
      psql(
        pg,
        "fielddefault",
        `INSERT INTO "${schema}"."orders" ("id", "note", "row_version") ` +
          `VALUES ('${id}', 'omitted', 1)`,
      );
      expect(
        psql(pg, "fielddefault", `SELECT "status" FROM "${schema}"."orders" WHERE "id" = '${id}'`),
      ).toBe("pending");
    }
    psql(pg, "fielddefault", `DELETE FROM "ord"."orders" WHERE "note" = 'omitted'`);

    // And a row that DOES supply it still inserts — the table is working, not
    // merely well-described.
    psql(
      pg,
      "fielddefault",
      `INSERT INTO "ord"."orders" ("id", "note", "status", "row_version") ` +
        `VALUES ('33333333-3333-3333-3333-333333333333', 'post-migration', 'shipped', 1)`,
    );
    expect(
      psql(
        pg,
        "fielddefault",
        `SELECT string_agg("note" || '=' || "status", ',' ORDER BY "note") FROM "ord"."orders"`,
      ),
    ).toBe("post-migration=shipped,seeded=pending");

    // Re-generating against the now-baked baseline emits nothing: the delta is
    // naturally inert, so the default cannot churn on every regen.
    generate(v2, "node", tree);
    expect(
      contextEntries(migDir)
        .filter((f) => f.endsWith(".sql"))
        .sort(),
    ).toEqual([initial, deltas[0]!].sort());
  } finally {
    server?.stop();
    for (const dir of [tree, freshTree]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// F-012 — the drizzle journal's ORDERING KEY, proved at runtime.
//
// The sibling gate above already boots twice against a populated database, and
// it passed throughout: its fixture is SINGLE-MODULE and non-provenanced, so the
// old positional key (`epochMillis(version) + arrayIndex`) happened to come out
// monotonic and nothing was ever renumbered.  This gate uses the two-module +
// `provenanced` fixture pair, which is the shape a real system has, and asserts
// the two things F-012 observed on a booted stack:
//
//   (1) the new migration ACTUALLY RUNS.  Its version can land in module
//       Catalog's block, below Billing's already-applied initial.  Under a
//       watermark migrator that meant the correct SQL was emitted and never
//       executed, with no error: `notes` simply did not exist.
//
//   (2) a `provenanced` model still BOOTS on its second deploy.  Its
//       `<field>_provenance` column is an ordinary column of the module's
//       Initial, so no entry re-adds it; a renumbered entry that did would exit
//       the process before it is healthy.
//
// Plus the structural invariant underneath both: an entry the database has
// already applied keeps its exact `when`, so each chain's journal and its
// rows in `<schema>.__migrations` never stop agreeing about what has run.
//
// node/Drizzle only — it is the one backend whose migrator is a watermark
// (`lastApplied.created_at < entry.when`) rather than an applied-set.
// ---------------------------------------------------------------------------

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
  /** The chain's folder under `migrations/` and its ledger's schema. */
  folder: string;
  schema: string;
}

/** Every chain's journal entries, chain by chain in `chains.json` order. */
function readJournal(appDir: string): JournalEntry[] {
  const root = path.join(appDir, "migrations");
  const { chains } = JSON.parse(fs.readFileSync(path.join(root, "chains.json"), "utf8")) as {
    chains: { folder: string; schema: string }[];
  };
  return chains.flatMap((c) =>
    (
      JSON.parse(fs.readFileSync(path.join(root, c.folder, "meta", "_journal.json"), "utf8"))
        .entries as Omit<JournalEntry, "folder" | "schema">[]
    ).map((e) => ({ ...e, folder: c.folder, schema: c.schema })),
  );
}

/** The watermark one chain recorded in its schema's ledger (rows keyed by the
 *  chain's folder). */
function chainWatermark(
  server: PgServer,
  db: string,
  e: Pick<JournalEntry, "schema" | "folder">,
): string {
  return psql(
    server,
    db,
    `SELECT max(created_at) FROM "${e.schema}".__migrations WHERE chain = '${e.folder}'`,
  );
}

export async function runJournalOrderingGate(driver: BackendDriver): Promise<void> {
  if (!driver.toolchain.check()) {
    throw new Error(
      `journal-ordering ${driver.platform}: \`${driver.toolchain.name}\` not on PATH.`,
    );
  }
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), `loom-journal-${driver.platform}-`));
  const appDir = path.join(tree, "d");
  let server: PgServer | undefined;
  const boots: BootHandle[] = [];
  const boot = async (pg: PgConn): Promise<BootHandle> => {
    driver.migrate?.(appDir, pg);
    const port = await freePort();
    const h = driver.boot(appDir, pg, port);
    boots.push(h);
    await waitForReady(h.base, h.bootLog, driver.readyTimeoutMs);
    return h;
  };

  try {
    server = await startPgServer();
    resetDatabase(server, "journal");
    const pg = connFor(server, "journal");

    // --- v1: the first deploy.  This one was always fine. ---
    generate(readFixture("journal-order-base"), driver.platform, tree);
    driver.install(appDir);
    const v1Journal = readJournal(appDir);
    // The fixture has to actually carry the two things that reach the defect,
    // or this gate silently degrades into the single-module one that already
    // passed. Asserted here rather than assumed.
    const billingInitial = v1Journal.find((e) => e.tag.endsWith("_billing_initial"));
    expect(billingInitial, `journal: ${v1Journal.map((e) => e.tag).join(", ")}`).toBeDefined();
    expect(
      fs.readFileSync(
        path.join(appDir, "migrations", billingInitial!.folder, `${billingInitial!.tag}.sql`),
        "utf8",
      ),
      "the provenanced field's lineage column ships in the context's Initial",
    ).toContain('"total_provenance"');
    expect(
      ["_catalog_initial", "_billing_initial"].filter((t) =>
        v1Journal.some((e) => e.tag.endsWith(t)),
      ),
      "fixture must span two contexts (two context-chain initial migrations)",
    ).toHaveLength(2);

    const v1 = await boot(pg);
    const id = await seedV1Product(v1.base, {});
    v1.stop();
    await settle();
    // Two context chains, two histories, each in its own context's schema, and
    // the deployable's chain in `d`.
    expect(historySchemas(server, "journal"), "the schemas holding a migration history").toEqual([
      "billing",
      "catalog",
      "d",
    ]);

    // What the database recorded as applied.  The runner writes `entry.when`
    // into its chain's rows of `<schema>.__migrations`, and compares the MAX of
    // that chain's `created_at` against every entry of the chain's journal on
    // the next boot.
    const watermarkBefore = new Map(
      [...new Map(v1Journal.map((e) => [e.folder, e])).values()].map((e) => [
        e.folder,
        chainWatermark(server!, "journal", e),
      ]),
    );
    for (const [folder, w] of watermarkBefore) {
      expect(w, `v1 recorded a migration watermark for chain ${folder}`).not.toBe("");
    }

    // --- v2: the first real evolution, against a database WITH data in it. ---
    generate(readFixture("journal-order-evolved"), driver.platform, tree);
    driver.rebuild?.(appDir);
    const v2Journal = readJournal(appDir);

    // The structural invariant: regenerating must not renumber an entry the
    // database has already applied.  This is the defect itself — every later
    // entry's `when` shifted by one, so the journal stopped agreeing with
    // the ledger.
    const before = new Map(v1Journal.map((e) => [e.tag, e.when]));
    const appliedBefore = (e: JournalEntry): string => watermarkBefore.get(e.folder) ?? "";
    for (const e of v2Journal) {
      const prior = before.get(e.tag);
      if (prior === undefined) continue; // the newly inserted delta
      expect(e.when, `\`when\` of already-applied ${e.tag} must not move`).toBe(prior);
    }
    // …and the new entry must clear the recorded watermark, or the migrator
    // skips it in silence.
    const inserted = v2Journal.filter((e) => !before.has(e.tag));
    expect(inserted.length, "exactly one new journal entry for the nullable add").toBe(1);
    expect(
      inserted[0].when,
      `inserted ${inserted[0].tag} must sort above its chain's applied watermark ${appliedBefore(inserted[0])}`,
    ).toBeGreaterThan(Number(appliedBefore(inserted[0])));

    // (2) The boot itself is the assertion: an entry re-adding the existing
    // `total_provenance` column would exit the process.
    const v2 = await boot(pg);

    // (1) The delta actually ran.  This is the exact query F-012 reported as
    // returning zero rows.
    const notes = psql(
      server,
      "journal",
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'products' AND column_name = 'notes'`,
    );
    expect(notes, "the evolved model's `notes` column must exist after the second boot").toBe(
      "notes",
    );

    // The provenanced column is there exactly once, and the seeded row survived.
    const provCols = psql(
      server,
      "journal",
      `SELECT count(*) FROM information_schema.columns
        WHERE table_name = 'invoices' AND column_name = 'total_provenance'`,
    );
    expect(provCols, "one co-located provenance column on invoices").toBe("1");
    const read = await fetch(`${v2.base}/api/products/${id}`);
    expect(read.status, `seeded row survives the evolution: ${await read.clone().text()}`).toBe(
      200,
    );
    const row = (await read.json()) as { name: string; notes: string | null };
    expect(row.name, "seeded name preserved").toBe(SEED.name);
    expect(row.notes, "the nullable add reads NULL on the pre-existing row").toBeNull();

    // The journal and the database now agree: the inserted entry's chain
    // watermark advanced to its newest entry.
    const appliedAfter = chainWatermark(server, "journal", inserted[0]);
    expect(Number(appliedAfter)).toBeGreaterThan(Number(appliedBefore(inserted[0])));
    v2.stop();
    await settle();

    // --- the newest entry is replaced after this database applied it ---
    // The runner applies by position, so the new entry would be skipped in
    // silence; it refuses to start instead.
    const app = path.join(tree, "app.ddd");
    execSync(`node ${cli} migrate remove ${app}`, { stdio: "pipe", cwd: repoRoot });
    generate(
      readFixture("journal-order-evolved").replace(/\bnotes\b/g, "remarks"),
      driver.platform,
      tree,
    );
    driver.rebuild?.(appDir);
    await expect(boot(pg)).rejects.toThrow(/has already applied another migration in the place of/);
  } finally {
    for (const b of boots) b.stop();
    server?.stop();
    try {
      fs.rmSync(tree, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

// ---------------------------------------------------------------------------
// Unique-index evolution gate (#3229) — `unique (…)` keys that the per-table
// derivation has to carry across a capability flip and across inheritance.
// One tree, one database, three generations (fixture: unique-evo-base.ddd):
//
//   v1  Account `unique (number)` is a FULL index → a duplicate is a 409.
//       TPC: Party's `unique (email)` lands on BOTH concrete tables — a
//       duplicate within one subtype is a 409, the same email in the sibling
//       table is allowed (the documented `loom.unique-tpc-not-hierarchy-wide`
//       limit).  TPH: Machine's `unique (serial)` is ONE index on the shared
//       table — a duplicate through either CONCRETE's route is a 409 (it was a
//       500: the concrete's write surface did not know the key existed).
//       TPH, the CONCRETE's own key: Lathe's `unique (model)` lands on the
//       shared table as `machines_lathe_model_uq … WHERE kind = 'Lathe'` (it
//       reached no index at all).  A duplicate Lathe model is a 409; a Press
//       — which shares the `model` column but declared no key — may reuse a
//       Lathe's model (201): the key constrains exactly the rows it was
//       declared on.
//   v2  Account gains `softDeletable` → the migration REBUILDS the index as the
//       partial `WHERE is_deleted = false` (it used to keep the full one, the
//       diff pairing indexes by name only).  A soft-deleted row's key can be
//       reused (201); a live duplicate is still a 409.
//       The generation carries NO backfill block and NO flag: the capability's
//       `is_deleted NOT NULL` is added WITH `DEFAULT false` (then the default
//       is dropped), so the populated table migrates and the v1 row still
//       reads 200, flagged `false`.  (It used to refuse without
//       `--allow-destructive`.)
//       DELETE semantics: `crud`'s `DELETE /{id}` on the softDeletable
//       aggregate stays a HARD delete — documented (`loom.crud-hard-delete`
//       advises), so the row is physically gone, not flagged.
//   v3  Account drops `softDeletable` again → the index is rebuilt FULL.  That
//       tightens over rows that now collide, so the generation carries the
//       `sql before` dedupe `loom.migration-unique-on-existing-table` asks for;
//       the migration applies and a duplicate is a 409 again.
// ---------------------------------------------------------------------------

const ACCOUNT_V1 = "aggregate Account is optimisticallyConcurrent, has crud {";

/** Remove one column from the recorded baseline under `tree` — the head
 *  migration-chain entry whose schema has `table` — the "this database
 *  predates the column" half of a catch-up scenario (the other half is
 *  dropping it from the database itself). */
function dropBaselineColumn(tree: string, table: string, column: string): void {
  const entries = chainEntries(tree);
  type Entry = { schema: { tables?: { name: string; columns?: { name: string }[] }[] } };
  for (const p of [...entries].reverse()) {
    const f = path.basename(p);
    const entry = JSON.parse(fs.readFileSync(p, "utf8")) as Entry;
    const t = entry.schema.tables?.find((x) => x.name === table);
    if (!t?.columns) continue;
    const before = t.columns.length;
    t.columns = t.columns.filter((c) => c.name !== column);
    if (before - t.columns.length !== 1) {
      throw new Error(`expected one ${table}.${column} in the head entry ${f}`);
    }
    fs.writeFileSync(p, JSON.stringify(entry, null, 2));
    return;
  }
  throw new Error(`no recorded migration has table ${table}`);
}
const ACCOUNT_SOFT = "aggregate Account is optimisticallyConcurrent, softDeletable, has crud {";

export async function runUniqueIndexEvolutionGate(driver: BackendDriver): Promise<void> {
  if (!driver.toolchain.check()) {
    throw new Error(
      `unique-index evolution ${driver.platform}: \`${driver.toolchain.name}\` not on PATH.`,
    );
  }
  const v1Src = readFixture("unique-evo-base");
  expect(v1Src, "fixture carries the v1 Account header").toContain(ACCOUNT_V1);
  // No `migration { Account.isDeleted = false }` block: the capability's own
  // column backfills itself.
  const v2Src = v1Src.replace(ACCOUNT_V1, ACCOUNT_SOFT);
  const v3Src = `${v1Src}
migration "harden" { sql before "DELETE FROM ledger.accounts WHERE is_deleted = true" }
`;

  const tree = fs.mkdtempSync(path.join(os.tmpdir(), `loom-uqevo-${driver.platform}-`));
  const appDir = path.join(tree, "d");
  let server: PgServer | undefined;
  const boots: BootHandle[] = [];
  const boot = async (pg: PgConn): Promise<BootHandle> => {
    driver.migrate?.(appDir, pg);
    const port = await freePort();
    const h = driver.boot(appDir, pg, port);
    boots.push(h);
    await waitForReady(h.base, h.bootLog, driver.readyTimeoutMs);
    return h;
  };
  const postFor = async (
    base: string,
    resource: string,
    body: object,
  ): Promise<{ status: number; id?: string }> => {
    const r = await fetch(`${base}/api/${resource}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    let id: string | undefined;
    try {
      id = (JSON.parse(text) as { id?: string }).id;
    } catch {
      /* a problem body or an empty one */
    }
    return { status: r.status, id };
  };
  const post = async (base: string, resource: string, body: object): Promise<number> =>
    (await postFor(base, resource, body)).status;
  const DB = "uniqevo";
  const indexDef = (s: PgServer, name: string): string =>
    psql(s, DB, `SELECT indexdef FROM pg_indexes WHERE indexname = '${name}'`);

  try {
    server = await startPgServer();
    resetDatabase(server, DB);
    const pg = connFor(server, DB);

    // --- v1 ---------------------------------------------------------------
    generate(v1Src, driver.platform, tree);
    driver.install(appDir);
    const v1 = await boot(pg);
    expect(indexDef(server, "accounts_number_uq"), "v1: full unique").toMatch(/\(number\)$/);
    const alice = await postFor(v1.base, "accounts", { number: "ACC-1", owner: "alice" });
    expect(alice.status).toBe(201);
    expect(alice.id, "v1: the create answers the new row's id").toBeTruthy();
    expect(await post(v1.base, "accounts", { number: "ACC-1", owner: "bob" }), "v1 dup").toBe(409);

    // TPC: a per-concrete index on each table, none for the abstract base.
    expect(indexDef(server, "customers_email_uq"), "TPC: customers index").toMatch(/\(email\)/);
    expect(indexDef(server, "suppliers_email_uq"), "TPC: suppliers index").toMatch(/\(email\)/);
    expect(indexDef(server, "parties_email_uq"), "TPC: the base owns no table").toBe("");
    const party = { name: "Acme", email: "a@x.com" };
    expect(await post(v1.base, "customers", { ...party, creditLimit: 10 })).toBe(201);
    expect(
      await post(v1.base, "customers", { ...party, creditLimit: 20 }),
      "TPC: duplicate within Customer",
    ).toBe(409);
    expect(
      await post(v1.base, "suppliers", { ...party, rating: 3 }),
      "TPC: the sibling table may share the email (not hierarchy-wide)",
    ).toBe(201);
    expect(
      await post(v1.base, "suppliers", { ...party, rating: 4 }),
      "TPC: duplicate within Supplier",
    ).toBe(409);

    // TPH: one index on the shared table, mapped to 409 on every concrete route.
    expect(indexDef(server, "machines_serial_uq"), "TPH: shared-table index").toMatch(/\(serial\)/);
    const lathe = await postFor(v1.base, "lathes", { serial: "S-1", spindles: 2, model: "L-1" });
    expect(lathe.status).toBe(201);
    expect(
      await post(v1.base, "lathes", { serial: "S-1", spindles: 3, model: "L-2" }),
      "TPH: duplicate through the same concrete",
    ).toBe(409);
    expect(
      await post(v1.base, "presses", { serial: "S-1", tonnage: 50, model: "P-1" }),
      "TPH: duplicate through a sibling concrete (one table, hierarchy-wide)",
    ).toBe(409);

    // TPH, the CONCRETE's own key: Lathe `unique (model)`.  Written first, so a
    // missing index shows up as the 201 it used to answer.
    expect(
      await post(v1.base, "lathes", { serial: "S-2", spindles: 1, model: "L-1" }),
      "TPH concrete key: a duplicate Lathe model",
    ).toBe(409);
    expect(
      await post(v1.base, "presses", { serial: "S-3", tonnage: 10, model: "L-1" }),
      "TPH concrete key: a Press shares the model column, not Lathe's key",
    ).toBe(201);
    expect(
      indexDef(server, "machines_lathe_model_uq"),
      "TPH concrete key: partial on kind",
    ).toMatch(/\(model\) WHERE \(kind = 'Lathe'::text\)$/);
    v1.stop();
    await settle();

    // --- between v1 and v2: a POPULATED TPH table with no version counter --
    // An aggregate that gains `optimisticallyConcurrent` has a populated TPH
    // shared table with no `row_version` column, and the next generation must
    // add it.  Recreate exactly that state, the way the
    // money-bounds catch-up gate recreates a pre-#2575 one: drop the column
    // from the database AND from the committed baseline snapshot.  The v2
    // diff then adds `version` to a table holding rows.  It applies with no
    // flag, and the column must end `NOT NULL DEFAULT 1` like every other
    // versioned table.  The TPH shared table used to miss that default (the
    // add then went through the field-default backfill path, which drops the
    // default again), so a migrated TPH table disagreed with a plain one.
    psql(server, DB, `ALTER TABLE ledger.machines DROP COLUMN row_version`);
    dropBaselineColumn(tree, "machines", "row_version");

    // --- v2: + softDeletable → partial ------------------------------------
    generate(v2Src, driver.platform, tree);
    driver.rebuild?.(appDir);
    const v2 = await boot(pg);
    // `row_version` added to the populated TPH table: applied with no flag,
    // every pre-existing row seeded at version 1, and the row still reads 200.
    expect(
      psql(
        server,
        DB,
        `SELECT coalesce(column_default, '<none>') || ' ' || is_nullable FROM information_schema.columns
          WHERE table_schema = 'ledger' AND table_name = 'machines' AND column_name = 'row_version'`,
      ),
      "v2: the TPH shared table's version column is NOT NULL DEFAULT 1",
    ).toBe("1 NO");
    expect(
      psql(server, DB, `SELECT string_agg(DISTINCT row_version::text, ',') FROM ledger.machines`),
      "v2: every pre-existing TPH row is at version 1",
    ).toBe("1");
    const latheRead = await fetch(`${v2.base}/api/lathes/${lathe.id}`);
    expect(latheRead.status, `v2: the v1 Lathe survives: ${await latheRead.clone().text()}`).toBe(
      200,
    );
    await latheRead.text();
    expect(indexDef(server, "accounts_number_uq"), "v2: rebuilt partial").toMatch(
      /WHERE \(?is_deleted = false\)?$/,
    );
    // The capability column backfilled itself: the v1 row is still readable
    // (the `!isDeleted` read filter admits it) and holds `false`, the default
    // the capability declares, which a fresh CREATE gives the column too.
    const aliceRead = await fetch(`${v2.base}/api/accounts/${alice.id}`);
    expect(aliceRead.status, `v2: the v1 row survives: ${await aliceRead.clone().text()}`).toBe(
      200,
    );
    expect(((await aliceRead.json()) as { owner: string }).owner).toBe("alice");
    expect(
      psql(server, DB, `SELECT is_deleted FROM ledger.accounts WHERE number = 'ACC-1'`),
      "v2: the existing row is backfilled not-deleted",
    ).toBe("f");
    expect(
      psql(
        server,
        DB,
        `SELECT coalesce(column_default, '<none>') || ' ' || is_nullable FROM information_schema.columns
          WHERE table_name = 'accounts' AND column_name = 'is_deleted'`,
      ),
      "v2: is_deleted ends NOT NULL with its declared default",
    ).toBe("false NO");

    // crud's DELETE on a softDeletable aggregate: a HARD delete (documented).
    const doomed = await postFor(v2.base, "accounts", { number: "ACC-DEL", owner: "zed" });
    expect(doomed.status).toBe(201);
    const del = await fetch(`${v2.base}/api/accounts/${doomed.id}`, { method: "DELETE" });
    await del.text();
    expect(del.status, "v2: crud DELETE answers 204").toBe(204);
    expect(
      psql(server, DB, `SELECT count(*) FROM ledger.accounts WHERE number = 'ACC-DEL'`),
      "v2: crud DELETE removed the row (hard delete), it did not flag it",
    ).toBe("0");

    // Soft-delete alice's row the way the capability does (flag, not DELETE).
    psql(server, DB, `UPDATE ledger.accounts SET is_deleted = true WHERE number = 'ACC-1'`);
    expect(
      await post(v2.base, "accounts", { number: "ACC-1", owner: "carol" }),
      "v2: a live row reuses a soft-deleted row's key",
    ).toBe(201);
    expect(
      await post(v2.base, "accounts", { number: "ACC-1", owner: "dave" }),
      "v2: a duplicate of a LIVE row is still refused",
    ).toBe(409);
    expect(
      psql(server, DB, `SELECT count(*) FROM ledger.accounts WHERE number = 'ACC-1'`),
      "v2: the soft-deleted row and the live one coexist",
    ).toBe("2");
    v2.stop();
    await settle();

    // --- v3: − softDeletable → full again (dedupe first) --------------------
    generate(v3Src, driver.platform, tree, { allowDestructive: true });
    driver.rebuild?.(appDir);
    const v3 = await boot(pg);
    expect(indexDef(server, "accounts_number_uq"), "v3: rebuilt full").toMatch(/\(number\)$/);
    expect(
      psql(server, DB, `SELECT owner FROM ledger.accounts WHERE number = 'ACC-1'`),
      "v3: the `sql before` dedupe removed the soft-deleted row ahead of the index",
    ).toBe("carol");
    expect(
      await post(v3.base, "accounts", { number: "ACC-1", owner: "erin" }),
      "v3: duplicate refused by the full index",
    ).toBe(409);
    v3.stop();
  } finally {
    for (const b of boots) b.stop();
    server?.stop();
    try {
      fs.rmSync(tree, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

// ---------------------------------------------------------------------------
// Cross-context move gate — a table step `A.Note -> B.Note` keeps the rows.
//
// move-base.ddd holds a relational `Note` (with contained `Line` parts) and an
// event-sourced `Ledger` in context `A` of module Notes; move-evolved.ddd moves
// both into context `B` of a NEW module, Archive, through one migration block.
// Without the block that is a drop of every `a.*` table and a create of the
// `b.*` ones; with it the Archive module's first generation moves them
// (`ALTER TABLE … SET SCHEMA`, the event log renamed `a_events → b_events`) and
// the Notes module's generation only records the hand-off.
//
// Seeds a row in each table under v1, applies the v2 chain on top, and proves:
//   (a) the seeded rows come out of the `b.*` tables, and nothing is left in
//       `a` but the untouched `keeps`;
//   (b) the migrated schema is the one a fresh create of v2 builds.
//
// Deliberately does NOT boot the backend — the move is DDL, so applying the
// migrations and reading the tables back with psql is a complete proof.  With
// no driver it applies the shared SQL the node backend emits (the one renderer
// node, python, java and dotnet share) with psql.  With a driver that migrates
// out of band (Ecto), the driver applies its own migration files, so the
// backend-specific renderer is what gets proven.
// ---------------------------------------------------------------------------

/** Where a platform writes its migration files, and their extension. */
const MIGRATION_FILES: Readonly<Record<string, { dir: string[]; ext: string }>> = {
  node: { dir: ["migrations"], ext: ".sql" },
  elixir: { dir: ["priv", "repo", "migrations"], ext: ".exs" },
};

/**
 * INSERT one row, also filling every NOT NULL column the table has with no
 * default that the caller did not name (Ecto's `inserted_at`/`updated_at`)
 * with `now()` — those are the only such columns the move fixtures carry, so
 * the seed stays one statement per table on every backend.
 */
function insertRow(
  s: PgServer,
  db: string,
  schema: string,
  table: string,
  values: Record<string, string>,
): void {
  const extra = psql(
    s,
    db,
    `SELECT string_agg(column_name, ',') FROM information_schema.columns
      WHERE table_schema = '${schema}' AND table_name = '${table}'
        AND is_nullable = 'NO' AND column_default IS NULL
        AND data_type LIKE 'timestamp%'`,
  )
    .split(",")
    .filter((c) => c && !(c in values));
  const cols = [...Object.keys(values), ...extra].map((c) => `"${c}"`).join(", ");
  const vals = [...Object.values(values).map((v) => `'${v}'`), ...extra.map(() => "now()")].join(
    ", ",
  );
  psql(s, db, `INSERT INTO "${schema}"."${table}" (${cols}) VALUES (${vals})`);
}

export async function runCrossContextMoveGate(
  driver?: BackendDriver,
  /** The v2 fixture: `move-evolved` (source A declared first) or
   *  `move-evolved-target-first` (target B declared first). */
  evolvedFixture: "move-evolved" | "move-evolved-target-first" = "move-evolved",
): Promise<void> {
  if (driver && !driver.toolchain.check()) {
    throw new Error(
      `cross-context move ${driver.platform}: \`${driver.toolchain.name}\` not on PATH.`,
    );
  }
  const platform = driver?.platform ?? "node";
  const layout = MIGRATION_FILES[platform];
  if (!layout) throw new Error(`cross-context move: no migration layout for ${platform}`);
  const v1 = readFixture("move-base");
  const v2 = readFixture(evolvedFixture);
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), `loom-mev-move-${platform}-`));
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), `loom-mev-move-${platform}-fresh-`));
  let server: PgServer | undefined;
  const appDir = (root: string) => path.join(root, "d");
  const migDir = (root: string) => path.join(appDir(root), ...layout.dir);
  // Every chain folder's files, as paths relative to the migrations root, in
  // the order the shipped runner applies them: chain by chain in the order
  // `chains.json` lists (node), else the deployable's chain then the context
  // chains by name; each chain's files in file order.
  const migFiles = (root: string) => {
    const manifest = path.join(migDir(root), "chains.json");
    const order: string[] = fs.existsSync(manifest)
      ? (
          JSON.parse(fs.readFileSync(manifest, "utf8")) as { chains: { folder: string }[] }
        ).chains.map((c) => c.folder.split("/").join(path.sep))
      : [];
    const rank = (f: string) => {
      const folder = f.split(path.sep).slice(0, 2).join(path.sep);
      const at = order.indexOf(folder);
      return at >= 0 ? at : order.length + (f.startsWith(`deployables${path.sep}`) ? 0 : 1);
    };
    return (fs.readdirSync(migDir(root), { recursive: true }) as string[])
      .filter((f) => f.endsWith(layout.ext) && f.split(path.sep).length === 3)
      .sort((x, y) => rank(x) - rank(y) || (x < y ? -1 : x > y ? 1 : 0));
  };
  // Apply the migrations `files` adds to the chain on `root`: the driver's own
  // out-of-band migrate when it has one, else the SQL files one by one.
  const apply = (root: string, db: string, files: string[]) => {
    if (driver?.migrate) {
      driver.migrate(appDir(root), connFor(server!, db));
      return;
    }
    for (const f of files) psql(server!, db, fs.readFileSync(path.join(migDir(root), f), "utf8"));
  };
  try {
    generate(v1, platform, tree);
    driver?.install(appDir(tree));
    const v1Files = migFiles(tree);
    server = await startPgServer();
    resetDatabase(server, "move");
    apply(tree, "move", v1Files);

    const noteId = "11111111-1111-1111-1111-111111111111";
    insertRow(server, "move", "a", "notes", { id: noteId, text: "kept", row_version: "1" });
    insertRow(server, "move", "a", "lines", {
      id: "22222222-2222-2222-2222-222222222222",
      note_id: noteId,
      sku: "SKU-1",
    });
    insertRow(server, "move", "a", "a_events", {
      stream_type: "Ledger",
      stream_id: "L-1",
      version: "1",
      type: "Charged",
      data: '{"amount": 5}',
    });

    // v2 records with NO --allow-destructive: the declared move is not
    // destructive.
    generate(v2, platform, tree);
    driver?.rebuild?.(appDir(tree));
    const deltas = migFiles(tree).filter((f) => !v1Files.includes(f));
    if (deltas.length === 0) throw new Error(`no v2 migration emitted under ${migDir(tree)}`);
    // Ecto spells the SQL inside escaped Elixir strings; unescape the quotes
    // so one expectation reads both renderers.
    const all = deltas
      .map((f) => fs.readFileSync(path.join(migDir(tree), f), "utf8"))
      .join("\n")
      .replaceAll('\\"', '"');
    expect(all).not.toMatch(/drop table/i);
    expect(all).toContain(`ALTER TABLE "a"."notes" SET SCHEMA "b"`);
    apply(tree, "move", deltas);

    // (a) The rows survived the move.
    expect(psql(server, "move", `SELECT "text" FROM "b"."notes" WHERE "id" = '${noteId}'`)).toBe(
      "kept",
    );
    expect(
      psql(server, "move", `SELECT "sku" FROM "b"."lines" WHERE "note_id" = '${noteId}'`),
    ).toBe("SKU-1");
    expect(
      psql(server, "move", `SELECT "stream_type" || '/' || "stream_id" FROM "b"."b_events"`),
    ).toBe("Ledger/L-1");
    expect(
      psql(
        server,
        "move",
        // The source context's tables, its migration history aside: each
        // chain keeps that in its own schema.
        `SELECT string_agg(table_name, ',' ORDER BY table_name) FROM information_schema.tables WHERE table_schema = 'a' AND lower(table_name) NOT IN (${TRACKING_TABLES.map((t) => `'${t}'`).join(", ")})`,
      ),
    ).toBe("keeps");
    // The moved log still assigns its cursor — the sequence moved with it.
    insertRow(server, "move", "b", "b_events", {
      stream_type: "Ledger",
      stream_id: "L-1",
      version: "2",
      type: "Charged",
      data: '{"amount": 1}',
    });

    // (b) The recorded chain replays on a FRESH database, chain by chain in the
    // runner's order — the move's target chain after the source chain that
    // creates the moved tables, whichever is declared first — and builds the
    // schema the migrated database has.
    resetDatabase(server, "movereplay");
    apply(tree, "movereplay", migFiles(tree));
    assertSchemaEquivalent(
      fingerprintSchema(server, "move"),
      fingerprintSchema(server, "movereplay"),
    );

    // (c) The chain built the schema a fresh create of v2 builds.
    generate(v2, platform, fresh);
    driver?.install(appDir(fresh));
    resetDatabase(server, "movefresh");
    apply(fresh, "movefresh", migFiles(fresh));
    assertSchemaEquivalent(
      fingerprintSchema(server, "move"),
      fingerprintSchema(server, "movefresh"),
    );
  } finally {
    server?.stop();
    for (const dir of [tree, fresh]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Shared-database gate — two deployables migrating ONE database.
//
// Each node deployable keeps its system tables and its migration ledger in a
// schema named after it (`systemTablesOf`, docs/migrations.md → "System
// tables"), and every ledger row names its chain.  So two deployables pointed
// at one database each apply ALL of their own migrations, whichever booted
// first and whatever its migrations are dated — the runner once kept one
// `public` ledger with one watermark, and the second deployable skipped every
// migration dated before the first one's newest.  The fixture also names a
// deployable like the context it hosts, so its deployable chain and its context
// chain share one schema's ledger.
//
// node only: the frozen backends keep their framework ledgers in `public`.
// ---------------------------------------------------------------------------

export async function runSharedDatabaseGate(driver: BackendDriver): Promise<void> {
  if (!driver.toolchain.check()) {
    throw new Error(`shared-db ${driver.platform}: \`${driver.toolchain.name}\` not on PATH.`);
  }
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), `loom-shared-db-${driver.platform}-`));
  const apps = { catalog: path.join(tree, "catalog-svc"), billing: path.join(tree, "billing") };
  let server: PgServer | undefined;
  const boots: BootHandle[] = [];
  const boot = async (appDir: string, pg: PgConn): Promise<BootHandle> => {
    driver.migrate?.(appDir, pg);
    const h = driver.boot(appDir, pg, await freePort());
    boots.push(h);
    await waitForReady(h.base, h.bootLog, driver.readyTimeoutMs);
    return h;
  };
  const create = async (base: string, route: string, body: object): Promise<void> => {
    const r = await fetch(`${base}/api/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(r.status, `create ${route}: ${await r.clone().text()}`).toBe(201);
  };

  try {
    server = await startPgServer();
    resetDatabase(server, "shared");
    const pg = connFor(server, "shared");
    generate(readFixture("shared-db"), driver.platform, tree);
    driver.install(apps.catalog);
    driver.install(apps.billing);

    // The second deployable's chains are dated after the first's: the order
    // that hid the first deployable's migrations behind one shared watermark.
    const catalog = await boot(apps.catalog, pg);
    const billing = await boot(apps.billing, pg);
    await create(catalog.base, "products", { name: "lamp" });
    await create(billing.base, "invoices", { ref: "INV-1" });

    const rows = (sql: string): string[] => {
      const out = psql(server!, "shared", sql);
      return out === "" ? [] : out.split("\n");
    };
    // Every system table sits in its own deployable's schema.
    expect(
      rows(
        "SELECT table_schema || '.' || table_name FROM information_schema.tables " +
          "WHERE table_name LIKE '\\_\\_%' ORDER BY 1",
      ),
      "system tables, by schema",
    ).toEqual([
      "billing.__idempotency_key",
      "billing.__migrations",
      "billing.__outbox",
      "catalog.__migrations",
      "catalog_svc.__idempotency_key",
      "catalog_svc.__migrations",
      "catalog_svc.__outbox",
    ]);
    // Each chain recorded its own rows, the two sharing `billing.__migrations`
    // told apart by chain.
    expect(
      rows(
        "SELECT chain || ':' || count(*) FROM billing.__migrations GROUP BY chain ORDER BY chain",
      ),
      "billing.__migrations rows per chain",
    ).toEqual(["contexts/Billing:1", "deployables/billing:1"]);
    expect(
      rows("SELECT chain FROM catalog_svc.__migrations"),
      "the deployable chain's own ledger",
    ).toEqual(["deployables/catalogSvc"]);

    // A second boot of each applies nothing and serves the rows it wrote.
    for (const b of [catalog, billing]) b.stop();
    await settle();
    const catalog2 = await boot(apps.catalog, pg);
    const billing2 = await boot(apps.billing, pg);
    expect(rows("SELECT count(*) FROM billing.__migrations"), "nothing re-applied").toEqual(["2"]);
    const listed = async (base: string, route: string): Promise<number> => {
      const r = await fetch(`${base}/api/${route}`);
      expect(r.status, `list ${route}`).toBe(200);
      const body = (await r.json()) as unknown[] | { items: unknown[] };
      return (Array.isArray(body) ? body : body.items).length;
    };
    expect(await listed(catalog2.base, "products"), "catalog rows survive").toBe(1);
    expect(await listed(billing2.base, "invoices"), "billing rows survive").toBe(1);
  } finally {
    for (const b of boots) b.stop();
    server?.stop();
  }
}

/** A logged event outlives the release that wrote it: release 2 adds an
 *  optional and a defaulted field to `Deposited`, and the deposit release 1
 *  appended replays with the field's default.  The same chain refuses a retype
 *  of a stored field. */
export async function runStoredEventEvolutionGate(
  driver: BackendDriver,
): Promise<{ replayed: unknown }> {
  const v1 = readFixture("stored-event-base");
  const v2 = readFixture("stored-event-evolved");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-stored-event-"));
  let server: PgServer | undefined;
  let app: BootHandle | undefined;
  try {
    generate(v1, driver.platform, tree);
    const appDir = path.join(tree, "d");
    driver.install(appDir);
    const pg = await startPgServer();
    server = pg;
    resetDatabase(pg, "storedevent");
    const conn: PgConn = { ...pg, db: "storedevent" };
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const boot = async () => {
      const h = driver.boot(appDir, conn, port);
      app = h;
      await waitForReady(h.base, h.bootLog, driver.readyTimeoutMs);
    };
    const call = async (method: string, url: string, body?: unknown): Promise<unknown> => {
      const r = await fetch(`${base}${url}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      expect(r.ok, `${method} ${url}: ${r.status} ${text}`).toBe(true);
      return text === "" ? undefined : JSON.parse(text);
    };

    await boot();
    const { id } = (await call("POST", "/api/accounts", { owner: "alice" })) as { id: string };
    await call("POST", `/api/accounts/${id}/deposit`, { amount: 100 });
    await app?.stop();

    // The added fields are compatible: recorded with no flag.
    generate(v2, driver.platform, tree);
    await boot();
    const replayed = await call("GET", `/api/accounts/${id}`);
    await call("POST", `/api/accounts/${id}/deposit`, { amount: 5 });
    expect(await call("GET", `/api/accounts/${id}`)).toMatchObject({
      balance: 105,
      lastChannel: "web",
      lastNote: "counter",
    });

    // A retype of a logged field is refused by the same chain.
    // The balance it adds up to is folded, not stored, and widens with it.
    const widened = v2.replace("balance: int", "balance: decimal");
    expect(widened).not.toBe(v2);
    const retyped = widened.replace("amount: int, note", "amount: decimal, note");
    expect(retyped).not.toBe(widened);
    expect(() => generate(retyped, driver.platform, tree)).toThrow(/loom\.migration-stored-event/);
    return { replayed };
  } finally {
    await app?.stop();
    server?.stop();
    fs.rmSync(tree, { recursive: true, force: true });
  }
}

/** A folded projection added in release 2 serves the rows release 1 stored:
 *  the fill step copies them.  Without the step `migrate add` refuses. */
export async function runProjectionFillEvolutionGate(
  driver: BackendDriver,
): Promise<{ board: unknown; started: unknown; computed: unknown; large: string }> {
  const v1 = readFixture("projection-fill-base");
  const v2 = readFixture("projection-fill-evolved");
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-projection-fill-"));
  let server: PgServer | undefined;
  let app: BootHandle | undefined;
  try {
    generate(v1, driver.platform, tree);
    const appDir = path.join(tree, "d");
    driver.install(appDir);
    const pg = await startPgServer();
    server = pg;
    resetDatabase(pg, "projectionfill");
    const conn: PgConn = { ...pg, db: "projectionfill" };
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const boot = async () => {
      const h = driver.boot(appDir, conn, port);
      app = h;
      await waitForReady(h.base, h.bootLog, driver.readyTimeoutMs);
    };
    const create = async (total: number): Promise<string> => {
      const r = await fetch(`${base}/api/orders`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ total }),
      });
      expect(r.status, `seed order: ${await r.clone().text()}`).toBe(201);
      return ((await r.json()) as { id: string }).id;
    };

    await boot();
    const large = await create(100);
    await create(0);
    await app?.stop();

    const unfilled = v2.replace(/migration "add-board" \{[^}]*\}\n/, "");
    expect(unfilled).not.toBe(v2);
    expect(() => generate(unfilled, driver.platform, tree)).toThrow(
      /folded projection 'OrderBoard' is new/,
    );

    generate(v2, driver.platform, tree);
    await boot();
    const read = async (): Promise<unknown> => {
      const r = await fetch(`${base}/api/projections/order_board`);
      expect(r.status, `board: ${await r.clone().text()}`).toBe(200);
      return listedRows(await r.json());
    };
    const board = await read();
    await app?.stop();

    // Release 3 adds a field to the read model, with no fill for it: the row
    // already there starts where a new row starts.
    const v3 = unfilled.replace("note: string?", "note: string?\n        seen: int");
    expect(v3).not.toBe(unfilled);
    generate(v3, driver.platform, tree);
    await boot();
    const started = await read();
    await app?.stop();

    // Release 4 adds another, computed from the stored order.
    const v4 = v2
      .replace("note: string?", "note: string?\n        seen: int\n        doubled: int")
      .replace("note = null", "note = null, seen = 1, doubled = o.total * 2");
    expect(v4).toContain("doubled = o.total * 2");
    generate(v4, driver.platform, tree);
    await boot();
    return { board, started, computed: await read(), large };
  } finally {
    await app?.stop();
    server?.stop();
    fs.rmSync(tree, { recursive: true, force: true });
  }
}
