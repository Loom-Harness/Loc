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
  deployable d { platform: node  contexts: [C]  resources: [st]  serves: A  port: 4000 }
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

  it("a new clause takes the old name: the rows leave with the declared rename, once", async () => {
    const at = { name: "initial", now: "20260101000000" };
    const next = model(
      "contains quote: Quote?  contains old: Quote?",
      'migration "r" { Job.quote -> old }',
    );
    const chain = {
      entries: recordPendingMigrations(await buildLoomModel(model(ONE)), EMPTY_CHAIN, at),
    };
    const change = { name: "change", now: "20270101000000" };
    const moved = recordPendingMigrations(await buildLoomModel(next), chain, change);
    expect(JSON.stringify(moved.at(-1)?.steps)).toContain(`"'old'"`);
    // Settled: the same model again, and then one more clause, move nothing.
    const settled = { entries: [...chain.entries, ...moved] };
    expect(recordPendingMigrations(await buildLoomModel(next), settled, change)).toEqual([]);
    const third = model(
      "contains quote: Quote?  contains old: Quote?  contains more: Quote[]",
      'migration "r" { Job.quote -> old }',
    );
    const later = recordPendingMigrations(await buildLoomModel(third), settled, {
      name: "later",
      now: "20280101000000",
    });
    expect(JSON.stringify(later)).not.toContain("UPDATE");
  });

  it("of two renames the one that frees the name goes first", async () => {
    const next = model(
      "contains spare: Quote?  contains reserve: Quote?",
      'migration "r" { Job.quote -> spare  Job.spare -> reserve }',
    );
    const steps = (await evolve(model(TWO), next)) as string[];
    expect(steps.filter((s) => /UPDATE|DELETE/.test(s))).toEqual([
      `UPDATE "c"."quote" SET "contained_as" = 'reserve' WHERE "contained_as" = 'spare'`,
      `UPDATE "c"."quote" SET "contained_as" = 'spare' WHERE "contained_as" = 'quote'`,
    ]);
  });

  const UNMADE = "loom.migration-rename-unmade";
  const three = (a: string, b: string, c: string, block = "") =>
    model(`contains ${a}: Quote?  contains ${b}: Quote?  contains ${c}: Quote?`, block);

  it("a chain moves the rows of every clause one step", async () => {
    const chain = 'migration "m" { Job.a -> b  Job.b -> c  Job.c -> d }';
    const steps = (await evolve(three("a", "b", "c"), three("b", "c", "d", chain))) as string[];
    expect(steps.filter((s) => /UPDATE|DELETE/.test(s)).map((s) => s.match(/'\w+'/g))).toEqual([
      ["'d'", "'c'"],
      ["'c'", "'b'"],
      ["'b'", "'a'"],
    ]);
  });

  it("a circle of names is refused, however it is written", async () => {
    const abc = three("a", "b", "c");
    const round = 'migration "m" { Job.a -> b  Job.b -> c  Job.c -> a }';
    expect(await evolve(abc, three("a", "b", "c", round), true)).toMatchObject({ code: UNMADE });
    const traded = 'migration "r" { Job.quote -> spare  Job.spare -> quote }';
    expect(await evolve(model(TWO), model(TWO, traded))).toMatchObject({ code: UNMADE });
    const inThree =
      'migration "m1" { Job.quote -> tmp }  migration "m2" { Job.spare -> quote }  migration "m3" { Job.tmp -> spare }';
    expect(await evolve(model(TWO), model(TWO, inThree))).toMatchObject({ code: UNMADE });
  });

  it("the advice for a circle works: one name freed and recorded, then the rest", async () => {
    const at = { name: "initial", now: "20260101000000" };
    const first = recordPendingMigrations(await buildLoomModel(model(TWO)), EMPTY_CHAIN, at);
    const m1 = 'migration "m1" { Job.quote -> tmp }';
    const freed = recordPendingMigrations(
      await buildLoomModel(model("contains tmp: Quote?  contains spare: Quote?", m1)),
      { entries: first },
      { name: "one", now: "20270101000000" },
    );
    const rest = `${m1}  migration "m2" { Job.spare -> quote  Job.tmp -> spare }`;
    const last = recordPendingMigrations(
      await buildLoomModel(model(TWO, rest)),
      { entries: [...first, ...freed] },
      { name: "two", now: "20280101000000" },
    );
    const updates = last.flatMap((e) =>
      e.steps.flatMap((s) => (s.op === "sqlExec" ? [s.sql.match(/'\w+'/g)] : [])),
    );
    expect(updates).toEqual([
      ["'quote'", "'spare'"],
      ["'spare'", "'tmp'"],
    ]);
  });

  it("a rename onto a clause that is still stored is refused, naming it", async () => {
    const onto = 'migration "m" { Job.quote -> spare }';
    expect(await evolve(model(TWO), model("contains spare: Quote?", onto), true)).toMatchObject({
      code: UNMADE,
      message: expect.stringContaining("Job.quote -> spare: 'spare' still holds"),
    });
  });

  it("a removed clause is named, ahead of the column that goes", async () => {
    expect(await evolve(model(TWO), model(ONE))).toMatchObject(gone("spare"));
  });

  it("a clause of a part is refused without advice to rename it", async () => {
    const box = (c: string) => `entity Box { label: string  contains ${c}: Quote? }`;
    const from = model(`${TWO}  contains box: Box?`, "", box("inner"));
    const to = model(`${TWO}  contains box: Box?`, "", box("core"));
    expect(await evolve(from, to)).toMatchObject({
      message: expect.stringMatching(/'inner'.*no step can rename/),
    });
  });

  it("an owner whose table goes is refused as a dropped table", async () => {
    const box = (name: string) => `entity ${name} { label: string  contains inner: Quote? }`;
    const from = model(`${ONE}  contains box: Box?`, "", box("Box"));
    const to = model(`${ONE}  contains box: Crate?`, "", box("Crate"));
    expect(await evolve(from, to)).toMatchObject({
      code: "loom.migration-destructive",
      message: expect.stringContaining("DROP TABLE c.box"),
    });
  });

  it("a new part takes the old part's name: the rows leave with the renamed one, once", async () => {
    const OFFER = "entity Offer { note: string }";
    const next = model(
      "contains quote: Offer?  contains other: Quote?",
      'migration "m" { Job.Quote -> Offer }',
      OFFER,
    );
    const steps = (await evolve(model(ONE), next)) as string[];
    expect(steps.slice(0, 1)).toEqual(["renameTable"]);
    expect(steps).toContain("createTable");
    expect(steps.filter((s) => /UPDATE|DELETE/.test(s))).toEqual([]);

    const both = model(
      "contains offer: Offer?  contains extra: Offer?  contains quote: Quote?  contains spare: Quote?",
      'migration "m" { Job.Quote -> Offer  Job.quote -> offer  Job.spare -> extra }',
      OFFER,
    );
    const moved = (await evolve(model(TWO), both)) as string[];
    expect(moved.slice(0, 1)).toEqual(["renameTable"]);
    expect(moved.filter((s) => /UPDATE|DELETE/.test(s))).toEqual([
      `UPDATE "c"."offer" SET "contained_as" = 'offer' WHERE "contained_as" = 'quote'`,
      `UPDATE "c"."offer" SET "contained_as" = 'extra' WHERE "contained_as" = 'spare'`,
    ]);

    // Settled: made once, also when the new name is dropped and declared again.
    const at = (n: number) => ({ name: `s${n}`, now: `20${30 + n}0101000000` });
    let entries = recordPendingMigrations(await buildLoomModel(model(ONE)), EMPTY_CHAIN, at(0));
    const gone_ = model("contains other: Quote?", 'migration "m" { Job.Quote -> Offer }');
    const seen: string[][] = [];
    for (const [n, source] of [next, next, gone_, next].entries()) {
      const made = recordPendingMigrations(
        await buildLoomModel(source),
        { entries },
        { ...at(n + 1), allowDestructive: true },
      );
      seen.push(made.flatMap((e) => e.steps.map((s) => s.op)).filter((op) => /Table$/.test(op)));
      entries = [...entries, ...made];
    }
    expect(seen).toEqual([["renameTable", "createTable"], [], ["dropTable"], ["createTable"]]);
  });

  it("a renamed part whose new name another part's table holds is refused", async () => {
    const OFFER = "entity Offer { note: string }";
    const from = model("contains quote: Quote?  contains offer: Offer?", "", OFFER);
    const to = model("contains offer: Offer?", 'migration "m" { Job.Quote -> Offer }', OFFER);
    expect(await evolve(from, to.replace("entity Quote { note: string }", ""), true)).toMatchObject(
      {
        code: UNMADE,
      },
    );
  });

  it("a renamed part keeps its rows and their clauses", async () => {
    const swap = (s: string): string => s.replace(/\bQuote\b/g, "Offer");
    const next =
      swap(model(RENAMED)) + 'migration "r" { Job.Quote -> Offer  Job.spare -> reserve }';
    const steps = (await evolve(model(TWO), next)) as string[];
    expect(steps).toContain("renameTable");
    expect(steps.filter((s) => /UPDATE|DELETE/.test(s))).toEqual([
      `UPDATE "c"."offer" SET "contained_as" = 'reserve' WHERE "contained_as" = 'spare'`,
    ]);
  });

  it("a renamed owner keeps its parts", async () => {
    const swap = (s: string): string => s.replace(/\bBox\b/g, "Crate");
    const next = swap(model(BOXED, "", BOX)) + 'migration "r" { Job.Box -> Crate }';
    const steps = (await evolve(model(BOXED, "", BOX), next)) as string[];
    expect(steps.filter((s) => /UPDATE|DELETE/.test(s))).toEqual([]);
    const renamed = model(TWO).replace(/\bJob\b/g, "Task") + 'migration "r" { Job -> Task }';
    const root = (await evolve(model(TWO), renamed)) as string[];
    expect(root.filter((s) => /UPDATE|DELETE/.test(s))).toEqual([]);
  });

  it("parts of several owners take the tenant of the one that holds them", async () => {
    const tenant = (s: string, has: string): string =>
      s
        .replace(
          "subdomain D {",
          `user { id: string  tenantId: Org id }  auth { provider: keycloak }
  subdomain D { tenancy using Org
    context O has handlers { aggregate Org { name: string  create(name: string) requires currentUser.id == "x" { name := name } } }`,
        )
        .replace("context C has handlers {", `context C has handlers${has} {`)
        .replace("resource st {", "resource so { for: O, kind: state, use: pg }  resource st {")
        .replace("contexts: [C]  resources: [st]", "contexts: [C, O]  resources: [st, so]")
        .replace("port: 4000", "port: 4000  auth: required  tenant: user.tenantId");
    const before = tenant(model(BOXED, "", BOX), "");
    const after =
      tenant(model(BOXED, "", BOX), ", multitenancy") +
      `migration "t" { Job.tenant := "00000000-0000-4000-8000-0000000000a1" }`;
    const steps = (await evolve(before, after)) as string[];
    const fill = steps.find((s) => s.startsWith("fill tenant_id") && s.includes("COALESCE"));
    expect(fill).toContain('"quote"."job_id"');
    expect(fill).toContain('"quote"."box_id"');
    // The box's own tenant is there when its chip reads it.
    const boxes = steps.findIndex((s) => s.includes('"box"."job_id"'));
    expect(boxes).toBeGreaterThan(-1);
    expect(boxes).toBeLessThan(steps.indexOf(fill!));
  });
});

