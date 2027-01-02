// The fields a page keeps in its address (`state persist: url { … }`).
//
//   loom.state-url-field-invalid      — a type no text of an address spells.
//   loom.state-url-init-not-constant  — a start value that differs between two visits: the
//        address leaves the start value out, so a shared link would open another page.
//   loom.state-url-name-taken         — a name the address already uses, for the language or
//        the sign-in of the app, or for a store.
//   loom.state-url-password           — a password typed into the address.

import { diagMessage } from "../../../diagnostics/messages.js";
import { LINK_TENANT_PARAM } from "../../../util/principal.js";
import { RETURN_TO_PARAM, SIGN_IN_FAILED_PARAM } from "../../../util/return-to.js";
import type { EnrichedLoomModel, PageIR, UiIR } from "../../types/loom-ir.js";
import { allHostBodies } from "../../util/bodies.js";
import { storeInitNonConstant } from "../../util/store-init.js";
import { urlFieldShape, urlState } from "../../util/url-state.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The query parameters of a generated app's own pages. */
const APP_PARAMS: ReadonlyMap<string, string> = new Map([
  ["lang", "the language of the app"],
  [LINK_TENANT_PARAM, "the organization of a link"],
  [RETURN_TO_PARAM, "the way back from sign-in"],
  [SIGN_IN_FAILED_PARAM, "a failed sign-in"],
]);

/** The states `page` binds a password input to. */
function passwordFields(page: PageIR): Set<string> {
  const names = new Set<string>();
  allHostBodies(page, (b) => {
    if (b.form !== "expr") return;
    walkExprDeep(b.expr, (e) => {
      if (e.kind !== "call" || e.name !== "PasswordField") return;
      const bound = e.args[(e.argNames ?? []).indexOf("bind")];
      if (bound?.kind === "ref") names.add(bound.name);
    });
  });
  return names;
}

function takenNames(ui: UiIR): ReadonlyMap<string, string> {
  return new Map([
    ...ui.stores
      .filter((s) => s.lifetime === "url")
      .flatMap((s) => s.state.map((f) => [f.name, `store '${s.name}'`] as const)),
    ...APP_PARAMS,
  ]);
}

export function validateUrlState(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const sys of loom.systems)
    for (const ui of sys.uis) {
      const taken = takenNames(ui);
      for (const page of ui.pages) {
        const fields = urlState(page.state);
        if (fields.length === 0) continue;
        const source = `page '${page.name}'`;
        const passwords = passwordFields(page);
        for (const f of fields) {
          const { name } = f;
          const refuse = (as: LoomDiagnostic["code"], message: string): void => {
            diags.push({ severity: "error", code: as, message, source });
          };
          if (!urlFieldShape(f.type))
            refuse(
              "loom.state-url-field-invalid",
              diagMessage("loom.state-url-field-invalid", { name }),
            );
          const bad = f.init && storeInitNonConstant(f.init);
          if (bad)
            refuse(
              "loom.state-url-init-not-constant",
              diagMessage("loom.state-url-init-not-constant", { name, kind: bad.kind }),
            );
          const by = taken.get(name);
          if (by)
            refuse(
              "loom.state-url-name-taken",
              diagMessage("loom.state-url-name-taken", { name, by }),
            );
          if (passwords.has(name))
            refuse("loom.state-url-password", diagMessage("loom.state-url-password", { name }));
        }
      }
    }
}
