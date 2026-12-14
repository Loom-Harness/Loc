import { describe, expect, it } from "vitest";

import { emitTypescriptMigrations as emitMigrations } from "../../../src/generator/typescript/emit/migrations.js";
import { systemTablesOf } from "../../../src/ir/plan/system-tables.js";
import type { MigrationsIR, SchemaSnapshot } from "../../../src/ir/types/migrations-ir.js";

const TABLES = systemTablesOf({ name: "api", platform: "node" });
const emitTypescriptMigrations = (
  migrations: MigrationsIR[],
  out: Map<string, string>,
  persistence?: "drizzle" | "mikroorm",
  sys?: Parameters<typeof emitMigrations>[4],
): void => emitMigrations(migrations, out, TABLES, persistence, sys);

// ---------------------------------------------------------------------------
// TS/Hono migrations emitter — emits Drizzle-format `<tag>.sql` files with
// `--> statement-breakpoint` separators, one folder per migration chain with
// its own `meta/_journal.json` (the format Drizzle's journal reader,
// `drizzle-orm/migrator`, consumes), plus `chains.json` naming the folders in
// apply order and each chain's ledger schema.
// ---------------------------------------------------------------------------

function snap(): SchemaSnapshot {
  return { schemaVersion: 1, tables: [] };
}

function ir(
  steps: MigrationsIR["steps"],
  opts: { version?: string; name?: string; module?: string; chain?: MigrationsIR["chain"] } = {},
): MigrationsIR {
  return {
    chain: opts.chain ?? "context",
    module: opts.module ?? "Sales",
    storageName: "",
    baseline: snap(),
    next: snap(),
    steps,
    version: opts.version ?? "20260101000001",
    name: opts.name ?? "AddSomething",
  };
}

