// An optional scalar handler param bound from the query string parses with the
// inner type's query schema and may be absent — the same decode the required
// param gets.  It fell through to `z.string()`, so `min: decimal?` reached the
// handler as `string | null` and a criterion read typed `number | null`
// refused it (TS2345 under the generated project's `tsc --noEmit`).

import { beforeAll, describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system S {
  subdomain D { context Shop has handlers {
    aggregate Item is optimisticallyConcurrent, has crud { sku: string  qty: int  cap: decimal }
    criterion CapAbove(min: decimal?) of Item = this.cap > min
    criterion QtyAbove(n: int?) of Item = this.qty > n
    query ListCap { min: decimal? }
    queryHandler ListCap(q: ListCap): Item[] { let r = Item.all(CapAbove(q.min))  return r }
    query ListQty { n: int? }
    queryHandler ListQty(q: ListQty): Item[] { let r = Item.all(QtyAbove(q.n))  return r }
  }}
  api A has routes(of: D) {
    route GET "/cap" send Shop.ListCap
    route GET "/qty" send Shop.ListQty
  }
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable api { platform: node, contexts: [Shop], dataSources: [st], serves: A, port: 3000 }
}
`;

let routes: string;
let dispatch: string;
beforeAll(async () => {
  const files = await generateSystemFiles(withPlurals(SRC));
  routes = files.get("api/a/routes.ts") ?? "";
  dispatch = files.get("api/shop/dispatch.ts") ?? "";
}, 120_000);

describe("node: an optional query param decodes like the required one", () => {
  it.each([
    [
      "decimal?",
      'min: z.preprocess((v) => (v === "" ? Number.NaN : v), z.coerce.number({ error: "Expected a number." })).optional()',
    ],
    [
      "int?",
      'n: z.preprocess((v) => (v === "" ? Number.NaN : v), z.coerce.number({ error: "Expected an integer." }).int({ error: "Expected an integer." }).min(-2147483648, "Integer out of range").max(2147483647, "Integer out of range").openapi({ format: "int32" })).optional()',
    ],
  ])("%s parses with the inner query schema, absent allowed", (_t, schema) => {
    expect(routes).toContain(`query: z.object({ ${schema} })`);
  });

  it("binds the parsed value (or null) and hands it to the criterion read", () => {
    expect(routes).toContain("min: (queryParams.min == null ? null : queryParams.min)");
    expect(dispatch).toContain("await items.findCapAbove(q.min);");
    expect(routes).not.toContain("min: z.string()");
  });
});
