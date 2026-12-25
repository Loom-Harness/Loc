// The pooled `domain/repository-ports.ts` narrows its imports to the domain
// types the member signatures reference.  A criterion read with a `money` /
// `decimal` parameter spells `Decimal` in its port signature, so the port file
// must import it — without it the generated Hono project fails `tsc` with
// `TS2304: Cannot find name 'Decimal'`.  This pins the import where the fast
// suite runs, and its absence when no signature needs it (an unused import
// fails the generated-code lint gate).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const withMoneyFind = `
system Shop {
  subdomain Sales {
    context Catalog has handlers {
      aggregate Product is optimisticallyConcurrent, has crud {
        name: string
        price: money
      }
      criterion ProductsByFloorPrice(whole: money) of Product = this.price.floor() == whole
      query ListByFloorPrice { whole: money }
      queryHandler ListByFloorPrice(q: ListByFloorPrice): Product[] {
        let r = Product.all(ProductsByFloorPrice(q.whole))
        return r
      }
    }
  }
  api ShopApi has routes(of: Sales)
  storage primary { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [Catalog]
    dataSources: [catalogState]
    serves: ShopApi
    port: 4000
  }
}
`;

const withoutMoneyFind = withMoneyFind
  .replace(
    "criterion ProductsByFloorPrice(whole: money) of Product = this.price.floor() == whole",
    "criterion ProductsByName(q: string) of Product = this.name == q",
  )
  .replace("query ListByFloorPrice { whole: money }", "query ListByFloorPrice { whole: string }")
  .replace(
    "ListByFloorPrice(q: ListByFloorPrice): Product[] {\n        let r = Product.all(ProductsByFloorPrice(q.whole))",
    "ListByFloorPrice(q: ListByFloorPrice): Product[] {\n        let r = Product.all(ProductsByName(q.whole))",
  );

function portsFile(files: Map<string, string>): string {
  const key = [...files.keys()].find((k) => k.endsWith("catalog/repository-ports.ts"));
  if (!key) throw new Error("no repository-ports.ts emitted");
  return files.get(key)!;
}

describe("Hono repository ports — a money read parameter imports Decimal", () => {
  it("imports the decimal.js type when a port signature spells Decimal", async () => {
    const src = portsFile(await generateSystemFiles(withMoneyFind));
    expect(src).toContain(
      "findProductsByFloorPrice(whole: Decimal, page?: { offset?: number; limit?: number }): Promise<StoredProduct[]>;",
    );
    expect(src).toContain('import type Decimal from "decimal.js";');
  });

  it("does not import it when no signature needs it", async () => {
    expect(withoutMoneyFind).not.toContain("whole: money");
    const src = portsFile(await generateSystemFiles(withoutMoneyFind));
    expect(src).toContain("findProductsByName(q: string");
    expect(src).not.toMatch(/\bDecimal\b/);
  });
});
