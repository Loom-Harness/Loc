// A table another context's foreign key points at goes (`releaseForeignKeys`,
// docs/migrations.md → "Table steps"): the chain that lets it go releases the
// key first.  That the statements apply over rows, in every combination, is
// `runReleasedKeyGate`'s (test/e2e), on a real Postgres.

import { describe, expect, it } from "vitest";
import { migrationStatements } from "../../src/cli/fast/host.js";
import { evolveSystem } from "../../src/system/migration-diff.js";
import { generateEvolvedSystemFiles, recordChain } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const agg = (name: string, fields: string): string =>
  `aggregate ${name} is optimisticallyConcurrent has crud { ${fields} }`;
const CUST = agg("Cust", "name: string");
const model = (a: string | undefined, b: string, shape = ""): string => `
system S {
  subdomain Core {
    ${a === undefined ? "" : `context A has handlers { ${agg("Keep", "label: string")} ${a} }`}
    context B has handlers { ${b} }
  }
  storage pg { type: postgres }
  ${a === undefined ? "" : `resource aState { for: A, kind: state, use: pg${shape} }`}
  resource bState { for: B, kind: state, use: pg }
  deployable d { platform: node, contexts: [${a === undefined ? "B" : "A, B"}], dataSources: [${a === undefined ? "bState" : "aState, bState"}], port: 3000, serves: none }
}
`;
const V1 = model(CUST, agg("Ord", "n: int  cust: A.Cust id"));

const statementsOf = async (sources: readonly string[]): Promise<string[]> =>
  migrationStatements(await generateEvolvedSystemFiles(sources), { root: "d" } as Parameters<
    typeof migrationStatements
  >[1]);
/** Where the one statement holding every part is. */
const at = (sql: readonly string[], ...parts: string[]): number => {
  const found = sql.flatMap((s, i) => (parts.every((p) => s.includes(p)) ? [i] : []));
  expect(found, parts.join(" … ")).toHaveLength(1);
  return found[0]!;
};

describe("a table other contexts reference goes", () => {
  it.each([
    ["the aggregate", model("", agg("Ord", "n: int"))],
    ["its whole context", model(undefined, agg("Ord", "n: int"))],
  ])("drops the key before the table when %s is removed", async (_what, v2) => {
    const sql = await statementsOf([V1, v2]);
    expect(at(sql, "DROP CONSTRAINT", '"b"."ord"', "'cust_id'")).toBeLessThan(
      at(sql, 'DROP TABLE "a"."cust"'),
    );
  });

  it("points the key at the fresh table of a reshape, stored rows unchecked", async () => {
    const v2 = model(CUST, agg("Ord", "n: int  cust: A.Cust id"), ", shape: { Cust: document }");
    const sql = (await statementsOf([V1, v2])).slice((await statementsOf([V1])).length);
    const drop = at(sql, "DROP CONSTRAINT", '"b"."ord"');
    const backup = at(sql, 'RENAME TO "cust__pre_reshape"');
    const fresh = at(sql, 'CREATE TABLE "a"."cust"');
    const add = at(sql, 'ALTER TABLE "b"."ord" ADD CONSTRAINT', 'REFERENCES "a"."cust"');
    expect([drop, backup, fresh, add]).toEqual(
      [...[drop, backup, fresh, add]].sort((a, b) => a - b),
    );
    expect(sql[add]).toContain("NOT VALID");
    expect(sql[add]).not.toContain("VALIDATE");
  });

  it("adds nothing where no other context holds a key", async () => {
    const chain = await recordChain([
      model(CUST, agg("Ord", "n: int")),
      model("", agg("Ord", "n: int")),
    ]);
    expect(chain.entries.flatMap((e) => e.steps).some((s) => s.op === "dropForeignKey")).toBe(
      false,
    );
  });

  it("lists in `ddd diff` the steps `migrate add` records", async () => {
    const [was, now] = [
      await buildLoomModel(V1),
      await buildLoomModel(model("", agg("Ord", "n: int"))),
    ];
    const evo = evolveSystem(now, now.systems[0]!, was.systems[0]!, null);
    expect(evo.deltas.find((d) => d.module === "A")!.steps.map((s) => s.op)).toEqual([
      "dropForeignKey",
      "dropTable",
    ]);
  });
});
