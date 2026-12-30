import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { runContainedRowsGate } from "./support/contained-rows-gate.js";
import { runContextSplitGate } from "./support/context-split-gate.js";
import { runMigrationChainGate } from "./support/migration-chain-gate.js";
import {
  type BackendDriver,
  handleFor,
  type PgConn,
  readFixtureFile,
  runChildlessTphEvolutionGate,
  runChildTenantGate,
  runCrossContextMoveGate,
  runFieldDefaultEvolutionGate,
  runFkToggleGate,
  runGuidBackfillEvolutionGate,
  runInstanceTenantGate,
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
import { RELEASE_CASES, runReleasedKeyGate } from "./support/release-keys-gate.js";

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

describe.skipIf(!ENABLED)("released-key gate — a table other contexts reference goes", () => {
  it("applies over rows and replays on a fresh database, whatever happens to the reference", async () => {
    expect(await runReleasedKeyGate(RELEASE_CASES)).toBe(RELEASE_CASES.length);
  }, 480_000);
});

describe.skipIf(!ENABLED)("context-split gate — a referenced aggregate moves out", () => {
  it("keeps every row and key, and replays on a fresh database after each release", async () => {
    expect(await runContextSplitGate()).toBe(4);
  }, 480_000);
});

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
  "contained-rows gate — the stored parts follow a changed `contains` clause",
  () => {
    it("a second clause, a rename, a second owner and a removal keep the parts the model keeps", async () => {
      await runContainedRowsGate();
    }, 480_000);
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

const ID = (n: number): string => `0000000${n}-0000-4000-8000-000000000000`;
const migration = (block: string): [string, string] => [
  "\nlanguage Domain {",
  `\nmigration ${block}\nlanguage Domain {`,
];

describe.skipIf(!ENABLED)("migration-chain gate — a model's changes over stored rows", () => {
  it("records or refuses each change, keeps the rows, and matches a fresh database", async () => {
    const held = await runMigrationChainGate(
      readFixtureFile("chain.ddd"),
      `
      INSERT INTO shop.shoppers (id, first, last, tier) VALUES ('${ID(1)}', 'Ann', 'Lee', 'gold, {a}');
      INSERT INTO shop.notes (id, shopper_id, text) VALUES ('${ID(2)}', '${ID(1)}', 'hi');
      INSERT INTO shop.note_costs (note_id, ordinal, street, city) VALUES ('${ID(2)}', 0, 's', 'c');
      INSERT INTO shop.marks (id, note_id, at) VALUES ('${ID(3)}', '${ID(2)}', 7);
      INSERT INTO shop.baskets (id, label) VALUES ('${ID(4)}', 'b');
      INSERT INTO shop.basket_friends (basket_id, shopper_id) VALUES ('${ID(4)}', '${ID(1)}');
      INSERT INTO shop.basket_stops (basket_id, ordinal, street, city) VALUES ('${ID(4)}', 0, 's', 'c');
      INSERT INTO shop.receipts (id, data) VALUES ('${ID(5)}', '{"store":"S","lines":[{"label":"L","amount":"5.0000"}]}');
      INSERT INTO shop.pays (id, kind, holder, network) VALUES ('${ID(6)}', 'Card', 'Ann', 'visa');
      INSERT INTO shop.pays (id, kind, holder, bank) VALUES ('${ID(7)}', 'Giro', 'Bob', 'abn');
      `,
      [
        {
          name: "document-default",
          edit: [
            [
              "store: string\n        contains lines",
              "store: string\n        till: int = 1\n        contains lines",
            ],
          ],
          holds: [["SELECT data->>'till', data->>'store' FROM shop.receipts", "1|S"]],
        },
        {
          name: "document-part-rename",
          edit: [["amount: money", "price: money"]],
          refused: {
            message:
              /lines\[\]\.amount: removed or renamed[\s\S]*UPDATE shop\.receipts SET data = /,
            answer: [
              migration(
                `"price" { sql "UPDATE shop.receipts SET data = data || jsonb_build_object('lines', (SELECT jsonb_agg((e.v - 'amount') || jsonb_build_object('price', e.v->'amount')) FROM jsonb_array_elements(data->'lines') AS e(v)))" }`,
              ),
            ],
          },
          holds: [["SELECT data->'lines'->0->>'price' FROM shop.receipts", "5.0000"]],
        },
        {
          name: "document-field-rename",
          edit: [
            ["store: string\n", "shop: string\n"],
            ["create(store: string)", "create(shop: string)"],
            migration('"shop" { Receipt.store -> shop }'),
          ],
          holds: [["SELECT data->>'shop', data ? 'store' FROM shop.receipts", "S|f"]],
        },
        {
          name: "subtype-required-field",
          edit: [["network: string }", "network: string  issuer: string }"]],
          refused: {
            message: /Card: shop\.pays\.issuer is required now/,
            answer: [migration('"issuer" { Card.issuer := "bank" }')],
          },
          holds: [["SELECT issuer FROM shop.pays WHERE kind = 'Card'", "bank"]],
        },
        {
          name: "subtype-rename",
          edit: [["aggregate Giro", "aggregate Transfer"]],
          refused: {
            message: /Giro: its rows in shop\.pays/,
            answer: [migration('"transfer" { Giro -> Transfer }')],
          },
          holds: [["SELECT string_agg(kind, ',' ORDER BY kind) FROM shop.pays", "Card,Transfer"]],
        },
        {
          name: "part-rename",
          edit: [
            ["notes: Note[]", "notes: Memo[]"],
            ["entity Note", "entity Memo"],
          ],
          refused: {
            message: /DROP TABLE shop\.note/,
            answer: [migration('"memo" { Shopper.Note -> Memo }')],
          },
          holds: [
            [
              "SELECT m.text, c.city, k.at FROM shop.memos m JOIN shop.memo_costs c ON c.memo_id = m.id JOIN shop.marks k ON k.memo_id = m.id",
              "hi|c|7",
            ],
          ],
        },
        {
          name: "list-renames",
          edit: [
            ["friends: Shopper id[]  stops: Address[]", "buddies: Shopper id[]  visits: Address[]"],
            migration('"lists" { Basket.friends -> buddies  Basket.stops -> visits }'),
          ],
          holds: [
            ["SELECT count(*) FROM shop.basket_buddies", "1"],
            ["SELECT city FROM shop.basket_visits", "c"],
          ],
        },
        {
          name: "swap",
          edit: [migration('"swap" { Shopper.first -> last  Shopper.last -> first }')],
          holds: [["SELECT first, last FROM shop.shoppers", "Lee|Ann"]],
        },
        {
          name: "scalar-to-list",
          edit: [["tier: string", "tier: string[]"]],
          holds: [["SELECT tier[1], cardinality(tier) FROM shop.shoppers", "gold, {a}|1"]],
        },
        {
          name: "reference-and-unique",
          edit: [["label: string }", "label: string  owner: Shopper id?  unique (label) }"]],
          insert: `UPDATE shop.baskets SET owner_id = '${ID(1)}'`,
          holds: [["SELECT count(*) FROM pg_index WHERE NOT indisvalid", "0"]],
        },
        {
          name: "reference-to-text",
          edit: [["owner: Shopper id?", "owner: string?"]],
          refused: { message: /"owner_id"::text, 'TEXT'/, answer: "--allow-destructive" },
          holds: [["SELECT owner FROM shop.baskets", ID(1)]],
        },
        {
          name: "text-to-reference",
          edit: [["owner: string?", "owner: Shopper id?"]],
          refused: { message: /"owner"::text, 'UUID'/, answer: "--allow-destructive" },
          holds: [["SELECT owner_id FROM shop.baskets", ID(1)]],
        },
        {
          name: "aggregate-rename-and-drop",
          edit: [
            ["Shopper", "Client"],
            ["  label: string  owner", "  owner"],
            ["  unique (label)", ""],
            migration('"client" { Shopper -> Client }'),
          ],
          refused: { message: /DROP COLUMN shop\.baskets\.label/, answer: "--allow-destructive" },
          holds: [
            ["SELECT c.first FROM shop.baskets b JOIN shop.clients c ON c.id = b.owner_id", "Lee"],
          ],
        },
      ],
    );
    expect(held).toBe(13);
  }, 240_000);
});

describe.skipIf(!ENABLED)(
  "child-tenant gate — an aggregate with stored parts, value lists and joins takes a tenancy",
  () => {
    it("gives each child row its owner's tenant, without the destructive flag", async () => {
      await runChildTenantGate();
    }, 240_000);
  },
);

describe.skipIf(!ENABLED)(
  "instance-tenant gate — a model with stored instances takes a tenancy",
  () => {
    it("refuses an instance whose tenant is unknown, and applies where none is stored", async () => {
      await runInstanceTenantGate();
    }, 240_000);
  },
);
