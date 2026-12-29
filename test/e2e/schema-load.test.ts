import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import { corpusSource } from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";
import {
  type PgServer,
  resetDatabase,
  startPgServer,
} from "./support/migration-evolution-harness.js";
import { nodeMigrationChains } from "./support/node-migration-chains.js";

// ---------------------------------------------------------------------------
// Schema-load gate (LOOM_SCHEMA_LOAD=1) — does the emitted DDL actually LOAD?
//
// The per-PR compile gates (`tsc --noEmit`, `mix compile`, `gradle
// testClasses`) are structurally blind to the emitted SCHEMA: it is data, not
// code, so a project whose migrations Postgres will refuse still compiles
// green on every backend.  G2 (#2316) is the proof — a user-declared
// `version: string` collided with the `versioned` capability's counter and
// emitted
//
//     CREATE TABLE "ops"."releases" ( … "version" TEXT NOT NULL DEFAULT 1, … )
//
// which Postgres rejects at CREATE TABLE.  The stack never starts.  Nothing
// caught it: five backends compiled, no sentinel was written, and the
// behavioural tiers never got far enough to boot.
//
// This is the cheapest oracle that would have: generate, then `psql -f` the
// emitted migration chain into a throwaway database.  Nothing is compiled,
// nothing is booted, no application exists — the question is only whether the
// DDL is valid SQL that Postgres will accept.
//
// SCOPE — one backend, deliberately.  `MigrationsIR` is derived ONCE in phase
// ⑨ and shared by every backend with a database, and the Postgres renderer
// (`src/generator/sql-pg.ts`) is likewise shared: node, python and java all
// emit raw `.sql` from it (only .NET's EF and Elixir's Ecto use their own
// DSLs).  So node's chain exercises the shared derivation, and running the
// other two would re-assert the same SQL at 3x the cost.  If that stops being
// true — a backend growing its own renderer — this needs revisiting, and
// `docs/migrations.md` is the place that would say so.
// ---------------------------------------------------------------------------

const ENABLED = process.env.LOOM_SCHEMA_LOAD === "1";

/** Emitted migration files for a corpus feature on node, in chain order,
 *  GROUPED BY DEPLOYABLE.
 *
 *  Each deployable gets its own database in the generated stack — that is what
 *  `db-init/00-create-databases.sql` provisions — so their chains must load
 *  into separate databases here too.  Merging them is not a stricter test, it
 *  is a wrong one: the two services of the `api-call` fixture both own an
 *  `orders` schema, and a single database makes the second chain fail with
 *  `relation "orders" already exists` on perfectly valid output. */
async function migrationChains(
  featureId: string,
): Promise<Map<string, { name: string; sql: string }[]>> {
  const source = corpusSource(featureId).replaceAll("__PLATFORM__", platformSource("node"));
  const files = await generateSystemFiles(source);
  return nodeMigrationChains(files);
}

/** Load one SQL file into `db`, surfacing Postgres's own error on failure. */
function loadSql(server: PgServer, db: string, file: string): void {
  const url = `postgres://${encodeURIComponent(server.user)}:${encodeURIComponent(server.password)}@${server.host}:${server.port}/${db}`;
  // ON_ERROR_STOP makes psql exit non-zero on the FIRST failing statement —
  // without it psql reports the error and carries on with status 0, which
  // would turn this whole gate into a no-op.
  execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-q", "-f", file], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 60_000,
  });
}

