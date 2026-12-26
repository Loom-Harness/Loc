// A `migration` block the baseline model already carries has run, so
// `ddd diff` against that model does not list its data steps again.

import { describe, expect, it } from "vitest";
import { diff } from "../../src/api/evolve.js";
import { asRoot } from "../_helpers/versioned.js";

const model = (extra: string, blocks: string) =>
  asRoot(`system Shop {
  subdomain Sales {
    context Orders has handlers {
      enum Status { Active, Retired }
      aggregate Product { sku: string  status: Status ${extra} }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: none, port: 3000 }
}
${blocks}
`);

const RENAME = 'migration "drop-discontinued" { Status.Discontinued -> Active }';
const SQL = 'migration "backfill-sku" { sql "UPDATE orders.products SET sku = upper(sku)" }';

const steps = async (current: string, baseline: string): Promise<string[]> => {
  const report = await diff(current, baseline);
  expect(report.ok, JSON.stringify(report.diagnostics)).toBe(true);
  return report.migrations.flatMap((m) => m.steps.map((s) => s.sql));
};

describe("ddd diff and the baseline's migration blocks", () => {
  it("lists no step for an unchanged model", async () => {
    const same = model("", `${RENAME}\n${SQL}`);
    expect(await steps(same, same)).toEqual([]);
  });

  it("lists only the structural step beside an already-applied block", async () => {
    const sql = await steps(model("barcode: string?", RENAME), model("", RENAME));
    expect(sql).toHaveLength(1);
    expect(sql[0]).toContain("ADD COLUMN");
  });

  it("still lists a block the baseline does not carry", async () => {
    const sql = await steps(model("", `${RENAME}\n${SQL}`), model("", RENAME));
    expect(sql).toEqual(["UPDATE orders.products SET sku = upper(sku);"]);
  });
});
