import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { pyFile } from "../../_helpers/python-layout.js";

// ---------------------------------------------------------------------------
// Python backend — migrations (plan S9): MigrationsIR → breakpoint-
// separated SQL files over the shared sql-pg renderer (bit-identical
// DDL with Hono/.NET) + the tracked boot-time runner (the Drizzle-
// runtime-migrator pattern; asyncpg runs one statement per chunk, so
// each breakpoint chunk is exactly one statement).  Verified live: a
// fresh Postgres migrates, re-running no-ops, repositories round-trip
// against the migrated schema-qualified UUID tables.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(
  path.resolve(here, "../../e2e/fixtures/python-build/domain.ddd"),
  "utf8",
);

async function build() {
  return generateSystemFiles(FIXTURE);
}

describe("python migrations", () => {
  it("emits the initial migration with module-qualified tag + one statement per chunk", async () => {
    const files = await build();
    const sqlPath = [...files.keys()].find((k) =>
      /api\/migrations\/.*_sales_initial\.sql$/.test(k),
    );
    expect(sqlPath, "initial migration missing").toBeTruthy();
    const sql = files.get(sqlPath!)!;
    expect(sql).toContain('CREATE TABLE "sales"."orders" (');
    expect(sql).toContain("--> statement-breakpoint");
    // Every chunk is a single statement (asyncpg constraint).
    for (const chunk of sql.split("--> statement-breakpoint")) {
      const semis = chunk.trim().match(/;/g) ?? [];
      expect(semis.length).toBeLessThanOrEqual(1);
    }
  });

  it("ships the tracked boot-time runner wired into the lifespan", async () => {
    const files = await build();
    const migrate = pyFile(files, "api/app/db/migrate.py")!;
    // One tracking table per chain, in the chain's schema, chains in manifest order.
    expect(migrate).toContain('f"CREATE TABLE IF NOT EXISTS {ledger} ("');
    expect(migrate).toContain("return f'\"{quoted}\"._migrations'");
    expect(JSON.parse(files.get("api/migrations/chains.json")!)).toEqual({
      chains: [{ folder: "contexts/Sales", schema: "sales" }],
    });
    expect(migrate).toContain("split(_BREAKPOINT)");
    expect(migrate).toContain('if __name__ == "__main__":');
    const main = pyFile(files, "api/app/main.py")!;
    expect(main).toContain("await run_migrations()");
    expect(main).toContain("lifespan=lifespan");
    const docker = files.get("api/Dockerfile")!;
    expect(docker).toContain("COPY migrations/ ./migrations/");
  });

  it("SQLAlchemy models live where the DDL puts them (schema-qualified, uuid ids)", async () => {
    const files = await build();
    const schema = pyFile(files, "api/app/db/schema.py")!;
    expect(schema).toContain('{"schema": "sales"},');
    expect(schema).toContain(
      "id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)",
    );
  });
});
