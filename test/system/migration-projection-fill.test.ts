// The initial fill of a folded projection new to a recorded chain: its fold
// sees only events raised from then on, so `migrate add` asks what it starts
// with (`src/ir/plan/projection-fill.ts`).  That the fill runs on a database is
// proved by the initial-fill cell of `test/e2e/migration-evolution.test.ts`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { EMPTY_CHAIN, type MigrationChain } from "../../src/system/migration-chain.js";
import { recordPendingMigrations } from "../../src/system/migration-diff.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseValid } from "../_helpers/parse.js";

const BOARD = `projection OrderBoard keyed by order {
        order: Order id
        total: int = 0
        label: string?
        on(e: OrderPlaced) { total := e.total }
      }`;

const model = (opts: { projection?: string; step?: string; tenancy?: boolean } = {}): string => `
${opts.step ? `migration "add-board" { ${opts.step} }` : ""}
system Shop {
  ${opts.tenancy ? "user { id: string  tenantId: string }" : ""}
  subdomain Core {
    ${opts.tenancy ? "tenancy using Org\n    context Orgs { aggregate Org { name: string } }" : ""}
    context Sales ${opts.tenancy ? "has multitenancy " : ""}{
      event OrderPlaced { order: Order id, total: int }
      aggregate Order ${opts.tenancy ? "is tenantOwned " : ""}{ total: int  ref: string }
      aggregate Note persistedAs: eventLog { n: int  create() { } apply(e: OrderPlaced) { n := e.total } }
      ${opts.projection ?? ""}
    }
  }
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  resource log { for: Sales, kind: eventLog, use: pg }
  ${opts.tenancy ? "resource orgs { for: Orgs, kind: state, use: pg }" : ""}
  deployable api { platform: node, serves: none, contexts: [Sales${opts.tenancy ? ", Orgs" : ""}], dataSources: [st, log${opts.tenancy ? ", orgs" : ""}], ${opts.tenancy ? "tenant: user.tenantId, auth: required, " : ""}port: 3000 }
}`;

const record = async (chain: MigrationChain, src: string, name: string) => ({
  entries: [
    ...chain.entries,
    ...recordPendingMigrations(await buildLoomModel(src), chain, {
      name,
      now: "20261222000000",
      allowDestructive: true,
    }),
  ],
});

const sqlOf = (chain: MigrationChain): string[] =>
  chain.entries.flatMap((e) => e.steps.flatMap((s) => (s.op === "sqlExec" ? [s.sql] : [])));

const FILL =
  "OrderBoard := from Order as o where o.total > 0 select order = o.id, total = o.total * 2, label = null";

describe("a folded projection added to a recorded chain", () => {
  const v1 = () => record(EMPTY_CHAIN, model(), "initial");

  it("is refused without a fill, --allow-destructive or not", async () => {
    await expect(record(await v1(), model({ projection: BOARD }), "board")).rejects.toMatchObject({
      code: "loom.migration-projection-fill",
    });
  });

  it("is recorded with the copy of the source's rows", async () => {
    const chain = await record(await v1(), model({ projection: BOARD, step: FILL }), "board");
    expect(sqlOf(chain)).toEqual([
      'INSERT INTO "sales"."order_boards" ("order", "total") SELECT "id", ("total" * 2) FROM "sales"."orders" WHERE ("total" > 0)',
    ]);
  });

  it("starts empty when the step says so", async () => {
    const chain = await record(
      await v1(),
      model({ projection: BOARD, step: "OrderBoard empty" }),
      "board",
    );
    expect(sqlOf(chain)).toEqual([]);
  });

  it("needs nothing on the chain's first generation", async () => {
    await expect(
      record(EMPTY_CHAIN, model({ projection: BOARD }), "initial"),
    ).resolves.toBeDefined();
  });

  it("copies the source row's tenant into a tenant-scoped fold", async () => {
    const tenant = { tenancy: true } as const;
    const base = await record(EMPTY_CHAIN, model(tenant), "initial");
    const chain = await record(base, model({ ...tenant, projection: BOARD, step: FILL }), "board");
    expect(sqlOf(chain)[0]).toContain('("order", "total", "tenant_id") SELECT');
    expect(sqlOf(chain)[0]).toContain('"tenant_id" FROM "sales"."orders"');
  });
});

describe("a fill step the model cannot honour", () => {
  const problem = async (step: string, projection = BOARD): Promise<string> =>
    validateLoomModel(await buildLoomModel(model({ projection, step })))
      .filter((d) => d.code === "loom.projection-fill-invalid")
      .map((d) => d.message)
      .join("\n");

  it.each([
    ["OrderBoard later", "`later` is not a fill"],
    ["Missing empty", "no projection has that name"],
    ["OrderBoard := from Note as n select order = n.id", "keeps no single table"],
    [
      "OrderBoard := from Order as o select total = o.total, label = null",
      "'order' is not selected",
    ],
    ["OrderBoard := from Order as o select order = o.id, total = o.total", "write `label = null`"],
    [
      "OrderBoard := from Order as o select order = o.id, total = null, label = null",
      "field 'total' is required",
    ],
    ["OrderBoard := from Order as o select order = o.id, nope = o.total", "it has no field 'nope'"],
    [
      "OrderBoard := from Order as o select order = o.id, total = o.ref, label = null",
      "a column of a different type",
    ],
    [
      "OrderBoard := from Order as o select order = o.id, total = o.total, total = o.total",
      "selected twice",
    ],
    ["OrderBoard empty  OrderBoard empty", "filled more than once"],
  ])("refuses %s", async (step, why) => {
    expect(await problem(step)).toContain(why);
  });

  it("admits the two good forms", async () => {
    expect(await problem(FILL)).toBe("");
    expect(await problem("OrderBoard empty")).toBe("");
  });

  it("prints back what it parsed", async () => {
    const parsed = await parseValid(model({ projection: BOARD, step: FILL }));
    const printed = printStructural(parsed.members.find((m) => m.$type === "Migration")!);
    expect(printed).toContain(FILL);
  });
});
