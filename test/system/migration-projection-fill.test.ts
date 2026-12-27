// The initial fill of a folded projection new to a recorded chain: its fold
// sees only events raised from then on, so `migrate add` asks what it starts
// with (`src/ir/plan/projection-fill.ts`).  That the fill runs on a database is
// proved by the initial-fill cell of `test/e2e/migration-evolution.test.ts`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { EMPTY_CHAIN, type MigrationChain } from "../../src/system/migration-chain.js";
import { recordPendingMigrations } from "../../src/system/migration-diff.js";
import type { MigrationWarning } from "../../src/system/migrations-builder.js";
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
  ${opts.tenancy ? "user { id: string  tenantId: Org id }  auth { provider: keycloak  enforcement: opt }" : ""}
  subdomain Core {
    ${opts.tenancy ? "tenancy using Org\n    context Orgs has handlers { aggregate Org { name: string } }" : ""}
    context Sales has ${opts.tenancy ? "multitenancy, " : ""}handlers {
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
      'INSERT INTO "sales"."order_board" ("order_id", "total") SELECT "id", ("total" * 2) FROM "sales"."order" WHERE ("total" > 0)',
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
    expect(sqlOf(chain)[0]).toContain('("order_id", "total", "tenant_id") SELECT');
    expect(sqlOf(chain)[0]).toContain('"tenant_id" FROM "sales"."order"');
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

// A new FIELD on a projection that already holds rows: each old row gets the
// value the fill computes from the stored row under its key, else what a new
// row starts with.
describe("a field added to a folded projection a chain already records", () => {
  const WIDE = `projection OrderBoard keyed by order {
        order: Order id
        total: int = 0
        label: string?
        seen: int
        ref: string = "none"
        stamped: datetime = now()
        note: string?
        on(e: OrderPlaced) { total := e.total }
      }`;
  const base = () => record(EMPTY_CHAIN, model({ projection: BOARD }), "initial");
  const updates = async (step?: string): Promise<string[]> =>
    sqlOf(await record(await base(), model({ projection: WIDE, step }), "wider")).filter((s) =>
      s.startsWith("UPDATE"),
    );

  it("starts old rows where a new row starts, and leaves an optional field empty", async () => {
    expect(await updates()).toEqual([
      'UPDATE "sales"."order_board" SET "seen" = 0 WHERE "seen" IS NULL',
      'UPDATE "sales"."order_board" SET "stamped" = now() WHERE "stamped" IS NULL',
    ]);
  });

  it("says which fields start at their start value", async () => {
    const warnings: MigrationWarning[] = [];
    recordPendingMigrations(await buildLoomModel(model({ projection: WIDE })), await base(), {
      name: "wider",
      now: "20261222000000",
      warnings,
    });
    expect(warnings.map((w) => w.code)).toContain("loom.migration-projection-column-start");
    expect(warnings.map((w) => w.message).join()).toContain("'seen', 'ref', 'stamped'");
  });

  it("copies from the source first and starts only what it did not reach", async () => {
    const sql = await updates(
      "OrderBoard := from Order as o where o.total > 0 select order = o.id, total = o.total, label = null, seen = o.total * 2, ref = o.ref, stamped = now(), note = o.ref",
    );
    const from =
      'FROM "sales"."order" AS "__src" WHERE ("id") = "sales"."order_board"."order_id" AND (("total" > 0))';
    expect(sql).toContain(
      `UPDATE "sales"."order_board" SET "seen" = (SELECT ("total" * 2) ${from} LIMIT 1) WHERE EXISTS (SELECT 1 ${from})`,
    );
    expect(sql).toContain('UPDATE "sales"."order_board" SET "seen" = 0 WHERE "seen" IS NULL');
    // An optional field is computed too, and nothing else is written to it.
    expect(sql.filter((s) => s.includes('SET "note"'))).toHaveLength(1);
  });
});

describe("a fold that also takes shared events", () => {
  const RENAMED = "on(e: Orgs.Renamed) { label := e.label }";
  const shared = (o: { step?: string; name?: string; events?: string } = {}): string => `
${o.step ? `migration "add-board" { ${o.step} }` : ""}
system Shop {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Orgs has handlers {
      aggregate Org { name: string }
      published event Renamed { org: Org id  label: string }
    }
    context Sales has multitenancy, handlers {
      event OrderPlaced { org: Orgs.Org id, total: int }
      aggregate Order { total: int  org: Orgs.Org id }
      ${
        o.name === undefined
          ? ""
          : `projection ${o.name} keyed by org {
        org: Orgs.Org id
        total: int
        ${o.events === "" ? "" : 'label: string = "none"'}
        on(e: OrderPlaced) { total := e.total }
        ${o.events ?? RENAMED}
      }`
      }
    }
  }
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  resource orgs { for: Orgs, kind: state, use: pg }
  deployable api { platform: node, serves: none, contexts: [Sales, Orgs], dataSources: [st, orgs], tenant: user.tenantId, auth: required, port: 3000 }
}`;
  const FILLED = "Tally := from Order as o select org = o.org, total = o.total";

  /** What `migrate add` records for `src` after `before`, and what it says. */
  const step = async (before: string, src: string) => {
    const warnings: MigrationWarning[] = [];
    const base = await record(EMPTY_CHAIN, before, "initial");
    const added = recordPendingMigrations(await buildLoomModel(src), base, {
      name: "board",
      now: "20261223000000",
      allowDestructive: true,
      warnings,
    }).flatMap((e) => e.steps);
    return {
      created: added.flatMap((s) =>
        s.op === "createTable" && !s.table.name.startsWith("__") ? [s.table.name] : [],
      ),
      renamed: added.flatMap((s) => (s.op === "renameTable" ? [`${s.from} -> ${s.to}`] : [])),
      sql: added.flatMap((s) => (s.op === "sqlExec" ? [s.sql] : [])),
      said: warnings.map((w) => w.message),
    };
  };

  it("creates both tables, fills the tenants' one and says what the other misses", async () => {
    const r = await step(shared(), shared({ name: "Tally", step: FILLED }));
    expect(r.created.sort()).toEqual(["tally", "tally_shared"]);
    expect(r.sql).toEqual([
      'INSERT INTO "sales"."tally" ("org_id", "total", "tenant_id") SELECT "org_id", "total", "tenant_id" FROM "sales"."order"',
    ]);
    expect(r.said).toHaveLength(1);
    expect(r.said[0]).toContain("field(s) 'label' of projection 'Tally' are filled by shared");
  });

  it("says nothing when the projection starts empty on purpose", async () => {
    const r = await step(shared(), shared({ name: "Tally", step: "Tally empty" }));
    expect(r.created.sort()).toEqual(["tally", "tally_shared"]);
    expect([r.sql, r.said]).toEqual([[], []]);
  });

  it("adds the shared table to a fold that holds rows already, and says so", async () => {
    const r = await step(shared({ name: "Tally", events: "" }), shared({ name: "Tally" }));
    expect(r.created).toEqual(["tally_shared"]);
    expect(r.said).toHaveLength(1);
  });

  it("refuses a fill that names a field its shared events fill", async () => {
    const src = shared({ name: "Tally", step: `${FILLED}, label = o.total` });
    const said = validateLoomModel(await buildLoomModel(src))
      .filter((d) => d.code === "loom.projection-fill-invalid")
      .map((d) => d.message);
    expect(said.join()).toContain("field 'label' is filled by shared events");
  });

  it("renames both tables, and only the one that exists", async () => {
    const to = shared({ name: "Totals", step: "Tally -> Totals" });
    const both = await step(shared({ name: "Tally" }), to);
    expect(both.renamed.sort()).toEqual(["tally -> totals", "tally_shared -> totals_shared"]);
    const one = await step(shared({ name: "Tally", events: "" }), to);
    expect([one.renamed, one.created]).toEqual([["tally -> totals"], ["totals_shared"]]);
  });
});
