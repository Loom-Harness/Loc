// What a changed `contains` clause does to the parts already stored
// (`src/system/containment-migrations.ts`).  The migration-evolution gate runs the same
// changes against Postgres with rows in the table.

import { describe, expect, it } from "vitest";
import { EMPTY_CHAIN } from "../../src/system/migration-chain.js";
import { recordPendingMigrations } from "../../src/system/migration-diff.js";
import { buildLoomModel } from "../_helpers/index.js";

const model = (clauses: string, block = "", parts = ""): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Job has crud { name: string  ${clauses}  entity Quote { note: string }  ${parts} }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 4000 }
}
${block}`;

const evolve = async (
  before: string,
  after: string,
  allowDestructive = false,
): Promise<string[] | Error> => {
  const at = { name: "initial", now: "20260101000000" };
  const chain = { entries: recordPendingMigrations(await buildLoomModel(before), EMPTY_CHAIN, at) };
  const change = { name: "change", now: "20270101000000", allowDestructive };
  try {
    return recordPendingMigrations(await buildLoomModel(after), chain, change).flatMap((e) =>
      e.steps.map((s) => {
        if (s.op === "sqlExec") return s.sql;
        if (s.op === "addColumn") return `add ${s.column.name} ${s.column.default ?? ""}`.trim();
        if (s.op === "backfillColumn") return `fill ${s.column} ${s.valueSql}`;
        if (s.op === "alterColumnNullable") return `${s.name} ${s.nullable ? "null" : "not null"}`;
        if (s.op === "dropColumn") return `drop ${s.name}`;
        return s.op;
      }),
    );
  } catch (err) {
    return err as Error;
  }
};

const ONE = "contains quote: Quote?";
const TWO = "contains quote: Quote?  contains spare: Quote?";
const RENAMED = "contains quote: Quote?  contains reserve: Quote?";
const gone = (clause: string) => ({
  code: "loom.migration-contained-rows",
  message: expect.stringContaining(`the parts held as '${clause}'`),
});

describe("a changed `contains` clause", () => {
  it("a second clause: the stored parts are the first one's", async () => {
    expect(await evolve(model(ONE), model(TWO))).toEqual([
      "dropIndex",
      "add contained_as 'quote'",
      "alterColumnDefault",
      "addIndex",
      "addIndex",
      "addCheck",
    ]);
  });

  it("a second clause and a declared rename of the first", async () => {
    const next = model(
      "contains price: Quote?  contains spare: Quote?",
      'migration "r" { Job.quote -> price }',
    );
    expect(await evolve(model(ONE), next)).toContain("add contained_as 'price'");
  });

  it("a declared rename moves the rows of that clause alone", async () => {
    const steps = await evolve(
      model(TWO),
      model(RENAMED, 'migration "r" { Job.spare -> reserve }'),
    );
    expect((steps as string[]).filter((s) => /UPDATE|DELETE/.test(s))).toEqual([
      `UPDATE "c"."quote" SET "contained_as" = 'reserve' WHERE "contained_as" = 'spare'`,
    ]);
  });

  it("a rename nothing declares is refused, and deletes when allowed", async () => {
    expect(await evolve(model(TWO), model(RENAMED))).toMatchObject(gone("spare"));
    expect(await evolve(model(TWO), model(RENAMED), true)).toContain(
      `DELETE FROM "c"."quote" WHERE "contained_as" = 'spare'`,
    );
  });

  it("the only clause renamed changes nothing stored", async () => {
    expect(await evolve(model(ONE), model("contains price: Quote?"))).toEqual([]);
  });

  it("back to one clause: the other's parts go before the column does", async () => {
    expect(await evolve(model(TWO), model(ONE))).toBeInstanceOf(Error);
    const steps = (await evolve(model(TWO), model(ONE), true)) as string[];
    expect(steps[0]).toBe(`DELETE FROM "c"."quote" WHERE "contained_as" = 'spare'`);
    expect(steps).toContain("drop contained_as");
  });

  const BOX = "entity Box { label: string  contains inner: Quote? }";
  const BOXED = `${ONE}  contains box: Box?`;

  it("another owner: its key arrives and the first becomes optional", async () => {
    const steps = await evolve(model(ONE), model(BOXED, "", BOX));
    expect(steps).toContain("add box_id");
    expect(steps).toContain("job_id null");
  });

  it("an owner gone: its parts go before its key does", async () => {
    expect(await evolve(model(BOXED, "", BOX), model(ONE))).toBeInstanceOf(Error);
    const steps = (await evolve(model(BOXED, "", BOX), model(ONE), true)) as string[];
    expect(steps[0]).toBe(`DELETE FROM "c"."quote" WHERE "box_id" IS NOT NULL`);
    expect(steps).toContain("drop box_id");
    expect(steps).toContain("job_id not null");
  });
});
