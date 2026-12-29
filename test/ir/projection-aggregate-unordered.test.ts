// `loom.projection-aggregate-unordered`: `min` / `max` in a query-time
// projection over a column whose values have no order.  Postgres defines
// neither aggregate over `uuid`, `boolean` or `json`, so the read would fail
// on every request.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/index.js";

const CODE = "loom.projection-aggregate-unordered";

/** Every projection error of one projection, as `code: message`. */
async function errors(projection: string): Promise<string[]> {
  const { model, errors: syntax } = await parseString(`system S {
  subdomain Sales { context Orders has handlers {
    enum Tier { Silver Gold }
    aggregate Customer has crud { name: string }
    aggregate Order has crud {
      code: string
      paid: bool
      shipped: bool?
      customer: Customer id
      referrer: Customer id?
      ticket: guid
      extra: json
      tier: Tier
      placedAt: datetime
      due: date
      lines: int
      sold: long
      weight: decimal
      total: money
    }
    ${projection}
  } }
  api Api has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node contexts: [Orders] dataSources: [st] serves: Api port: 3000 }
}`);
  expect(syntax).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error" && d.code?.startsWith("loom.projection-"))
    .map((d) => `${d.code}: ${d.message}`);
}

describe(CODE, () => {
  for (const [column, type] of [
    ["paid", "bool"],
    ["shipped", "bool"],
    ["customer", "Customer id"],
    ["referrer", "Customer id"],
    ["id", "Order id"],
    ["ticket", "guid"],
    ["extra", "json"],
  ]) {
    for (const op of ["min", "max"]) {
      it(`refuses ${op} over the ${type} column '${column}', whole-table and grouped`, async () => {
        const whole = await errors(
          `projection P { v: ${type}?  from Order as o  select v = ${op}(o.${column}) }`,
        );
        expect(whole).toHaveLength(1);
        expect(whole[0]).toContain(`${CODE}: projection 'P': 'select v = ${op}(…)'`);
        expect(whole[0]).toContain(`'${type}' column`);
        const grouped = await errors(
          `projection P { tier: Tier  v: ${type}?  from Order as o  group by o.tier  select tier = o.tier, v = ${op}(o.${column}) }`,
        );
        expect(grouped).toHaveLength(1);
        expect(grouped[0]).toContain(CODE);
      });
    }
  }

  it("refuses it once, with no advice to declare the field optional", async () => {
    const found = await errors("projection P { from Order as o  select v = max(o.paid) }");
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(CODE);
  });

  it("is silent for a column whose values have an order", async () => {
    expect(
      await errors(`projection P {
        a: string?  b: Tier?  c: datetime?  d: date?  e: int  f: long  g: decimal  h: money
        from Order as o
        select a = min(o.code), b = max(o.tier), c = max(o.placedAt), d = min(o.due),
               e = max(o.lines), f = min(o.sold), g = max(o.weight), h = max(o.total)
      }`),
    ).toEqual([]);
  });

  it("is silent for a bool or an id that is grouped by or filtered on", async () => {
    expect(
      await errors(
        "projection P { paid: bool  customer: Customer id  n: int  from Order as o where o.paid  group by o.paid, o.customer  select paid = o.paid, customer = o.customer, n = count() }",
      ),
    ).toEqual([]);
  });
});
