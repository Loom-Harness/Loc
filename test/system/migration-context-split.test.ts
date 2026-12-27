// Splitting a context (`docs/migrations.md` → "Table steps"): an aggregate other
// tables reference moves to a new context.  What is recorded, and in which
// passes the node runner applies it.  That the rows survive and the chain
// replays is `runContextSplitGate`'s (test/e2e), on a real Postgres.

import { describe, expect, it } from "vitest";
import { migrationStatements } from "../../src/cli/fast/host.js";
import {
  EMPTY_CHAIN,
  type MigrationChain,
  MigrationMoveCycleError,
} from "../../src/system/migration-chain.js";
import { recordPendingMigrations } from "../../src/system/migration-diff.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (a: string, b: string, block = "", platform = "node"): string => `
system S {
  subdomain Core {
    context A has handlers { aggregate Keep is optimisticallyConcurrent has crud { label: string } ${a} }
    context B has handlers { aggregate Shelf is optimisticallyConcurrent has crud { label: string } ${b} }
  }
  storage pg { type: postgres }
  resource aState { for: A, kind: state, use: pg }
  resource bState { for: B, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [A, B], dataSources: [aState, bState], port: 3000, serves: none }
}
${block}
`;
const agg = (name: string, fields: string): string =>
  `aggregate ${name} is optimisticallyConcurrent has crud { ${fields} }`;
const CUST = agg("Cust", "name: string");
const SPLIT = `migration "split" { A.Cust -> B.Cust }`;

const V1 = model(`${CUST} ${agg("Ord", "cust: Cust id")}`, "");
const V2 = model(agg("Ord", "cust: B.Cust id"), CUST, SPLIT);
const V3 = model(`${agg("Ord", "cust: B.Cust id")} ${agg("Quote", "cust: B.Cust id")}`, CUST);

/** `ddd migrate add` for each source in turn, never with the destructive flag. */
async function record(sources: readonly string[]): Promise<MigrationChain> {
  let chain: MigrationChain = EMPTY_CHAIN;
  for (const [i, source] of sources.entries()) {
    const entries = recordPendingMigrations(await buildLoomModel(source), chain, {
      name: `gen-${i + 1}`,
      now: "20260101000000",
    });
    chain = { entries: [...chain.entries, ...entries] };
  }
  return chain;
}

const passesOf = (files: ReadonlyMap<string, string>) =>
  (
    JSON.parse(files.get("d/migrations/chains.json")!) as {
      chains: { folder: string; through?: string }[];
    }
  ).chains
    .filter((c) => c.folder.startsWith("contexts/"))
    .map((c) => [c.folder.slice("contexts/".length), c.through?.replace(/^\d+_/, "")]);

describe("a context split while a reference stays behind", () => {
  it("records without the destructive flag, touching no foreign key", async () => {
    const chain = await record([V1, V2]);
    const steps = chain.entries.flatMap((e) => e.steps);
    expect(steps.filter((s) => s.op === "dropForeignKey" || s.op === "addForeignKey")).toEqual([]);
    const ords = chain.entries
      .filter((e) => e.module === "A")
      .at(-1)!
      .schema.tables.find((t) => t.name === "ord")!;
    expect(ords.foreignKeys).toMatchObject([
      { column: "cust_id", refTable: "cust", refSchema: "b" },
    ]);
    // Recorded whole: the same model again changes nothing.
    expect(
      recordPendingMigrations(await buildLoomModel(V2), chain, { name: "x", now: "2026" }),
    ).toEqual([]);
  });

  it("applies each chain whole while that order replays", async () => {
    const files = await generateSystemFiles(V2, { migrationChain: await record([V1, V2]) });
    expect(passesOf(files)).toEqual([
      ["A", undefined],
      ["B", undefined],
    ]);
  });

  it("applies the chains in passes once the old context references the new one again", async () => {
    const files = await generateSystemFiles(V3, { migrationChain: await record([V1, V2, V3]) });
    // In the order they were recorded, each pass but a chain's last one bounded.
    expect(passesOf(files)).toEqual([
      ["A", "a_initial"],
      ["B", "b_initial"],
      ["A", "a_gen2"],
      ["B", undefined],
      ["A", undefined],
    ]);
    const sql = migrationStatements(files, { root: "d" } as Parameters<
      typeof migrationStatements
    >[1]);
    const at = (part: string): number => {
      expect(
        sql.filter((s) => s.includes(part)),
        part,
      ).toHaveLength(1);
      return sql.findIndex((s) => s.includes(part));
    };
    expect(at('CREATE TABLE "a"."cust"')).toBeLessThan(at('"a"."cust" SET SCHEMA "b"'));
    expect(at('"a"."cust" SET SCHEMA "b"')).toBeLessThan(at('CREATE TABLE "a"."quote"'));
  });

  it("applies a table's rename after every chain that named it before", async () => {
    // B references A's table by its first name; A renames it afterwards.
    const v1 = model(CUST, agg("Visit", "cust: A.Cust id"));
    const v2 = model(
      agg("Client", "name: string"),
      agg("Visit", "cust: A.Client id"),
      `migration "client" { Cust -> Client }`,
    );
    const files = await generateSystemFiles(v2, { migrationChain: await record([v1, v2]) });
    expect(passesOf(files)).toEqual([
      ["A", expect.stringMatching(/^a_initial/)],
      ["B", expect.stringMatching(/^b_initial/)],
      ["A", undefined],
      ["B", undefined],
    ]);
  });
});

describe("a table moved away and back", () => {
  const back = (platform: string) => [
    model(CUST, "", "", platform),
    model("", CUST, SPLIT, platform),
    model(CUST, "", `migration "back" { B.Cust -> A.Cust }`, platform),
  ];

  it("records and renders on node", async () => {
    const sources = back("node");
    const files = await generateSystemFiles(sources[2]!, { migrationChain: await record(sources) });
    expect(passesOf(files).map(([chain]) => chain)).toEqual(["A", "B", "A", "B", "A", "B"]);
  });

  it("is refused by `migrate add` where the runner applies each chain whole", async () => {
    const sources = back("python");
    const chain = await record(sources.slice(0, 2));
    const loom = await buildLoomModel(sources[2]!);
    expect(() =>
      recordPendingMigrations(loom, chain, { name: "back", now: "20260101000000" }),
    ).toThrow(MigrationMoveCycleError);
  });
});
