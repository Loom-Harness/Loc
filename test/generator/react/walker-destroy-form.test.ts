// `DestroyForm { <Api>.destroy<Agg> }` — the confirmation-only named-leaf form for
// the aggregate's CANONICAL destroy.  Renders a destructive
// button that window.confirm()s, dispatches `useDelete<Agg>` with the route
// id, and navigates to the aggregate's list route on success (overridable
// via `then: navigate(<Page>)`).

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const sys = (body: string, aggExtras = ""): string =>
  bindUiApis(`
  system S {
    subdomain M { context C has handlers {
      aggregate Order has crud { customer: string  derived display: string = this.customer ${aggExtras} }
    } }
    api A has routes(of: M)
    ui WebApp {
      page OrderAdmin(id: Order id) {
        route: "/orders/:id/admin"
        body: Stack { ${body} }
      }
    }
    storage pg { type: postgres }
    resource s { for: C, kind: state, use: pg }
    deployable api { platform: node, contexts: [C], dataSources: [s], serves: A, port: 3000 }
    deployable web { platform: web design: shadcn
      targets: api
      ui: WebApp
      port: 3001 }
  }
`);

describe("DestroyForm — canonical destroy confirmation", () => {
  it("hoists useDelete<Agg>, confirms, deletes the route id, navigates to the list", async () => {
    const files = await generateSystemFiles(
      withPlurals(sys(`DestroyForm { A.destroyOrder }`)).replace(
        "page OrderAdmin",
        'page OrderList { route: "/orders" body: Stack { } }  page OrderAdmin',
      ),
    );
    const page = files.get("web/src/pages/order-admin.tsx")!;
    expect(page).toContain('import { useDeleteOrder } from "../api/order";');
    // DestroyForm reads the route id, so the shell imports + types useParams.
    expect(page).toContain('import { useParams, useNavigate } from "react-router";');
    expect(page).toContain("const { id } = useParams<{ id: string }>();");
    expect(page).toContain("const deleteOrder = useDeleteOrder();");
    // This page authors NO strings of its own, so the ui is not i18n-enabled —
    // and a FORM primitive must not flip it on (`FORM_CHROME`).  The prompt and
    // label therefore render as plain literals, byte-identical to pre-i18n.
    expect(page).toContain(
      'if (!window.confirm("Delete this order?")) return; const visit = window.history.state?.key; ' +
        'void deleteOrder.mutateAsync(id ?? "").then(() => { if (window.history.state?.key === visit) { navigate("/orders"); } }, showRefusalToast);',
    );
    expect(page).toContain(">Delete Order</Button>");
    expect(page).toContain('data-testid="orders-destroy"');
  });

  it("disables the button while the delete runs", async () => {
    const files = await generateSystemFiles(withPlurals(sys(`DestroyForm { A.destroyOrder }`)));
    const page = files.get("web/src/pages/order-admin.tsx")!;
    expect(page).toContain("disabled={deleteOrder.isPending}");
  });

  it("…and DOES translate once the ui has authored strings", async () => {
    // The other half of the FORM_CHROME rule: form chrome must not FLIP i18n on,
    // but it must ride the catalog once the ui is enabled by an authored string.
    // Otherwise the destroy button and its prompt would be the one English
    // island left in a fully translated app.
    const files = await generateSystemFiles(
      withPlurals(sys(`Stack { Heading { "Danger zone" }, DestroyForm { A.destroyOrder } }`)),
    );
    const page = files.get("web/src/pages/order-admin.tsx")!;
    expect(page).toContain('t("chrome.deleteConfirm.Order", "Delete this order?")');
    expect(page).toContain('t("chrome.deleteEntity.Order", "Delete Order")');
  });

  it("renders a visible placeholder for an aggregate without a canonical destroy", async () => {
    // Emitting from a REJECTED model on purpose: `loom.destroy-form-of-unresolved`
    // rejects `DestroyForm { of: <no canonical destroy> }` at phase ⑦, and this leg's subject is precisely what the walker does when it
    // is reached anyway — the give-up comment is the belt to that brace, so it
    // must keep being asserted.  (Same pattern as `flutter/store.test.ts`'s
    // `genUnchecked`.)
    const files = await generateSystemFilesUnchecked(
      withPlurals(`
      system S {
        subdomain M { context C has handlers {
          aggregate Note is optimisticallyConcurrent { text: string }
        } }
        ui WebApp {
          page NoteAdmin(id: Note id) {
            route: "/notes/:id/admin"
            body: Stack { DestroyForm { of: Note } }
          }
        }
        storage loomDb { type: postgres }
        resource cState { for: C, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: none
}
        deployable web { platform: web design: shadcn
          targets: api
          ui: WebApp
          port: 3001 }
      }
    `),
      "the give-up branch under test is only reachable from a model loom.destroy-form-of-unresolved rejects",
    );
    const page = files.get("web/src/pages/note-admin.tsx")!;
    expect(page).toContain("DestroyForm(of: Note): no canonical destroy");
  });
});
