// `loom.column-name-collision`: two members of one table stored in one column are
// refused, and the columns the check lists are the ones the migration builder
// derives, table for table over the corpus, so the refusal cannot drift from the
// tables it is about.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contextHosts } from "../../src/ir/plan/migration-chains.js";
import { columnNamingOf, withColumnNaming } from "../../src/ir/util/column-name.js";
import { withUniqueNames } from "../../src/ir/util/renamed-declarations.js";
import { tableColumnsOf } from "../../src/ir/validate/checks/column-name-checks.js";
import { buildMigrations } from "../../src/system/migrations-builder.js";
import { memorySnapshotStore } from "../../src/system/snapshot.js";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";
import { validate } from "../_helpers/versioned.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

const system = (body: string, platform = "node") => `
system R {
  subdomain S { context C has handlers {
${body}
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: ${platform}, contexts: [C], dataSources: [st], port: 3000, serves: none }
}`;

async function clashes(body: string, platform?: string): Promise<string[]> {
  const res = await validate(system(body, platform));
  return res.diagnostics
    .filter((d) => d.code === "loom.column-name-collision")
    .map((d) => d.message.split(" — ")[0]!);
}

describe("loom.column-name-collision", () => {
  it("names both fields and the column", async () => {
    expect(
      await clashes(`aggregate Customer { name: string }
        aggregate Order { customer: Customer id  customerId: string }`),
    ).toEqual([
      "aggregate 'Order': 'customer' and 'customerId' are both stored in column 'customer_id' of 'order'",
    ]);
  });

  it("refuses a part's field on the key to its owner", async () => {
    expect(
      await clashes(`aggregate Order { code: string  contains lines: Line[]
        entity Line { order: Order id  sku: string } }`),
    ).toEqual([
      "entity 'Line' of aggregate 'Order': the key of its 'Order' and 'order' are both stored in column 'order_id' of 'line'",
    ]);
  });

  it("refuses two names that Postgres cuts to one", async () => {
    const long = "theAddressWeSendTheYearlyStatementOfTheAccountToUnlessToldOtherwise";
    expect(
      await clashes(`aggregate Order { ${long}First: string  ${long}Second: string }`),
    ).toEqual([
      `aggregate 'Order': '${long}First' and '${long}Second' are both stored in column 'the_address_we_send_the_yearly_statement_of_the_account_to_unle' of 'order'`,
    ]);
  });

  it("refuses a value object's member on another field", async () => {
    expect(
      await clashes(`aggregate Country { name: string }
        valueObject Address { country: Country id  city: string }
        aggregate Order { ship: Address  shipCountryId: string }`),
    ).toEqual([
      "aggregate 'Order': 'ship.country' and 'shipCountryId' are both stored in column 'ship_country_id' of 'order'",
    ]);
  });

  it("refuses one field name that two subtypes of a shared table store differently", async () => {
    const pair = (one: string, two: string) =>
      clashes(`aggregate Cust { name: string }  enum Hue { red }  enum Tone { low }
        abstract aggregate Doc { no: string }
        aggregate Inv extends Doc { ${one} }
        aggregate Two extends Doc { ${two} }`);
    expect(await pair("ref: Cust id", "ref: Inv id")).toEqual([
      "'ref' is 'Cust id' in 'Inv' and 'Inv id' in 'Two', and both are stored in the shared table of 'Doc', where one field name is one column. Rename one of the fields, or store the subtypes in tables of their own (`inheritanceUsing: { Doc: ownTable }`).",
    ]);
    expect(await pair("size: int", "size: string")).toHaveLength(1);
    expect(await pair("hue: Hue", "hue: Tone")).toHaveLength(1);
    // The same column in both, and a list, which has none.
    expect(await pair("ref: Cust id", "ref: Cust id?")).toEqual([]);
    expect(await pair("refs: Cust id[]", "refs: string")).toEqual([]);
  });

  it("asks for the names of the backend that owns the table", async () => {
    // A frozen backend stores the reference as `customer`.
    expect(
      await clashes(
        `aggregate Customer { name: string }
        aggregate Order { customer: Customer id  customerId: string }`,
        "java",
      ),
    ).toEqual([]);
  });

  it("lists the columns the migration derives, over the corpus", async () => {
    let tables = 0;
    const wrong: string[] = [];
    const fixtures = readdirSync(join(REPO_ROOT, "test/fixtures/corpus"))
      .filter((f) => f.endsWith(".ddd"))
      .map((f) => f.slice(0, -4));
    for (const name of fixtures) {
      const model = await buildLoomModelUnchecked(
        corpusSourceFor(name, "node"),
        "the corpus manifest names the fixtures node refuses",
      );
      for (const sys of model.systems) {
        const built = new Map(
          buildMigrations(sys, memorySnapshotStore()).flatMap((d) =>
            d.next.tables.map((t) => [`${d.module}.${t.name}`, t] as const),
          ),
        );
        const hosts = contextHosts(sys);
        // As the validator reads them: each of two namesakes by a name of its own.
        for (const ctx of withUniqueNames(sys).subdomains.flatMap((s) => s.contexts)) {
          const host = sys.deployables.find((d) => d.name === hosts.get(ctx.name));
          if (!host) continue;
          for (const t of withColumnNaming(columnNamingOf(host), () => tableColumnsOf(ctx))) {
            const real = built.get(`${ctx.name}.${t.table}`);
            if (!real) continue;
            tables++;
            const listed = [...new Set(t.columns.map((c) => c.column))].sort().join();
            const derived = real.columns
              .filter((c) => !c.name.startsWith("__") && c.valueArrayChildTable === undefined)
              .map((c) => c.name)
              .sort()
              .join();
            if (listed !== derived) wrong.push(`${name} ${t.table}: ${listed} | ${derived}`);
          }
        }
      }
    }
    expectReach("tables compared", tables, 700);
    expect(wrong).toEqual([]);
  }, 300_000);
});
