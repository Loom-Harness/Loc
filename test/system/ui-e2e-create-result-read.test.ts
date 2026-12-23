import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

/** `loom.locator-matcher-receiver` messages — an IR-phase gate since M-T5.42
 *  V15 (it used to be re-derived from syntax in `validators/match.ts`). */
async function locatorErrors(source: string): Promise<string[]> {
  const { model } = await parseString(withPlurals(source), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.locator-matcher-receiver")
    .map((d) => d.message);
}

// ---------------------------------------------------------------------------
// A `let` bound to `ui.<aggregate>.create({…})` names a row that exists — the
// form submit landed on its detail page.  Reading a field off it used to reach
// no locator at all, and `expect(<create-result>.<field>).toHaveText("…")`
// validated clean and then killed `generate system` with
// `expect requires a matcher` out of `renderExpectStmt`
// (audit 2026-09-03 F6, packet W1.4 / M-T5.27).
//
// Two halves, and both are the point:
//   • the create-result read RENDERS — the id is enough to navigate to the
//     row's detail page, which is exactly what `getById` lowers to;
//   • a receiver that genuinely cannot be a locator is REFUSED with
//     `loom.locator-matcher-receiver`, so nothing reaches the internal throw.
// ---------------------------------------------------------------------------

const src = (assertions: string): string => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      // \`has crud\` is load-bearing, not decoration: without a canonical
      // create the backends mount no \`POST /api/orders\`, the scaffold's
      // \`dropNonConstructibleNewPages\` pass deletes the \`OrderNew\` page, and
      // \`ui.orders.create(…)\` — whose Playwright lowering is List → New →
      // Detail — drives a page object for a page that was never emitted.
      // \`loom.e2e-unrouted-verb\` now refuses that model, so the fixture states
      // the create surface it always needed.
      aggregate Order is optimisticallyConcurrent, has crud {
        customerId: string
        status: string
        contains lines: OrderLine[]
        entity OrderLine { sku: string  qty: int }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  ui WebApp has scaffold(subdomains: [Sales], api: [SalesApi]) {
    api Sales: SalesApi
  }
  deployable api {
    platform: node
    contexts: [Orders]
    dataSources: [ordersState]
    serves: SalesApi
    port: 8080
  }
  deployable web {
    platform: web
    design: mantine
    targets: api
    ui: WebApp { Sales: api }
    port: 3000
  }
  test e2e "read the row the form just created" against web {
    let ord = ui.orders.create({ customerId: "c-1", status: "Draft" })
${assertions}
  }
}
`;

describe("ui e2e — a create result is a readable row", () => {
  it("lowers a field read on a create-result local to the same detail-page locator `getById` produces", async () => {
    const files = await generateSystemFiles(
      withPlurals(src(`    expect(ord.status).toHaveText("Draft")`)),
    );
    const spec = files.get("web/e2e/Shop.ui.spec.ts")!;
    expect(spec).toContain(
      'await expect((await new OrderDetailPage(page, ord.id).goto()).field("status")).toHaveText("Draft");',
    );
    // The navigation the read needs pulls its page object in with it.
    expect(spec).toContain("OrderDetailPage");
  });

  it("lowers a contained-collection read on a create-result local to the rows locator", async () => {
    const files = await generateSystemFiles(
      withPlurals(src(`    expect(ord.lines).toHaveCount(0)`)),
    );
    const spec = files.get("web/e2e/Shop.ui.spec.ts")!;
    expect(spec).toContain(
      "await expect((await new OrderDetailPage(page, ord.id).goto()).linesRows()).toHaveCount(0);",
    );
  });

  it("refuses a locator matcher whose receiver can never be a locator", async () => {
    // `id` is the page object's own property, not a rendered cell — the shape
    // that still had no locator to reach after the create-result fix.
    const hit = await locatorErrors(src(`    expect(ord.id).toHaveText("x")`));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toContain("toHaveText");
    expect(hit[0]).toContain("ord.id");
  });

  it("refuses a locator matcher on a plain value", async () => {
    expect(await locatorErrors(src(`    expect("Draft").toHaveText("Draft")`))).toHaveLength(1);
  });

  it("accepts a field read on a create-result row, negated or not", async () => {
    expect(
      await locatorErrors(
        src(
          `    expect(ord.status).toHaveText("Draft")\n    expect(ord.status).not.toHaveText("x")`,
        ),
      ),
    ).toEqual([]);
  });

  it("refuses a locator matcher in a unit test, where no row is on screen", async () => {
    const unit = `
system S {
  subdomain D { context C {
    valueObject Tag { label: string }
    aggregate Thing is optimisticallyConcurrent, has crud { name: string }
    test "agg" for Thing { expect("x").toHaveText("x") }
    test "vo" for Tag { expect("y").toBeVisible() }
  } }
}`;
    expect(await locatorErrors(unit)).toHaveLength(2);
  });
});
