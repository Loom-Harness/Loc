// Phoenix (LiveView) operation action-button gating.
//
// An `Action(<instance>.<op>)` button renders as a `<.button phx-click=…>`.  When
// the host deployable runs `auth: required` AND every `requires` predicate on the
// operation is currentUser-only, the `<.button>` is wrapped in a HEEx
// `<%= if (@current_user.…) do %> … <% end %>`, hiding it server-side when the
// gate fails.  The operation still enforces the gate regardless — this is the
// cosmetic UI mirror.  An op with no `requires` keeps an ungated button.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

/** A component over a record holding two action buttons — `confirm` (carries a
 *  `requires`) and `cancel` (none). */
const SRC = `
system Acme {
  roles { manager }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    context Sales has handlers {
      aggregate Customer {
        name: string
        status: string
        operation confirm() requires currentUser.role == manager { status := "confirmed" }
        operation cancel() { status := "cancelled" }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  ui SalesAdmin {
    component Actions(c: Customer) {
      body: Toolbar { Action { c.confirm }, Action { c.cancel } }
    }
    page Home { route: "/"  body: Heading { "Customers" } }
  }
  storage primary { type: postgres }
  resource salesState { for: Sales, kind: state, use: primary }
  deployable phoenixApp {
    platform: elixir
    design: coreComponents
    contexts: [Sales]
    dataSources: [salesState]
    serves: SalesApi
    ui: SalesAdmin
    port: 4000
    auth: required
  }
}
`;

describe("phoenix operation action-button gate", () => {
  it("wraps a gated operation's button and leaves an ungated one unwrapped", async () => {
    const files = await generateSystemFiles(SRC);
    const src = files.get("phoenix_app/lib/phoenix_app_web/components/ui_components.ex");
    if (src === undefined) throw new Error("ui_components.ex not emitted");
    expect(src).toMatch(
      /<%= if \(\(@current_user\.role == "manager"\)\) do %><\.button phx-click="confirm_customer"[^\n]*<% end %>/,
    );
    // cancel() has no `requires` → its <.button> is not inside an `if`.
    const cancelIdx = src.indexOf('phx-click="cancel_customer"');
    expect(cancelIdx).toBeGreaterThan(-1);
    const before = src.slice(0, cancelIdx);
    expect(before.lastIndexOf("<%= if (")).toBeLessThan(before.lastIndexOf("<% end %>"));
  });
});
