import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  type BackendDriver,
  handleFor,
  type PgConn,
  runChildlessTphEvolutionGate,
  runCrossContextMoveGate,
  runFieldDefaultEvolutionGate,
  runFkToggleGate,
  runGuidBackfillEvolutionGate,
  runJournalOrderingGate,
  runMigrationEvolutionGate,
  runMoneyBoundsCatchUpGate,
  runProjectionFillEvolutionGate,
  runReshapeFkGate,
  runSharedDatabaseGate,
  runSingleChildUniqueGate,
  runStoredEventEvolutionGate,
  runUniqueIndexEvolutionGate,
  runValueCollectionEvolutionGate,
} from "./support/migration-evolution-harness.js";
import { installGeneratedProject } from "./support/npm-install.js";

// ---------------------------------------------------------------------------
// Migration-evolution gate (M-T2.13) — NODE/Hono/Drizzle backend.
//
// Two runtime checks against a real Postgres (see the harness header):
//   (1) migrate-chain schema ≡ fresh-create schema, and
//   (2) a seeded v1 row survives the derived forward migration with correct
//       values (renamed column value preserved, back-filled NOT-NULL populated,
//       nullable add NULL).
//
// The per-PR compile/first-boot tiers prove a migration EMITS and applies to a
// FRESH db; this is the only tier that proves it EVOLVES on data that already
// exists — the silent-data-loss class the M-T2.1/M-T2.2/M-T2.3 language work
// only shapes.
//
// Opt-in: LOOM_MIGRATION_E2E=1.  Needs docker (postgres sidecar) or
// LOOM_MIGRATION_PG_URL, plus host `psql` for schema introspection.
// ---------------------------------------------------------------------------

const ENABLED = process.env.LOOM_MIGRATION_E2E === "1";

