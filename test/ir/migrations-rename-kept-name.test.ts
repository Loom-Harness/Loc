import { describe, expect, it } from "vitest";
import { renderPgStep } from "../../src/generator/sql-pg.js";
import type { MigrationStep } from "../../src/ir/types/migrations-ir.js";
import { EMPTY_CHAIN, type MigrationChain } from "../../src/system/migration-chain.js";
import { evolveSystem, recordPendingMigrations } from "../../src/system/migration-diff.js";
import { recordChain } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/index.js";

// ---------------------------------------------------------------------------
// A declared field rename while the model still has a field of the old name:
// `Order.cust -> buyer` beside a new `cust`.  The old column is there before
// and after, so the rename moves it and the old name becomes a new column.  A
// step a later one undoes, and a step an earlier entry made, moves nothing.
// Migration steps are derived data no booted tier reads back, hence the
// assertions on them.
// ---------------------------------------------------------------------------

const model = (body: string, migrations = "", extra = ""): string =>
  `system Shop {
  subdomain Sales { context Orders has handlers {
    enum Grade { junior, senior }
    valueObject Address { road: string  city: string }
    ${extra}
    aggregate Order is optimisticallyConcurrent, has crud { note: string  ${body} }
  } }
  api A has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node  contexts: [Orders]  resources: [st]  serves: A  port: 4000 }
}
${migrations}
language Domain { term Order { plural: Orders } term Customer { plural: Customers } }`;

const X_TO_Y = `migration "r" { Order.x -> y }`;
const Y_TO_X = `migration "back" { Order.y -> x }`;

/** The steps of the last generation of the `Orders` chain (none: nothing to
 *  record).  Without `--allow-destructive`, unless asked. */
async function lastSteps(sources: string[], allowDestructive = false): Promise<MigrationStep[]> {
  const before = await recordChain(sources.slice(0, -1), { allowDestructive: true });
  const after = record(before, await buildLoomModel(sources.at(-1)!), allowDestructive);
  return after.filter((e) => e.module === "Orders").flatMap((e) => e.steps);
}

const record = (
  chain: MigrationChain,
  loom: Awaited<ReturnType<typeof buildLoomModel>>,
  allowDestructive: boolean,
) =>
  recordPendingMigrations(loom, chain, { name: "last", now: "20300101000000", allowDestructive });

const sql = (steps: MigrationStep[]): string[] => steps.map(renderPgStep);
const spell = (steps: MigrationStep[]): string[] =>
  steps.flatMap((s) =>
    s.op === "renameColumn"
      ? [`${s.from}->${s.to}`]
      : s.op === "addColumn"
        ? [`+${s.column.name}`]
        : s.op === "dropColumn"
          ? [`-${s.name}`]
          : [],
  );

