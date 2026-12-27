// Which amounts a page rounds before it sends them.  The server refuses the digits
// a type does not hold, so an amount the page computed is cut to the parameter's
// size, and a record's own value goes as it was read.  The rounding itself runs in
// `money-schema-runtime.test.ts`; the call's wiring is read off the text because no
// booted tier sends a computed amount from a page.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SOURCE = withPlurals(`system Fx {
  subdomain Trading { context Rates has handlers {
    aggregate Rate has crud {
      fx: decimal(28, 10)
      price: money
      operation reprice(by: decimal(28, 10), to: money) { fx := by  price := to }
    }
    criterion Over(floor: decimal(28, 10)) of Rate = fx > floor
    query Above { floor: decimal(28, 10) }
    queryHandler Above(q: Above): Rate[] { return Rate.all(Over(q.floor)) }
  } }
  api RatesApi has routes(of: Trading) { route GET "/above" send Rates.Above }
  storage primary { type: postgres }
  resource ratesState { for: Rates, kind: state, use: primary }
  deployable d { platform: node, contexts: [Rates], dataSources: [ratesState], serves: RatesApi, port: 3000 }
  ui Web {
    framework: react
    page Copy(id: Rate id) {
      route: "/copy/:id"  title: "Copy"
      action go(r: Rate) {
        match await RatesApi.repriceRate(id: id, by: r.fx, to: r.price * 1.195) { Ok => toast("ok"), else => toast("no") }
      }
      body: QueryView { of: RatesApi.getRateById(id: id), data: r => Button { "Copy", onClick: e => go(r) } }
    }
    page Floor(floor: decimal(28, 10)) {
      route: "/floor/:floor"  title: "Floor"
      body: For { RatesApi.above(floor: floor), a => Text { a.id } }
    }
  }
  deployable w { platform: web design: shadcn targets: d ui: Web { RatesApi: d } port: 3001 }
}`);

describe("an amount a page sends", () => {
  it("is cut to the parameter's size when the page computed it", async () => {
    const files = await generateSystemFiles(SOURCE);
    expect(files.get("w/src/pages/copy.tsx")).toContain(
      "{ by: r.fx, to: sentDecimal(Decimal.mul(r.price, 1.195), 19, 4) }",
    );
    expect(files.get("w/src/api/routes.ts")).toContain("sentDecimal(floor, 28, 10)");
    expect(files.get("w/src/lib/schemas.ts")).toContain("export function sentDecimal");
  });
});