const nodeDriver: BackendDriver = {
  platform: "node",
  toolchain: { name: "node", check: () => true },
  install(appDir) {
    installGeneratedProject(appDir, { timeout: 180_000 });
  },
  boot(appDir, pg: PgConn, port) {
    const url = `postgres://${pg.user}:${pg.password}@${pg.host}:${pg.port}/${pg.db}`;
    const child = spawn("npx", ["tsx", "host/index.ts"], {
      cwd: appDir,
      env: { ...process.env, DATABASE_URL: url, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    return handleFor(child, `http://127.0.0.1:${port}`).handle;
  },
  readyTimeoutMs: 90_000,
};

describe.skipIf(!ENABLED)(
  "migration-evolution gate over the generated node backend (LOOM_MIGRATION_E2E=1)",
  () => {
    it("migrate-chain ≡ fresh-create, and seeded rows survive forward-migrate", async () => {
      await runMigrationEvolutionGate(nodeDriver);
    }, 480_000);
  },
);

describe.skipIf(!ENABLED)(
  "money-bounds catch-up gate — a pre-#2575 database receives NUMERIC(19,4) through review (M-T2.14)",
  () => {
    it("diffs the bound out, refuses it without --allow-destructive, applies it with", async () => {
      await runMoneyBoundsCatchUpGate();
    }, 240_000);
  },
);

describe.skipIf(!ENABLED)(
  "value-collection evolution gate — adding a `LineVO[]` field to an aggregate already in the baseline (M-T2.15)",
  () => {
    it("emits only the child table, applies to a populated db, and leaves INSERT working", async () => {
      await runValueCollectionEvolutionGate();
    }, 240_000);
  },
);

describe.skipIf(!ENABLED)(
  "childless-TPH evolution gate — adding the first `sharedTable` subtype, then dropping the last",
  () => {
    it("adds `kind` with no flag, drops it under --allow-destructive, schema ≡ fresh at each step", async () => {
      await runChildlessTphEvolutionGate();
    }, 240_000);
  },
);

describe.skipIf(!ENABLED)(
  "cross-context move gate — `A.Note -> B.Note` into a new module keeps the rows",
  () => {
    it("moves the tables and the event log with SET SCHEMA, rows intact, schema ≡ fresh", async () => {
      await runCrossContextMoveGate();
    }, 240_000);

    it("replays on a fresh database with the target context declared before the source", async () => {
      await runCrossContextMoveGate(undefined, "move-evolved-target-first");
    }, 240_000);
  },
);

describe.skipIf(!ENABLED)(
  'field-default evolution gate — adding `status: string = "pending"` to an aggregate already in the baseline (M-T2.16)',
  () => {
    it("applies to a populated db with no flag, backfills it, and leaves NO column default", async () => {
      await runFieldDefaultEvolutionGate();
    }, 240_000);
  },
);

describe.skipIf(!ENABLED)(
  "guid backfill evolution gate — a required `guid` added to a populated table, filled by a UUID literal",
  () => {
    it("applies to a populated db with no flag and fills the existing row with the UUID", async () => {
      await runGuidBackfillEvolutionGate();
    }, 240_000);
  },
);

describe.skipIf(!ENABLED)(
  "single-child uniqueness gate — a collection containment made single gets a UNIQUE parent FK",
  () => {
    it("rebuilds the index on a populated table and refuses a second child", async () => {
      await runSingleChildUniqueGate();
    }, 240_000);
  },
);

describe.skipIf(!ENABLED)(
  "reshape FK gate — a surviving table's FK follows a reshaped table to its new shape",
  () => {
    it("re-points the FK, keeps the stored row, and accepts a row referencing the new table", async () => {
      await runReshapeFkGate();
    }, 240_000);
  },
);

describe.skipIf(!ENABLED)(
  "FK toggle gate — a reference, within a context and across two, moves between checked and `unchecked`",
  () => {
    it("drops the key keeping rows, refuses re-adding it over a dangling id, applies once clean", async () => {
      await runFkToggleGate();
    }, 240_000);
  },
);

// F-012 — the journal ORDERING KEY.  The gate above boots twice against a
// populated database too, and it never caught this: its fixture is
// single-module and non-provenanced, so the old positional key came out
// monotonic by luck.  This one uses the two-module + `provenanced` shape a real
// system has, and proves the second migration actually RUNS (rather than being
// emitted correctly and silently skipped behind the watermark) and that a
// `provenanced` model still boots instead of dying on "already exists".
describe.skipIf(!ENABLED)(
  "journal-ordering gate — a two-module, `provenanced` system survives its FIRST evolution (F-012)",
  () => {
    it("applies the inserted migration, keeps applied entries' `when` fixed, and boots", async () => {
      await runJournalOrderingGate(nodeDriver);
    }, 480_000);
  },
);

// #3229 — `unique (…)` across a softDeletable flip (full → partial → full) and
// across inheritance (a TPC base's key on each concrete table; a TPH base's key
// mapped to 409 on each concrete route).  See `runUniqueIndexEvolutionGate`.
describe.skipIf(!ENABLED)("unique-index evolution gate over the generated node backend", () => {
  it("rebuilds the index across a softDeletable flip; inherited keys enforce per table / hierarchy", async () => {
    await runUniqueIndexEvolutionGate(nodeDriver);
  }, 480_000);
});

// Two deployables on one database: each keeps its system tables and its ledger
// in its own schema, so both apply every migration of their own whichever
// boots first.  See `runSharedDatabaseGate`.
describe.skipIf(!ENABLED)("shared-database gate over the generated node backend", () => {
  it("two deployables migrate one database, each into its own schema, and re-boot clean", async () => {
    await runSharedDatabaseGate(nodeDriver);
  }, 480_000);
});

describe.skipIf(!ENABLED)(
  "stored-event evolution gate — an event logged by release 1 replays in release 2",
  () => {
    it("reads an added field as its default, and refuses a retype", async () => {
      const { replayed } = await runStoredEventEvolutionGate(nodeDriver);
      // The deposit release 1 logged, folded by release 2.
      expect(replayed).toMatchObject({ balance: 100, lastChannel: "legacy", lastNote: null });
    }, 480_000);
  },
);

describe.skipIf(!ENABLED)(
  "projection initial-fill gate — a read model added in release 2 serves release 1's rows",
  () => {
    it("fills the new projection from the rows its `where` keeps", async () => {
      const { board, started, computed, large } = await runProjectionFillEvolutionGate(nodeDriver);
      expect(board).toEqual([{ order: large, total: 100, note: null }]);
      expect(started).toEqual([{ order: large, total: 100, note: null, seen: 0 }]);
      // `seen` is release 3's column, already recorded; only `doubled` is new here.
      expect(computed).toEqual([{ order: large, total: 100, note: null, seen: 0, doubled: 200 }]);
    }, 480_000);
  },
);
