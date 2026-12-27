// ---------------------------------------------------------------------------
// Migration-chain gate — one model taken through a chain of realistic changes,
// each recorded, rendered and applied to a Postgres that holds rows in every
// table.
//
// Every step states what the author sees (recorded, or refused with a message
// that names the way out), what the stored rows hold afterwards, and is
// followed by the check that a database migrated step by step has the schema a
// fresh one gets.  The chain is recorded and rendered in process, on the cores
// `ddd migrate add` and the node emitter run (`recordPendingMigrations`,
// `migrationUnits`), and applied with psql; the generated runner itself is
// `runJournalOrderingGate`'s subject.  Both node adapters apply these files.
// ---------------------------------------------------------------------------

import { expect } from "vitest";
import { NO_TRANSACTION_MARKER } from "../../../src/generator/sql-pg.js";
import {
  migrationUnits,
  STATEMENT_BREAKPOINT,
} from "../../../src/generator/typescript/emit/migrations.js";
import {
  chainMigrations,
  EMPTY_CHAIN,
  type MigrationChain,
} from "../../../src/system/migration-chain.js";
import { recordPendingMigrations } from "../../../src/system/migration-diff.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import {
  assertSchemaEquivalent,
  fingerprintSchema,
  type PgServer,
  psql,
  resetDatabase,
  startPgServer,
} from "./migration-evolution-harness.js";

export interface ChainStep {
  name: string;
  /** The change: exact replacements in the model's source. */
  edit: [from: string, to: string][];
  /** The refusal the change meets, and the edit (or the flag) that answers it. */
  refused?: { message: RegExp; answer: [from: string, to: string][] | "--allow-destructive" };
  /** Rows a new table needs, inserted after the step. */
  insert?: string;
  /** A query over the migrated rows, and its answer. */
  holds?: [query: string, answer: string][];
}

/** The SQL files of `chain`'s entries from the `from`-th on, in order. */
function filesOf(chain: MigrationChain, from: number): string[] {
  return migrationUnits(chainMigrations(chain).slice(from)).map((u) => u.sql);
}

/** Applies migration files with psql, a marked one outside a transaction. */
export function applyFiles(server: PgServer, db: string, files: readonly string[]): void {
  for (const file of files) {
    if (!file.startsWith(NO_TRANSACTION_MARKER)) {
      psql(server, db, `BEGIN; ${file.replaceAll(STATEMENT_BREAKPOINT, "")} COMMIT;`);
      continue;
    }
    for (const statement of file.replace(NO_TRANSACTION_MARKER, "").split(STATEMENT_BREAKPOINT)) {
      if (statement.trim()) psql(server, db, statement);
    }
  }
}

/** Runs the steps in order; answers how many reached the database and held. */
export async function runMigrationChainGate(
  source: string,
  rows: string,
  steps: readonly ChainStep[],
): Promise<number> {
  const server = await startPgServer();
  try {
    let text = source;
    let chain: MigrationChain = EMPTY_CHAIN;
    let clock = 20260301000000n;
    const edit = (pairs: readonly [string, string][]): void => {
      for (const [from, to] of pairs) {
        expect(text, `the step's edit must match the model: ${from}`).toContain(from);
        text = text.replaceAll(from, to);
      }
    };
    const record = async (name: string, allowDestructive: boolean): Promise<void> => {
      clock += 1000000n;
      const entries = recordPendingMigrations(await buildLoomModel(text), chain, {
        name,
        now: String(clock),
        allowDestructive,
      });
      chain = { entries: [...chain.entries, ...entries] };
    };
    /** The head model on an empty database: its chain is one Initial. */
    const fresh = async (): Promise<string> => {
      const model = text.replace(/\nmigration "[^"]*" \{[^\n]*\}/g, "");
      const entries = recordPendingMigrations(await buildLoomModel(model), EMPTY_CHAIN, {
        name: "initial",
        now: "20260101000000",
      });
      resetDatabase(server, "fresh");
      applyFiles(server, "fresh", filesOf({ entries }, 0));
      return fingerprintSchema(server, "fresh");
    };

    await record("initial", false);
    resetDatabase(server, "chain");
    applyFiles(server, "chain", filesOf(chain, 0));
    psql(server, "chain", rows);

    let held = 0;
    for (const step of steps) {
      const rendered = chainMigrations(chain).length;
      const recorded = chain.entries.length;
      edit(step.edit);
      if (step.refused) {
        await expect(record(step.name, false), step.name).rejects.toThrow(step.refused.message);
        if (step.refused.answer !== "--allow-destructive") edit(step.refused.answer);
      }
      await record(step.name, step.refused?.answer === "--allow-destructive");
      expect(chain.entries.length, `${step.name}: the change is recorded`).toBeGreaterThan(
        recorded,
      );
      applyFiles(server, "chain", filesOf(chain, rendered));
      assertSchemaEquivalent(fingerprintSchema(server, "chain"), await fresh());
      for (const [query, answer] of step.holds ?? []) {
        expect(psql(server, "chain", query), `${step.name}: ${query}`).toBe(answer);
      }
      if (step.insert) psql(server, "chain", step.insert);
      held += 1;
    }
    return held;
  } finally {
    server.stop();
  }
}