describe("a declared rename whose old name the model declares again", () => {
  it("renames the column and adds the old name as a new one", async () => {
    const steps = await lastSteps([model("x: string"), model("x: string?  y: string?", X_TO_Y)]);
    expect(sql(steps)).toEqual([
      'ALTER TABLE "orders"."orders" RENAME COLUMN "x" TO "y";',
      'ALTER TABLE "orders"."orders" ALTER COLUMN "y" DROP NOT NULL;',
      'ALTER TABLE "orders"."orders" ADD COLUMN "x" TEXT NULL;',
    ]);
  });

  it("asks for the values of a required new field, and takes a backfill", async () => {
    const v1 = model("x: string");
    await expect(lastSteps([v1, model("x: string  y: string", X_TO_Y)])).rejects.toMatchObject({
      code: "loom.migration-destructive",
    });
    const filled = `migration "r" { Order.x -> y  Order.x := "none" }`;
    expect(spell(await lastSteps([v1, model("x: string  y: string", filled)]))).toEqual([
      "x->y",
      "+x",
    ]);
  });

  it("moves every column of a value object", async () => {
    const steps = await lastSteps([
      model("x: Address?"),
      model("x: Address?  y: Address?", X_TO_Y),
    ]);
    expect(spell(steps)).toEqual(["x_road->y_road", "x_city->y_city", "+x_road", "+x_city"]);
    // The CHECK followed the old columns, so the old name's is built again.
    const checks = steps.filter((s) => s.op === "dropCheck" || s.op === "addCheck");
    expect(checks.map((s) => s.op)).toEqual(["dropCheck", "addCheck", "addCheck"]);
  });

  it("moves the table of a value-object list", async () => {
    const steps = await lastSteps([
      model("x: Address[]"),
      model("x: Address[]  y: Address[]", X_TO_Y),
    ]);
    // The new table names its index as the old one did, so that name is freed first.
    expect(steps.map((s) => s.op)).toEqual(["renameTable", "renameIndex", "createTable"]);
  });

  it("rebuilds the index and the CHECK the old column took along", async () => {
    const steps = await lastSteps([
      model("x: Grade  unique (x)"),
      model("x: Grade?  y: Grade  unique (x)", X_TO_Y),
    ]);
    const out = sql(steps);
    const at = (part: string): number => out.findIndex((l) => l.includes(part));
    const add = at('ADD COLUMN "x"');
    expect(at("DROP INDEX")).toBeLessThan(at("RENAME COLUMN"));
    expect(at('DROP CONSTRAINT IF EXISTS "orders_x_enum"')).toBeLessThan(at("RENAME COLUMN"));
    expect(at('ADD CONSTRAINT "orders_x_enum"')).toBeGreaterThan(add);
    expect(at('ADD CONSTRAINT "orders_y_enum"')).toBeGreaterThan(add);
    expect(at("CREATE UNIQUE INDEX")).toBeGreaterThan(add);
  });

  it("gives each reference column a key of its own name", async () => {
    const customer = "aggregate Customer has crud { name: string }";
    const steps = await lastSteps([
      model("x: Customer id?", "", customer),
      model("x: Customer id?  y: Customer id?", X_TO_Y, customer),
    ]);
    expect(spell(steps)).toEqual(["x_id->y_id", "+x_id"]);
    expect(steps.find((s) => s.op === "addColumn")).toHaveProperty("fk.column", "x_id");
    expect(steps.find((s) => s.op === "dropForeignKey")).toHaveProperty("column", "x_id");
    const added = steps.filter((s) => s.op === "addForeignKey");
    expect(added.map((s) => s.fk.column)).toEqual(["y_id"]);
  });

  it("a chain moves every column one step", async () => {
    const steps = await lastSteps([
      model("a: string?  b: string?  c: string?"),
      model(
        "b: string?  c: string?  d: string?",
        `migration "m" { Order.a -> b  Order.b -> c  Order.c -> d }`,
      ),
    ]);
    expect(spell(steps)).toEqual(["c->d", "b->c", "a->b"]);
  });

  it.each([
    ["three in one block", `migration "m" { Order.a -> b  Order.b -> c  Order.c -> a }`],
    [
      "two through a third name",
      `migration "m1" { Order.a -> t }  migration "m2" { Order.b -> a }  migration "m3" { Order.t -> b }`,
    ],
    ["a name still in use", `migration "m" { Order.a -> b }`],
  ])("names that no order frees are refused: %s", async (_, steps) => {
    const abc = "a: string?  b: string?  c: string?";
    await expect(lastSteps([model(abc), model(abc, steps)], true)).rejects.toMatchObject({
      code: "loom.migration-rename-unmade",
    });
  });

  it("two plain columns still trade their values in one block", async () => {
    const ab = "a: string?  b: string?";
    const traded = `migration "m" { Order.a -> b  Order.b -> a }`;
    expect(sql(await lastSteps([model(ab), model(ab, traded)]))).toEqual([
      'UPDATE "orders"."orders" SET "a" = "b", "b" = "a";',
    ]);
    // Of two types they cannot.
    const mixed = "a: string?  b: int?";
    await expect(lastSteps([model(mixed), model(mixed, traded)])).rejects.toMatchObject({
      code: "loom.migration-rename-unmade",
    });
  });

  it("vacates a name before another column takes it", async () => {
    const steps = await lastSteps([
      model("x: string?  y: string?"),
      model("x: string?  y: string?  z: string?", `migration "r" { Order.y -> z  Order.x -> y }`),
    ]);
    expect(spell(steps)).toEqual(["y->z", "x->y", "+x"]);
  });
});

