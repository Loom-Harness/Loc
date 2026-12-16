// Phoenix (LiveView) operation action-button gating — the Phoenix sibling of
// the React/Svelte/Vue/Angular action-button gating, and the followup that
// completes the Phoenix UI-gate row (page guard → menu link → action button).
//
// An `Action(<instance>.<op>)` button renders as a `<.button phx-click=…>` in
// the LiveView page/component body.  When the host deployable runs
// `auth: required` (so `LiveAuth.on_mount` assigns `@current_user`) AND every
// `requires` predicate on the operation is currentUser-only, the `<.button>`
// is wrapped in a HEEx `<%= if (@current_user.…) do %> … <% end %>`, hiding it
// server-side when the gate fails.  The Ash action still enforces the gate
// regardless — this is the cosmetic UI mirror.
//
//   - An op with no `requires` → ungated button (no `if` wrapper).
//   - No auth → NO gating, byte-identical output.
//   - A non-currentUser predicate (touching `this`/params) → ungated button.

import { describe, expect, it } from "vitest";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../../_helpers/generate.js";

/** Phoenix LiveView app whose Detail page hosts two action buttons — `confirm`
 *  (carries a `requires`) and `cancel` (none) — rendered inline in a QueryView
 *  `data:` lambda so the buttons live in the page LiveView.  `auth` toggles
 *  `auth: required` on the deployable; `gate` overrides `confirm`'s `requires`. */
function system(opts: { auth: boolean; gate?: string }): string {
  const authBits = opts.auth ? "  user { id: string  role: string }\n" : "";
  const deployAuth = opts.auth ? "    auth: required\n" : "";
  const gateClause = opts.gate ?? "requires currentUser.role == manager";
  return `
system Acme {
  roles { manager }
${authBits}  subdomain Sales {
    context Sales with scaffoldHandlers {
      aggregate Customer {
        name: string
        status: string
        operation confirm() { ${gateClause}  status := "confirmed" }
        operation cancel() { status := "cancelled" }
      }
      repository Customers for Customer { }
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  ui SalesAdmin {
    api Sales: SalesApi
    page Detail {
      route: "/customers/:id"
      body: QueryView {
        of: Sales.Customer.byId(id),
        single: true,
        loading: Loader {},
        empty: Empty { "Not found" },
        data: c => Toolbar { Action { c.confirm }, Action { c.cancel } }}
    }
  }
  storage primary { type: postgres }
  resource salesState { for: Sales, kind: state, use: primary }
  deployable phoenixApp {
    platform: elixir
    design: coreComponents
    contexts: [Sales]
    dataSources: [salesState]
    serves: SalesApi
    ui: SalesAdmin { Sales: phoenixApp }
    port: 4000
${deployAuth}  }
}
`;
}

/** The Detail page LiveView hosting the two action buttons. */
async function detailLive(opts: { auth: boolean; gate?: string }): Promise<string> {
  // The `auth: false` leg is a DEGRADATION path, and deliberately invalid: a
  // `requires currentUser…` gate on a deployable with no auth is exactly what
  // `loom.guard-principal-without-auth` rejects.  That rejection IS this test's
  // subject — "no auth → no gating, byte-identical output" — so it emits from a
  // model the CLI refuses, on purpose.
  const files = opts.auth
    ? await generateSystemFiles(system(opts))
    : await generateSystemFilesUnchecked(
        system(opts),
        "the no-auth leg pins that a currentUser gate degrades to NO gating — " +
          "loom.guard-principal-without-auth firing is the premise, not a fixture bug",
      );
  const src = files.get("phoenix_app/lib/phoenix_app_web/live/detail_live.ex");
  expect(src, "detail_live.ex not emitted").toBeDefined();
  return src!;
}

describe("phoenix operation action-button gate", () => {
  it("leaves an ungated operation's button unwrapped (auth on, no requires)", async () => {
    const src = await detailLive({ auth: true });
    // cancel() has no `requires` → its <.button> is not inside an `if`.
    const cancelIdx = src.indexOf('phx-click="cancel_customer"');
    const before = src.slice(0, cancelIdx);
    expect(before.lastIndexOf("<%= if (")).toBeLessThan(before.lastIndexOf("<% end %>"));
  });
});