describe.skipIf(!ENABLED)("emitted migration chains load into Postgres", () => {
  let server: PgServer;
  let tmp: string;

  beforeAll(async () => {
    server = await startPgServer();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-schema-load-"));
  }, 120_000);

  afterAll(() => {
    server?.stop();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  for (const feature of CORPUS) {
    it(`${feature.id}`, async () => {
      const chains = await migrationChains(feature.id);
      // A fixture with no SQL backend emits no chain — nothing to assert,
      // and silently passing a no-op is exactly what this gate is against,
      // so say so.
      if (chains.size === 0) {
        console.log(`${feature.id}: no emitted .sql migrations — skipped`);
        return;
      }

      for (const [deployable, chain] of chains) {
        const db = `sl_${feature.id}_${deployable}`.replace(/[^a-z0-9]/gi, "_").toLowerCase();
        resetDatabase(server, db);

        for (const step of chain) {
          const file = path.join(tmp, `${db}__${step.name}`);
          fs.writeFileSync(file, step.sql);
          try {
            loadSql(server, db, file);
          } catch (e) {
            const err = e as { stderr?: Buffer; message?: string };
            expect.fail(
              `${feature.id} (${deployable}): Postgres refused '${step.name}' — the ` +
                `generated stack cannot start.\n${err.stderr?.toString() ?? err.message ?? String(e)}`,
            );
          }
        }
      }
    }, 180_000);
  }

  it("refuses a row below a tenant's row that names another tenant", async () => {
    const [chain] = [...(await migrationChains("tenant-child-rows")).values()];
    const db = "sl_child_tenant";
    resetDatabase(server, db);
    const run = (name: string, sql: string): string => {
      const file = path.join(tmp, `${db}__${name}.sql`);
      fs.writeFileSync(file, sql);
      try {
        loadSql(server, db, file);
        return "";
      } catch (e) {
        return String((e as { stderr?: string }).stderr);
      }
    };
    for (const step of chain!) expect(run(step.name, step.sql)).toBe("");
    const id = (n: number): string => `'00000000-0000-4000-8000-0000000000${n}'`;
    const [own, other, order, parcel, truck] = [id(10), id(20), id(30), id(40), id(50)];
    /** Each table below the order, as a row of `tenant`. */
    const rows: Record<string, (tenant: string) => string> = {
      order_marks: (t) =>
        `(tenant_id, order_id, ordinal, text, weight) values (${t}, ${order}, 0, 'm', 1)`,
      parcels: (t) => `(id, tenant_id, order_id, name) values (${parcel}, ${t}, ${order}, 'p')`,
      labels: (t) => `(id, tenant_id, parcel_id, text) values (${id(60)}, ${t}, ${parcel}, 'l')`,
      parcel_marks: (t) =>
        `(tenant_id, parcel_id, ordinal, text, weight) values (${t}, ${parcel}, 0, 'm', 1)`,
      order_trucks: (t) => `(tenant_id, order_id, truck_id) values (${t}, ${order}, ${truck})`,
    };
    const roots =
      `insert into depot.orders (id, code, tenant_id) values (${order}, 'o', ${own});\n` +
      `insert into depot.trucks (id, plate, tenant_id) values (${truck}, 't', ${own});`;
    expect(run("roots", roots)).toBe("");
    for (const [table, row] of Object.entries(rows)) {
      expect(run(`${table}_other`, `insert into depot.${table} ${row(other)};`), table).toMatch(
        new RegExp(`violates foreign key constraint "${table}_`),
      );
      expect(run(`${table}_none`, `insert into depot.${table} ${row("null")};`), table).toMatch(
        /null value in column "tenant_id"/,
      );
      expect(run(`${table}_own`, `insert into depot.${table} ${row(own)};`), table).toBe("");
    }
    // A stored row cannot move to another tenant either.
    expect(run("moved", `update depot.parcels set tenant_id = ${other};`)).toMatch(
      /violates foreign key constraint/,
    );
  }, 180_000);
});

// ---------------------------------------------------------------------------
// There used to be a SECOND schema writer here: `persistence: dapper`'s
// hand-rolled `DbSchema.Sql` (M-T6.42).  M-T2.17 retired it — the Dapper
// adapter now applies the SHARED migration chain (`Migrations/*.cs` over
// `MigrationsIR` / `sql-pg.ts`), the same DDL the gate above already loads into
// Postgres, so the shared renderer's guarantees (quoted identifiers among
// them) cover it and there is no separate DDL to oracle.
// ---------------------------------------------------------------------------