describe("typescript migrations emitter", () => {
  it("emits one .sql file per non-empty MigrationsIR with statement-breakpoint separators", () => {
    const out = new Map<string, string>();
    emitTypescriptMigrations(
      [
        ir(
          [
            {
              op: "createTable",
              table: {
                name: "orders",
                ownerModule: "Sales",
                columns: [
                  { name: "id", type: { kind: "uuid" }, nullable: false },
                  { name: "total", type: { kind: "int" }, nullable: false },
                ],
                primaryKey: ["id"],
                foreignKeys: [],
                indexes: [],
              },
            },
            { op: "dropTable", name: "legacy" },
          ],
          { version: "20260101000000", name: "Initial" },
        ),
      ],
      out,
    );
    // The file sits in its chain's folder; the tag stays module-qualified
    // ("sales"), naming the chain in the file itself.
    expect(out.has("migrations/contexts/Sales/20260101000000_sales_initial.sql")).toBe(true);
    const sql = out.get("migrations/contexts/Sales/20260101000000_sales_initial.sql")!;
    expect(sql).toMatch(/CREATE TABLE "orders" \(/);
    expect(sql).toMatch(/PRIMARY KEY \("id"\)/);
    // Drizzle splits on the sentinel — both statements need to be
    // visible as separate chunks.
    expect(sql).toContain("--> statement-breakpoint");
    expect(sql.indexOf("DROP TABLE")).toBeGreaterThan(sql.indexOf("--> statement-breakpoint"));
  });

  it("emits a Drizzle-format meta/_journal.json per chain listing its generations", () => {
    const out = new Map<string, string>();
    emitTypescriptMigrations(
      [
        ir([{ op: "dropTable", name: "w" }], { version: "20260101000000", name: "Initial" }),
        ir([{ op: "dropTable", name: "x" }], { version: "20260101000005", name: "DropX" }),
      ],
      out,
    );
    expect(out.has("migrations/contexts/Sales/meta/_journal.json")).toBe(true);
    const journal = JSON.parse(out.get("migrations/contexts/Sales/meta/_journal.json")!);
    expect(journal).toMatchObject({
      version: "7",
      dialect: "postgresql",
    });
    expect(journal.entries).toHaveLength(2);
    expect(journal.entries[0]).toMatchObject({
      idx: 0,
      tag: "20260101000000_sales_initial",
      breakpoints: true,
    });
    expect(journal.entries[1]).toMatchObject({
      idx: 1,
      tag: "20260101000005_sales_drop_x",
      breakpoints: true,
    });
    // `when` is the entry's position in chain order.
    expect(typeof journal.entries[0].when).toBe("number");
    expect(journal.entries[0].when).toBeLessThan(journal.entries[1].when);
  });

  it("skips empty-step migrations entirely (no .sql, no journal — the runner and an empty manifest)", () => {
    const out = new Map<string, string>();
    emitTypescriptMigrations(
      [
        {
          chain: "context",
          module: "Sales",
          storageName: "",
          baseline: snap(),
          next: snap(),
          steps: [],
          version: "20260101000001",
          name: "NoOp",
        },
      ],
      out,
    );
    // `host/index.ts` imports `../platform/migrate` whenever the project migrates at boot,
    // and `npm run db:migrate` runs it through `platform/migrate-cli.ts`.
    expect([...out.keys()]).toEqual([
      "platform/migrate.ts",
      "platform/migrate-cli.ts",
      "migrations/chains.json",
      "migrations/runtime-grants.json",
    ]);
    expect(JSON.parse(out.get("migrations/chains.json")!)).toEqual({ chains: [] });
  });

  it("gives each chain its own folder, journal and ledger schema, the deployable chain first", () => {
    const out = new Map<string, string>();
    emitTypescriptMigrations(
      [
        ir([{ op: "dropTable", name: "a" }], { module: "Billing", version: "20260101000000" }),
        ir([{ op: "dropTable", name: "b" }], {
          chain: "deployable",
          module: "api",
          version: "20260102000000",
        }),
        ir([{ op: "dropTable", name: "c" }], { module: "Sales", version: "20260103000000" }),
      ],
      out,
    );
    expect(JSON.parse(out.get("migrations/chains.json")!)).toEqual({
      chains: [
        { folder: "deployables/api", schema: "public" },
        { folder: "contexts/Billing", schema: "billing" },
        { folder: "contexts/Sales", schema: "sales" },
      ],
    });
    for (const folder of ["deployables/api", "contexts/Billing", "contexts/Sales"]) {
      const journal = JSON.parse(out.get(`migrations/${folder}/meta/_journal.json`)!);
      expect(journal.entries, folder).toHaveLength(1);
    }
    // The runner keeps one ledger per chain, in the chain's schema.
    expect(out.get("platform/migrate.ts")).toContain('"__migrations"');
    expect(out.get("platform/migrate.ts")).toContain("readChains(config.migrationsFolder)");
  });

  it("keeps two chains' generations apart (a folder and a journal each)", () => {
    const out = new Map<string, string>();
    // Two contexts in one deployable, each with its own "Initial".
    emitTypescriptMigrations(
      [
        ir([{ op: "dropTable", name: "a" }], {
          module: "ModuleA",
          version: "20260101000000",
          name: "Initial",
        }),
        ir([{ op: "dropTable", name: "b" }], {
          module: "ModuleB",
          version: "20260102000000",
          name: "Initial",
        }),
        ir([{ op: "dropTable", name: "c" }], { module: "ModuleA", version: "20260103000000" }),
      ],
      out,
    );
    const tags = (folder: string): string[] =>
      JSON.parse(out.get(`migrations/${folder}/meta/_journal.json`)!).entries.map(
        (e: { tag: string }) => e.tag,
      );
    expect(tags("contexts/ModuleA")).toEqual([
      "20260101000000_module_a_initial",
      "20260103000000_module_a_add_something",
    ]);
    expect(tags("contexts/ModuleB")).toEqual(["20260102000000_module_b_initial"]);
  });

  // -------------------------------------------------------------------------
  // The journal's ORDERING KEY.
  //
  // The runner is a WATERMARK per chain: it applies an entry of a chain's
  // journal only when the chain ledger's `lastApplied.created_at < entry.when`,
  // strictly.  So within a chain the key must be
  //
  //   (1) strictly increasing down the journal;
  //   (2) unchanged for an entry already applied;
  //   (3) greater, for a newly recorded entry, than for every entry already
  //       applied.
  //
  // The chain only grows at its head, with a version above every existing
  // one, so the cases below are "record one more generation".
  // -------------------------------------------------------------------------
  describe("journal ordering key", () => {
    type Gen = { module: string; version: string; name: string };
    /** Module A initial, module B initial — the state after the FIRST deploy. */
    const deployed: Gen[] = [
      { module: "ModuleA", version: "20260101000000", name: "Initial" },
      { module: "ModuleB", version: "20260102000000", name: "Initial" },
    ];
    /** …and after the first evolution: a delta recorded for module A. */
    const evolved: Gen[] = [
      ...deployed,
      { module: "ModuleA", version: "20260103000000", name: "AddNotes" },
    ];

    /** Module A's chain journal. */
    function journalFor(gens: Gen[]): { tag: string; when: number }[] {
      const out = new Map<string, string>();
      emitTypescriptMigrations(
        gens.map((g, i) => ir([{ op: "dropTable", name: `t${i}` }], g)),
        out,
      );
      return JSON.parse(out.get("migrations/contexts/ModuleA/meta/_journal.json")!).entries;
    }

    it("(1) is strictly increasing", () => {
      const whens = journalFor(evolved).map((e) => e.when);
      for (let i = 1; i < whens.length; i++) {
        expect(whens[i]).toBeGreaterThan(whens[i - 1]);
      }
    });

    it("(2) does not renumber an already-applied entry when a generation is recorded", () => {
      const before = new Map(journalFor(deployed).map((e) => [e.tag, e.when]));
      const after = new Map(journalFor(evolved).map((e) => [e.tag, e.when]));
      expect(after.get("20260101000000_module_a_initial")).toBe(
        before.get("20260101000000_module_a_initial"),
      );
    });

    it("(3) gives a newly recorded generation a `when` above every already-applied entry", () => {
      // The watermark the first deploy leaves behind is the HIGHEST `when` in
      // the journal it applied.  A new delta must clear it, or the migrator
      // silently skips it.
      const watermark = Math.max(...journalFor(deployed).map((e) => e.when));
      const inserted = journalFor(evolved).find(
        (e) => e.tag === "20260103000000_module_a_add_notes",
      );
      expect(inserted).toBeDefined();
      expect(inserted!.when).toBeGreaterThan(watermark);
    });

    it("keeps each entry on its even slot, so a recorded odd-slot watermark never hides one", () => {
      // A database may hold a `__drizzle_migrations` row at the odd slot just
      // above its newest entry (an out-of-chain migration this journal no
      // longer lists).  The next generation's even slot still clears it.
      const base = Date.UTC(2026, 0, 1, 0, 0, 0);
      const deployedWhens = journalFor(deployed).map((e) => e.when);
      expect(deployedWhens).toEqual([base + 2]);
      const oddWatermark = Math.max(...deployedWhens) + 1;
      const inserted = journalFor(evolved).find(
        (e) => e.tag === "20260103000000_module_a_add_notes",
      );
      expect(inserted!.when).toBeGreaterThan(oddWatermark);
    });
  });
});
