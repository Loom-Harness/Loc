// `loom.projection-aggregate-not-numeric`: `sum` / `avg` in a query-time
// projection over a column that is no number.  Postgres defines neither
// aggregate over text, `boolean`, `uuid` or an instant, so the read would fail
// on every request.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/index.js";

const CODE = "loom.projection-aggregate-not-numeric";

async function check(projection: string, context = "has handlers") {
  const { model, errors: syntax } = await parseString(`system S {
  subdomain Sales { context Orders ${context} {
    enum Tier { Silver Gold }
    aggregate Customer has crud { name: string }
    aggregate Order has crud {
      code: string
      note: string?
      paid: bool
      customer: Customer id
      ticket: guid
      extra: json
      tier: Tier
      placedAt: datetime
      due: date
      lines: int
      spare: int?
      sold: long
      weight: decimal
      total: money
      price: Money
    }
    ${projection}
  } }
  api Api has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node contexts: [Orders] dataSources: [st] serves: Api port: 3000 }
}`);
  expect(syntax).toEqual([]);
  const loom = enrichLoomModel(lowerModel(model));
  const errors = validateLoomModel(loom)
    .filter((d) => d.severity === "error" && d.code?.startsWith("loom.projection-"))
    .map((d) => `${d.code}: ${d.message}`);
  return { loom, errors };
}

describe(CODE, () => {
  for (const [column, type] of [
    ["code", "string"],
    ["note", "string"],
    ["paid", "bool"],
    ["customer", "Customer id"],
    ["id", "Order id"],
    ["ticket", "guid"],
    ["extra", "json"],
    ["tier", "Tier"],
    ["placedAt", "datetime"],
    ["due", "date"],
  ]) {
    for (const op of ["sum", "avg"]) {
      it(`refuses ${op} over the ${type} column '${column}', whole-table and grouped`, async () => {
        const row = op === "avg" ? "decimal" : `${type}?`;
        const whole = await check(
          `projection P { v: ${row}  from Order as o  select v = ${op}(o.${column}) }`,
        );
        expect(whole.errors).toHaveLength(1);
        expect(whole.errors[0]).toContain(`${CODE}: projection 'P': 'select v = ${op}(…)'`);
        expect(whole.errors[0]).toContain(`'${type}' column`);
        const grouped = await check(
          `projection P { lines: int  v: ${row}  from Order as o  group by o.lines  select lines = o.lines, v = ${op}(o.${column}) }`,
        );
        expect(grouped.errors).toHaveLength(1);
        expect(grouped.errors[0]).toContain(CODE);
      });
    }
  }

  it("refuses it once, with no advice to declare the field optional", async () => {
    const { errors } = await check("projection P { from Order as o  select v = sum(o.code) }");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(CODE);
  });

  it("is silent for every number column, and the amount of a Money", async () => {
    const { errors } = await check(`projection P {
        a: int  b: long  c: decimal  d: money  e: int  f: money
        g: decimal  h: decimal  i: decimal  j: money  k: decimal  l: money
        from Order as o
        select a = sum(o.lines), b = sum(o.sold), c = sum(o.weight), d = sum(o.total),
               e = sum(o.spare), f = sum(o.price.amount),
               g = avg(o.lines), h = avg(o.sold), i = avg(o.weight), j = avg(o.total),
               k = avg(o.spare), l = avg(o.price.amount)
      }`);
    expect(errors).toEqual([]);
  });

  it("is silent for the sums a dashboard writes", async () => {
    const { loom, errors } = await check("", "has handlers, dashboard");
    const totals = allContexts(loom)
      .flatMap((c) => c.projections)
      .find((p) => p.name === "OrderTotals");
    expect(totals?.query?.selects?.map((s) => s.field)).toEqual([
      "rowCount",
      "linesSum",
      "soldSum",
      "weightSum",
      "totalSum",
    ]);
    expect(errors).toEqual([]);
  });
});
