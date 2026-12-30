// The columns of a value object of another context, and the values its enums take,
// where the context that stores it declares a type of the same name (#9022).

import { expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

const MODEL = `system M {
  subdomain Trade {
    context Billing has handlers {
      published enum Kind { draft, paid }
      published valueObject Total { cents: int }
      published valueObject Line { total: Total  kind: Kind }
    }
    context Sales has handlers {
      enum Kind { quote, offer }
      valueObject Total { net: int }
      aggregate Deal has crud, is optimisticallyConcurrent { kind: Kind  total: Total  line: Billing.Line }
    }
  }
  storage pg { type: postgres }
  resource s { for: Sales, kind: state, use: pg }
  deployable shop { platform: node contexts: [Sales] dataSources: [s] serves: none port: 3001 }
}`;

it("a nested foreign type keeps its own columns and values", async () => {
  const files = await generateSystemFiles(MODEL);
  const sql = [...files].find(([path]) => path.endsWith("_initial.sql"))![1];
  expect(sql).toContain('"total_net" INTEGER');
  expect(sql).toContain('"line_total_cents" INTEGER');
  expect(sql).not.toContain("line_total_net");
  expect(sql).toContain(`CHECK ("kind" IN ('quote', 'offer'))`);
  expect(sql).toContain(`CHECK ("line_kind" IN ('draft', 'paid'))`);
  const schema = files.get("shop/sales/schema.ts")!;
  expect(schema).toContain('lineTotalCents: integer("line_total_cents")');
});
