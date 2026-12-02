// ---------------------------------------------------------------------------
// Slice 2-B — vanilla LiveView FORM lifecycle (Ecto changeset, no Ash).
//
// A `foundation: vanilla` deployable with a `scaffold`ed `ui:` emits
// create / operation forms.  The Ash path drives these via
// `AshPhoenix.Form.*`; the vanilla path swaps them for plain Ecto
// changesets (`change_<agg>` facade + `create_<agg>`/`update_<agg>`
// context calls).  These assertions pin the vanilla form lifecycle and
// guard the Ash output from drifting.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SOURCE = `
  system FormShop {
    subdomain Sales {
      context Sales {
        valueobject Money {
          amount: decimal
          currency: string
        }
        aggregate Customer {
          name: string
          email: string
          creditLimit: Money
          invariant email.length > 0
          create(name: string, email: string, creditLimit: Money) {
            name := name
            email := email
            creditLimit := creditLimit
          }
          operation adjustCredit(amount: decimal) {
            precondition amount > 0
          }
        }
        repository Customers for Customer { }
      }
    }
    api SalesApi from Sales
    ui SalesAdmin with scaffold(subdomains: [Sales]) { }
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
    }
  }
`;

async function files(): Promise<Map<string, string>> {
  return generateSystemFiles(SOURCE);
}

function get(fs: Map<string, string>, suffix: string): string {
  const key = [...fs.keys()].find((k) => k.endsWith(suffix));
  if (!key) throw new Error(`no file ending in ${suffix}; have:\n${[...fs.keys()].join("\n")}`);
  return fs.get(key)!;
}

describe("vanilla LiveView forms — create form (2-B)", () => {
  it("mounts a blank Ecto changeset via the change_<agg> facade (no AshPhoenix.Form.for_create)", async () => {
    const live = get(await files(), "/live/customer_new_live.ex");
    expect(live).toContain(
      "|> assign(:form, PhoenixApp.Sales.change_customer(%PhoenixApp.Sales.Customer{}) |> to_form())",
    );
    expect(live).not.toContain("AshPhoenix.Form.for_create");
  });

  it("emits a save_<agg> submit handler over create_<agg> with changeset-error re-assign", async () => {
    const live = get(await files(), "/live/customer_new_live.ex");
    // The submitted map is parsed by the form text rule before the create.
    expect(live).toContain(
      'def handle_event("save_customer", %{"customer" => submitted}, socket) do',
    );
    expect(live).toContain("case PhoenixAppWeb.FormText.parse(submitted, ");
    expect(live).toContain("case PhoenixApp.Sales.create_customer(params) do");
    // Success lands on the CREATED RECORD, matching the React/Vue/Svelte/
    // Angular scaffolds and the contract the emitted Playwright page objects
    // encode (`NewPage.submit()` waits for `<slug>-detail` and reads the id off
    // the URL).  It used to navigate back to the list, which left every emitted
    // Phoenix `.ui.spec.ts` unrunnable and gave a driver no handle on which row
    // it had just created — found by the HEEx UI behavioural leg
    // (`test/behavioral/run-heex-ui.mjs`) executing one for the first time.
    expect(live).toContain("{:ok, record} ->");
    expect(live).toContain('|> push_navigate(to: ~p"/customers/#{record.id}")');
    expect(live).toMatch(
      /\{:error, %Ecto\.Changeset\{\} = changeset\} ->\n\s+\{:noreply, assign\(socket, :form, to_form\(changeset\)\)\}/,
    );
  });
});

// String-tier claims (wiring / absence): the runtime proof that a named op's
// form runs the op — its gate, state gate and emit — is the authorization leg
// of `test/behavioral/heex-ui-auth.pw.ts`.
describe("vanilla LiveView forms — named operation form", () => {
  it("backs the op form with its submitted params, not an aggregate changeset (wiring)", async () => {
    const live = get(await files(), "/live/customer_detail_live.ex");
    expect(live).toContain('|> assign(:adjust_credit_form, to_form(%{}, as: "adjust_credit"))');
    expect(live).not.toContain('change_customer(record) |> to_form(as: "adjust_credit")');
  });

  it("submit dispatches to the named operation, never the generic update (absence)", async () => {
    const live = get(await files(), "/live/customer_detail_live.ex");
    expect(live).toContain('def handle_event("submit_adjust_credit"');
    expect(live).toContain(
      "case PhoenixApp.Sales.adjust_credit_customer(socket.assigns.data, params",
    );
    expect(live).not.toContain("PhoenixApp.Sales.update_customer(");
  });
});

describe("vanilla — change_<agg> facade (2-B)", () => {
  it("delegates to the per-aggregate Changeset module's base_changeset/2", async () => {
    const ctx = get(await files(), "/lib/phoenix_app/sales.ex");
    expect(ctx).toContain(
      "def change_customer(record_or_struct \\\\ %PhoenixApp.Sales.Customer{}, attrs \\\\ %{}),\n    do: PhoenixApp.Sales.CustomerChangeset.base_changeset(record_or_struct, attrs)",
    );
  });
});
