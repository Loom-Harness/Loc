// A `money` cell inside a REPEATABLE ROW — `valueObject LineItem { sku: string
// price: money }` + `items: LineItem[]` on a form.
//
// A money row is a SECOND money renderer in the pack: the flat field goes
// through `field-input-money.hbs`, a row cell through `field-input-array.hbs`'s
// row arms, which render the same single-field template at the row path.  The
// contract is the flat field's: the cell holds the TEXT the user typed (seeded
// `"0"` on a fresh row) and the request schema parses it by the form text rule
// (`src/ir/plan/form-text.ts`) — no `Decimal` is built in the template, and the
// cell never falls through to the generic string arm.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYSTEM = bindUiApis(`
system S {
  subdomain D {
    context C has handlers {
      valueObject LineItem { sku: string  qty: int  price: money }
      aggregate Order is optimisticallyConcurrent, has crud {
        reference: string
        items: LineItem[]
      }
    }
  }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui W {
    framework: react
    page NewOrder {
      route: "/new"
      body: Stack { CreateForm { Api.createOrder } }
    }
  }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
  deployable web { platform: web, targets: api, ui: W, port: 3001, design: shadcn }
}
`);

async function page(): Promise<string> {
  const files = await generateSystemFiles(SYSTEM);
  const found = [...files].find(([k]) => /\/src\/pages\/new-order\.tsx$/.test(k))?.[1];
  expect(found, `no page emitted: ${[...files.keys()].join(", ")}`).toBeDefined();
  return found!;
}

describe("money in a row group — react/shadcn", () => {
  it('seeds a fresh row\'s money cell with the text "0"', async () => {
    const src = await page();
    // The `append(...)` seed.
    expect(src).toContain('price: "0"');
    // Non-money cells keep their own seeds.
    expect(src).toContain('sku: ""');
    expect(src).toContain("qty: 0");
  });

  it("routes the money cell through the money arm, holding the typed text", async () => {
    const src = await page();
    // The pack's `field-input-money` input bound at the row path.
    expect(src).toContain("name={`items.${index}.price`}");
    expect(src).not.toContain("register(`items.${index}.price`");
    // The money arm's decimal keyboard; no Decimal is built from the text.
    expect(src).toContain('inputMode="decimal"');
    expect(src).not.toContain("new Decimal(");
    // A money cell is never a JS number: no `valueAsNumber` registration.
    expect(src).not.toMatch(/items\.\$\{index\}\.price`?, \{ valueAsNumber/);
  });
});