describe("a contained list that becomes a single part", () => {
  const LIST = "contains quotes: Quote[]";
  /** What `ddd migrate add` announces. */
  const announced = async (before: string, after: string): Promise<string[]> => {
    const at = { name: "initial", now: "20260101000000" };
    const chain = {
      entries: recordPendingMigrations(await buildLoomModel(before), EMPTY_CHAIN, at),
    };
    const warnings: { message: string }[] = [];
    const change = { name: "change", now: "20270101000000", warnings };
    recordPendingMigrations(await buildLoomModel(after), chain, change as never);
    return warnings.map((w) => w.message);
  };
  const KEEP_ONE =
    "DELETE FROM c.quote p USING c.quote kept WHERE kept.job_id = p.job_id AND kept.id < p.id";

  it("is announced, with a statement that keeps one part of each owner", async () => {
    const [message, ...others] = await announced(model(LIST), model("contains quotes: Quote?"));
    expect(others).toEqual([]);
    expect(message).toContain(
      "'quotes' of table c.quote may hold several stored parts of one owner",
    );
    expect(message).toContain(`migration "one-part" { sql before "${KEEP_ONE}" }`);
  });

  it("is announced under a new name too, and beside a second clause", async () => {
    const [renamed] = await announced(model(LIST), model(ONE));
    expect(renamed).toContain("'quote' of table c.quote");
    expect(renamed).toContain(`"${KEEP_ONE}"`);
    const [second] = await announced(
      model(LIST),
      model("contains quotes: Quote?  contains spare: Quote?"),
    );
    expect(second).toContain("'quotes' of table c.quote");
    expect(second).toContain(`"${KEEP_ONE}"`);
  });

  it("names the clause where the table does, by the name the rows have", async () => {
    const both = `${LIST}  contains spare: Quote?`;
    const [message] = await announced(
      model(both),
      model("contains quotes: Quote?  contains spare: Quote?"),
    );
    expect(message).toContain("'quotes' of table c.quote");
    const named = (clause: string) =>
      `${KEEP_ONE} AND p.contained_as IN ('${clause}') AND kept.contained_as = p.contained_as`;
    expect(message).toContain(`"${named("quotes")}"`);
    const [moved] = await announced(
      model(both),
      model(
        "contains price: Quote?  contains spare: Quote?",
        'migration "r" { Job.quotes -> price }',
      ),
    );
    expect(moved).toContain("'price' of table c.quote");
    expect(moved).toContain(`"${named("quotes")}"`);
  });

  it("the statement answers it", async () => {
    const answered = `migration "one-part" { sql before "${KEEP_ONE}" }`;
    expect(await announced(model(LIST), model("contains quotes: Quote?", answered))).toEqual([]);
  });

  it("says nothing of a clause that holds no stored rows, or held one part", async () => {
    expect(await announced(model(ONE), model(TWO))).toEqual([]);
    expect(await announced(model(TWO), model(`${TWO}  contains third: Quote?`))).toEqual([]);
    expect(await announced(model(LIST), model(`${LIST}  contains spare: Quote?`))).toEqual([]);
  });
});
