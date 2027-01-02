// A required value object, or a required part of one, added to a table that has
// rows: the backfill step that names it applies, and what it cannot fill is refused.

import { afterEach, describe, expect, it } from "vitest";
import { migrationUnits } from "../../src/generator/typescript/emit/migrations.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import {
  chainMigrations,
  EMPTY_CHAIN,
  type MigrationChain,
} from "../../src/system/migration-chain.js";
import { recordPendingMigrations } from "../../src/system/migration-diff.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { type Pglite, pglite } from "../_helpers/pglite.js";

interface Parts {
  values?: string;
  fields?: string;
  step?: string;
  platform?: string;
  more?: string;
}

const model = ({ values, fields, step, platform = "node", more }: Parts = {}): string => `
${step ? `migration "step" { ${step} }` : ""}
system Acme {
  subdomain Stock {
    context Stock has handlers {
      ${values ?? ""}
      aggregate Warehouse { code: string  ${fields ?? ""} }
    }
    ${more ? "context Other has handlers { aggregate Thing { code: string } }" : ""}
  }
  storage pg { type: postgres }
  resource st { for: Stock, kind: state, use: pg }
  ${more ? "resource ot { for: Other, kind: state, use: pg }" : ""}
  deployable api { platform: ${platform}, serves: none, contexts: [Stock${more ? ", Other" : ""}], resources: [st${more ? ", ot" : ""}], port: 4000 }
}
language Domain { term Warehouse { plural: Warehouses } term Thing { plural: Things } }`;

const ADDRESS = `valueObject Geo { lat: decimal  zone: string = "utc" }
  valueObject Address { street: string  city: string = "Vilnius"  geo: Geo  note: string? }`;

const record = async (
  chain: MigrationChain,
  src: string,
  name: string,
): Promise<MigrationChain> => ({
  entries: [
    ...chain.entries,
    ...recordPendingMigrations(await buildLoomModel(src), chain, {
      name,
      now: `2027010${chain.entries.length + 1}000000`,
      allowDestructive: true,
    }),
  ],
});

/** What phase ⑦ says of the step of `parts`. */
const refusals = async (parts: Parts): Promise<(string | undefined)[]> =>
  validateLoomModel(await buildLoomModel(model(parts)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code);

describe("a value object added to a table with rows", () => {
  let db: Pglite | undefined;
  afterEach(() => db?.close());

  /** Applies `first`, stores a row by `insert`, applies `then`, and reads the rows. */
  const rowsAfter = async (first: string, insert: string, then: string): Promise<unknown[]> => {
    db = await pglite();
    const before = await record(EMPTY_CHAIN, first, "initial");
    const after = await record(before, then, "next");
    const files = (chain: MigrationChain) =>
      migrationUnits(chainMigrations(chain).filter((m) => m.chain === "context"));
    const applied = files(before);
    for (const u of applied) await db.exec(u.sql);
    await db.query(insert);
    for (const u of files(after).slice(applied.length))
      for (const stmt of u.sql.split("--> statement-breakpoint")) await db.exec(stmt);
    return (await db.query("select * from stock.warehouses")).rows;
  };

  it("fills each part from the construction, a default or a sibling", async () => {
    const rows = await rowsAfter(
      model(),
      "insert into stock.warehouses (id, code) values (gen_random_uuid(), 'W1')",
      model({
        values: ADDRESS,
        fields: "address: Address",
        step: "Warehouse.address := Address { street: code, geo: Geo { lat: 1.5 } }",
      }),
    );
    expect(rows).toMatchObject([
      {
        address_street: "W1",
        address_city: "Vilnius",
        address_geo_lat: "1.5",
        address_geo_zone: "utc",
        address_note: null,
      },
    ]);
    await expect(
      db!.query("insert into stock.warehouses (id, code) values (gen_random_uuid(), 'W2')"),
    ).rejects.toThrow(/null value/);
  }, 120_000);

  it("fills a part added to a stored value object, and leaves the others", async () => {
    const rows = await rowsAfter(
      model({ values: "valueObject Address { street: string }", fields: "address: Address" }),
      "insert into stock.warehouses (id, code, address_street) values (gen_random_uuid(), 'W1', 'Old')",
      model({
        values: `valueObject Address { street: string  city: string  zone: string = "utc" }`,
        fields: "address: Address",
        step: `Warehouse.address := Address { street: "unused", city: code }`,
      }),
    );
    expect(rows).toMatchObject([
      { address_street: "Old", address_city: "W1", address_zone: "utc" },
    ]);
  }, 120_000);
});

describe("without a step", () => {
  it("names the step to write", async () => {
    const chain = await record(EMPTY_CHAIN, model(), "initial");
    await expect(
      record(chain, model({ values: ADDRESS, fields: "address: Address" }), "next"),
    ).rejects.toThrow('migration "backfill-address" { Warehouse.address := Address { … } }');
  });

  it("a part with a constant default needs none", async () => {
    const list = (parts: string) =>
      model({ values: `valueObject Tax { ${parts} }`, fields: "main: Tax  taxes: Tax[]" });
    const chain = await record(EMPTY_CHAIN, list("rate: int"), "initial");
    const next = await record(chain, list('rate: int  name: string = "vat"'), "next");
    const added = next.entries
      .at(-1)!
      .steps.flatMap((s) => (s.op === "addColumn" ? [[s.column.name, s.column.default]] : []));
    expect(added.sort()).toEqual([
      ["main_name", "'vat'"],
      ["name", "'vat'"],
    ]);
  });
});

describe("a step that cannot fill the value object", () => {
  const step = (fields: string, value: string, platform?: string) =>
    refusals({ values: ADDRESS, fields, step: `Warehouse.address := ${value}`, platform });
  const whole = `Address { street: "a", geo: Geo { lat: 1.0 } }`;

  it("is accepted where it can", async () => {
    expect(await step("address: Address", whole)).toEqual([]);
  });
  it("is refused for an optional one, which is absent in every row", async () => {
    expect(await step("address: Address?", whole)).toEqual(["loom.backfill-target-invalid"]);
  });
  it("is refused where a frozen backend hosts the context", async () => {
    expect(await step("address: Address", whole, "java")).toContain("loom.backfill-target-invalid");
  });
  it("is refused when the parts are not written out", async () => {
    expect(await step("address: Address  old: Address", "old")).toEqual([
      "loom.migration-expr-invalid",
    ]);
  });
  it("is refused for a part that may be null in a required column", async () => {
    await expect(
      step("address: Address  nick: string?", "Address { street: nick, geo: Geo { lat: 1.0 } }"),
    ).rejects.toThrow("'street' of 'Address' expects 'string' but got 'string?'");
  });
  it("is refused when a part of an optional value reads the row", async () => {
    expect(
      await refusals({
        values: `valueObject Geo { lat: string  lon: string }
          valueObject Place { name: string  geo: Geo? }`,
        fields: "place: Place",
        step: `Warehouse.place := Place { name: code, geo: Geo { lat: code, lon: code } }`,
      }),
    ).toEqual(["loom.migration-expr-invalid", "loom.migration-expr-invalid"]);
  });
});

it("a block of sql steps alone says which context it lacks", async () => {
  const chain = await record(EMPTY_CHAIN, model({ more: "x" }), "initial");
  await expect(
    record(chain, model({ more: "x", fields: "n: int = 0", step: 'sql "select 1"' }), "next"),
  ).rejects.toMatchObject({ code: "loom.migration-sql-scope" });
});
