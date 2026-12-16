// Angular page `requires` guard on a parameterised-read page (D-AUTH-OIDC).  A
// gated page must render a `<Forbidden>` fallback when the currentUser-only gate
// fails — otherwise the page chrome leaks to an unauthorized user.  This page
// reads a parameterised criterion through its `scaffoldPaged` find
// (`Ticket.findAllByOpen("open")`), which the Angular generator renders as a
// REAL body (the `use<Find><Agg>` factory), so the gate wraps the walked
// QueryView rather than the legacy stub.  Other walkable gated bodies are
// covered by page-requires-gate.test.ts.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYS = (opts: { authUi: boolean }) => `
system Helpdesk {
  roles { manager }
  user { id: string role: string }
  auth { enforcement: opt, provider: keycloak oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") } }
  subdomain Support {
    context Tickets with scaffoldHandlers, scaffoldPaged(of: Open) {
      aggregate Ticket with crudish { subject: string  status: string }
      repository Tickets for Ticket
      criterion Open(status: string) of Ticket = this.status == status
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: Support), scaffoldPagedApi(of: Open)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
  ui WebApp {
    framework: angular
    api Support: SupportApi
    page AdminQ {
      route: "/admin/q"
      requires currentUser.role == manager
      body: QueryView { of: Ticket.findAllByOpen("open"), data: rows => Heading { "rows" } }
    }
  }
  deployable web { platform: web design: angularMaterial targets: api ui: WebApp { Support: api } port: 3001${opts.authUi ? " auth: ui" : ""} }
}
`;

describe("angular parameterised-read requires gate", () => {
  it("rejects the currentUser gate without auth: ui (the silent drop is closed)", async () => {
    // This used to assert the page emitted UNGUARDED — an access check declared
    // in the model and silently absent from the output.  Phase ⑦ now refuses
    // the model instead (`requires` joined the currentUser-read placements),
    // so the unguarded page is output no user can obtain.
    await expect(generateSystemFiles(SYS({ authUi: false }))).rejects.toThrow(
      "loom.current-user-needs-auth-ui",
    );
  });
});
