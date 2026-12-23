import { describe, expect, it } from "vitest";
import { generateSystemFilesUnchecked } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

// ---------------------------------------------------------------------------
// Fallback: an `X id` field whose target has NO `derived display` keeps the
// plain text input (the user types the raw id) — no Select, no `use<X>Options`
// hoist/import.  Gated exactly like the `form-fields-vm.ts` Select gate.
// ---------------------------------------------------------------------------

const NO_DISPLAY_SOURCE = `
  system Smoke {
    api SalesApi has routes(of: Sales)
    subdomain Sales {
      context Orders has handlers {
        aggregate Customer is optimisticallyConcurrent, has crud {
          name: string
        }
        aggregate Order is optimisticallyConcurrent, has crud {
          customerId: Customer id
          note: string
        }
      }
    }
    ui WebApp {
      framework: angular
      api Sales: SalesApi
      page OrderNew {
        route: "/"
        body: CreateForm { of: Order, testid: "orders-new" }
      }
    }
    storage primary { type: postgres }
    resource ordersState { for: Orders, kind: state, use: primary }
    deployable api {
      platform: node
      contexts: [Orders]
      dataSources: [ordersState]
      serves: SalesApi
      port: 8080
    }
    deployable web {
      platform: web
      design: angularMaterial
      targets: api
      ui: WebApp { Sales: api }
      port: 3004
    }
  }
`;

describe("angular generator — `X id` field with no derived display falls back to text", () => {
  it("renders a plain <input> and emits no Select / use<X>Options hoist", async () => {
    const all = await generateSystemFilesUnchecked(
      withPlurals(NO_DISPLAY_SOURCE),
      "an id-ref to an aggregate with no `derived display` is exactly what " +
        "loom.ui-id-ref-no-display rejects — the uuid-label FALLBACK is the subject",
    );
    const page = all.get("web/src/app/pages/order-new.component.ts")!;
    expect(page).toContain(
      '<input matInput formControlName="customerId" data-testid="orders-new-input-customerId">',
    );
    expect(page).not.toContain('<mat-select formControlName="customerId"');
    expect(page).not.toContain("useCustomersOptions");
    expect(page).not.toContain("customerOptions");
  });
});