describe("a declared rename that moves nothing", () => {
  const X = model("x: string?");
  const XY = (migrations: string) => model("x: string?  y: string?", migrations);

  for (const type of ["string", "Address"]) {
    it(`a step a later one undoes (${type})`, async () => {
      const steps = await lastSteps([
        model(`x: ${type}?`),
        model(`x: ${type}?  y: ${type}?`, `${X_TO_Y}\n${Y_TO_X}`),
      ]);
      expect(steps.some((s) => s.op === "renameColumn")).toBe(false);
      expect(steps.some((s) => s.op === "addColumn")).toBe(true);
    });
  }

  it("a list step a later one undoes", async () => {
    const steps = await lastSteps([
      model("x: Address[]"),
      model("x: Address[]  y: Address[]", `${X_TO_Y}\n${Y_TO_X}`),
    ]);
    expect(steps.map((s) => s.op)).toEqual(["createTable"]);
  });

  it("the applied step, generated again", async () => {
    expect(await lastSteps([X, XY(X_TO_Y), XY(X_TO_Y)])).toEqual([]);
  });

  it("a step an earlier entry made, once its target is gone and back", async () => {
    const back = model("x: string?", X_TO_Y);
    expect(spell(await lastSteps([X, XY(X_TO_Y), back, XY(X_TO_Y)]))).toEqual(["+y"]);
    // The old name left the model when the step ran, and came back later.
    const only = model("y: string?", X_TO_Y);
    expect(spell(await lastSteps([X, only, XY(X_TO_Y), back, XY(X_TO_Y)]))).toEqual(["+y"]);
  });

  it("a step made by an entry that recorded no ledger key", async () => {
    const back = model("x: string?", X_TO_Y);
    const only = model("y: string?", X_TO_Y);
    const chain = await recordChain([X, only, back], { allowDestructive: true });
    const old: MigrationChain = {
      entries: chain.entries.map((e) => {
        const { appliedDataMigrations: _keys, ...schema } = e.schema;
        return { ...e, schema };
      }),
    };
    expect(old.entries.length).toBe(chain.entries.length);
    const steps = record(old, await buildLoomModel(XY(X_TO_Y)), false).flatMap((e) => e.steps);
    expect(spell(steps)).toEqual(["+y"]);
  });

  it("a step the base source already had, read with no chain", async () => {
    const base = await buildLoomModel(model("x: string?", X_TO_Y));
    const cur = await buildLoomModel(XY(X_TO_Y));
    const { deltas } = evolveSystem(cur, cur.systems[0]!, base.systems[0]!, null, base);
    expect(spell(deltas.flatMap((d) => d.steps))).toEqual(["+y"]);
  });

  it("a new step after an undo runs", async () => {
    // `y -> x` ran first; `x -> y` is declared later and is still owed.
    const steps = await lastSteps([
      model("y: string?"),
      model("x: string?", Y_TO_X),
      XY(`${Y_TO_X}\n${X_TO_Y}`),
    ]);
    expect(spell(steps)).toEqual(["x->y", "+x"]);
  });
});

describe("a document's own field", () => {
  const doc = (body: string, migrations = "") =>
    model(body, migrations).replace("use: pg }", "use: pg, shape: { Order: document } }");
  const moves = async (...sources: string[]) =>
    sql(await lastSteps(sources)).filter((l) => l.includes("data->"));

  it("moves its key once, and not when a later step undoes it", async () => {
    const x = doc("x: string?");
    const xy = doc("x: string?  y: string?", X_TO_Y);
    expect(await moves(x, xy)).toHaveLength(1);
    expect(await moves(x, xy, doc("x: string?", X_TO_Y), xy)).toEqual([]);
    expect(await moves(x, doc("x: string?  y: string?", `${X_TO_Y}\n${Y_TO_X}`))).toEqual([]);
  });
});

describe("a shared table's column that another subtype keeps", () => {
  const tph = (car: string, van: string, migrations = "") =>
    `system Fleet {
  subdomain F { context Cars has handlers {
    abstract aggregate Vehicle { name: string }
    aggregate Car extends Vehicle has crud { ${car} }
    aggregate Van extends Vehicle has crud { ${van} }
  } }
  api A has routes(of: F)
  storage pg { type: postgres }
  resource st { for: Cars, kind: state, use: pg, inheritanceUsing: { Vehicle: sharedTable } }
  deployable d { platform: node  contexts: [Cars]  resources: [st]  serves: A  port: 4000 }
}
${migrations}
language Domain { term Vehicle { plural: Vehicles } term Car { plural: Cars } term Van { plural: Vans } }`;
  const v1 = tph("x: string?", "x: string?");
  const record2 = async (v2: string) =>
    record(await recordChain([v1]), await buildLoomModel(v2), false).flatMap((e) => e.steps);

  it("is refused, naming the statement that moves one subtype's rows", async () => {
    await expect(
      record2(tph("y: string?", "x: string?", `migration "r" { Car.x -> y }`)),
    ).rejects.toMatchObject({
      code: "loom.migration-shared-table-rows",
      message: expect.stringContaining("SET y = x, x = NULL WHERE kind = 'Car'"),
    });
  });

  it("is recorded with that statement", async () => {
    const steps = await record2(
      tph(
        "y: string?",
        "x: string?",
        `migration "r" { Car.x -> y  sql "UPDATE cars.vehicles SET y = x, x = NULL WHERE kind = 'Car'" }`,
      ),
    );
    expect(steps.map((s) => s.op)).toEqual(["addColumn", "sqlExec"]);
  });

  it("moves when every subtype storing it declares the step", async () => {
    const steps = await record2(
      tph("x: string?  y: string?", "y: string?", `migration "r" { Car.x -> y  Van.x -> y }`),
    );
    expect(spell(steps)).toEqual(["x->y", "+x"]);
  });
});

it("an empty chain records the declared steps as made", async () => {
  const entries = record(EMPTY_CHAIN, await buildLoomModel(model("x: string?", X_TO_Y)), false);
  const orders = entries.find((e) => e.module === "Orders")!;
  expect(orders.schema.appliedDataMigrations).toEqual(["r#rename:Order.x->y"]);
});
