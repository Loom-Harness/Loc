// Phoenix `Action`: `Action { <instance>.<op>, then? }` inside a
// (stateless) function component emits a `<.button phx-click=…>` whose
// handler is hoisted to every host page's LiveView — load the instance
// via the Ash code interface, invoke the action, flash + navigate.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { generateSystemFilesFromProject } from "../../_helpers/generate.js";

const SOURCE = `system MiniLiveView {
  subdomain Sales {
    context Sales {
      aggregate Customer {
        name: string
        derived display: string = name
        operation confirm() { }
      }
      repository Customers for Customer { }
    }
  }

  api SalesApi from Sales

  ui SalesAdmin {
    api Sales: SalesApi
    component CustomerPanel(customer: Customer) {
      body: Toolbar { Action { customer.confirm, then: navigate(Home) } }
    }
    page Detail {
      route: "/customers/:id"
      body: QueryView {
        of: Sales.Customer.byId(id),
        single: true,
        loading: Loader {},
        empty: Empty { "Not found" },
        data: c => CustomerPanel(customer: c)}
    }
    page Home { route: "/" body: Text { "home" } }
  }

  storage pg { type: postgres }
  resource salesState { for: Sales, kind: state, use: pg }
  deployable phoenixApp {
    platform: elixir
    design: coreComponents
    contexts: [Sales]
    dataSources: [salesState]
    serves: SalesApi
    ui: SalesAdmin { Sales: phoenixApp }
    port: 4000
  }
}
`;

async function build(): Promise<Map<string, string>> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-paction-"));
  const file = path.join(dir, "mini.ddd");
  fs.writeFileSync(file, SOURCE);
  return generateSystemFilesFromProject(file);
}

describe("Phoenix Action — instance-qualified operation button", () => {
  it("renders a phx-click button in the component, keyed by the instance id", async () => {
    const files = await build();
    const mod = files.get("phoenix_app/lib/phoenix_app_web/components/ui_components.ex")!;
    expect(mod).toMatch(
      /<\.button phx-click="confirm_customer" phx-value-id=\{@customer\.id\}><%= pgettext\("Sales\.Customer\.op\.confirm", "Confirm"\) %><\/\.button>/,
    );
  });

  it("hoists the handle_event into the host page's LiveView", async () => {
    const files = await build();
    const live = files.get("phoenix_app/lib/phoenix_app_web/live/detail_live.ex")!;
    expect(live).toMatch(/def handle_event\("confirm_customer", %\{"id" => id\}, socket\) do/);
    expect(live).toMatch(/record = PhoenixApp\.Sales\.get_customer_for_write!\(id\)/);
    expect(live).toMatch(/PhoenixApp\.Sales\.confirm_customer\(record, %\{\}\)/);
    expect(live).toContain(
      'put_flash(:info, pgettext("chrome.actionSucceeded.confirm", "Confirm succeeded"))',
    );
    // then: navigate(Home) → push_navigate to Home's route.
    expect(live).toMatch(/push_navigate\(to: ~p"\/home"\)/);
  });
});
