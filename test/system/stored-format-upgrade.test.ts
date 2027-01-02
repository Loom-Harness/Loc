// A database or chain written by an earlier compiler, met by this one.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { EMPTY_CHAIN, type MigrationChain } from "../../src/system/migration-chain.js";
import { recordPendingMigrations } from "../../src/system/migration-diff.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { buildLoomModel } from "../_helpers/ir.js";

const MODEL = `
system S {
  subdomain Stock {
    context Stock has handlers {
      aggregate Price { base: int  total: int provenanced
        create(base: int) { total := base * 2 } }
    }
  }
  storage pg { type: postgres }
  resource st { for: Stock, kind: state, use: pg }
  deployable d { platform: node, serves: none, contexts: [Stock], resources: [st], port: 4000 }
}`;

describe("the generated runner's judgement of an applied migration", () => {
  type Row = { created_at: number; entry: string | null };
  const guard = async (stored: string | null, now: string) => {
    const files = await generateSystemFiles(MODEL);
    const runner = [...files].find(([, text]) => text.includes("function refuseReplaced("))![1];
    const from = runner.indexOf("function refuseReplaced(");
    const source = runner.slice(from, runner.indexOf("\n}", from) + 2);
    const refuse = new Function(`${ts.transpile(source)}; return refuseReplaced;`)() as (
      chain: string,
      entries: Map<number, { tag: string; entry?: string }>,
      applied: Row[],
    ) => void;
    return () =>
      refuse("contexts/Stock", new Map([[1, { tag: "initial", entry: now }]]), [
        { created_at: 1, entry: stored },
      ]);
  };

  it("refuses another migration under the same formula", async () => {
    expect(await guard("2:aaaaaa", "2:bbbbbb")).toThrow(/already applied another migration/);
  });
  it("starts on the same one", async () => {
    expect(await guard("2:aaaaaa", "2:aaaaaa")).not.toThrow();
  });
  it.each([
    "aaaaaa",
    "1:aaaaaa",
    null,
  ])("does not judge %s, which another formula made", async (stored) => {
    expect(await guard(stored, "2:bbbbbb")).not.toThrow();
  });
});

it("a recorded lineage table without `target_id` takes it without a flag", async () => {
  const loom = await buildLoomModel(MODEL);
  const record = (chain: MigrationChain, now: string) =>
    recordPendingMigrations(loom, chain, { name: "m", now });
  const first = record(EMPTY_CHAIN, "20270101000000").map((e) => ({
    ...e,
    schema: {
      ...e.schema,
      tables: e.schema.tables.map((t) =>
        t.name === "provenance_records"
          ? { ...t, columns: t.columns.filter((c) => c.name !== "target_id") }
          : t,
      ),
    },
  }));
  const added = record({ entries: first }, "20270102000000").flatMap((e) => e.steps);
  expect(added).toMatchObject([
    { op: "addColumn", table: "provenance_records", column: { name: "target_id", nullable: true } },
  ]);
});
