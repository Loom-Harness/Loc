// Menu-link hiding on Svelte (D-AUTH-OIDC, UI gate — nav side).  When an
// `auth: ui` svelte frontend has a `menu { link <Page> }` targeting a page with
// a `requires` gate, the app-shell `{#if}`-hides that link at runtime when the
// gate fails — so a forbidden page's link doesn't dangle to its `<Forbidden/>`
// body guard.  The session user is bound only when a link is actually gated.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYS = (opts: { authUi: boolean; menu: boolean }) =>
  `
system Helpdesk {
  roles { agent }
  user { id: string role: string }
  auth { enforcement: opt, provider: keycloak oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") } }
  subdomain Support {
    context Tickets with scaffoldHandlers {
      aggregate Ticket with crudish { subject: string }
      repository Tickets for Ticket
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: Support)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
  ui WebApp${opts.menu ? "" : " with scaffold(subdomains: [Support])"} {
    framework: svelte
    page Secret { route: "/secret" requires currentUser.role == agent body: Heading { "secret" } }
    page Public { route: "/public" body: Heading { "public" } }
    ${opts.menu ? 'menu { section "Main" { link Secret link Public } }' : ""}
  }
  deployable web { platform: web design: shadcnSvelte targets: api ui: WebApp port: 3001${opts.authUi ? " auth: ui" : ""} }
}
`;

describe("svelte menu-link gate", () => {
  it("rejects a gated link without auth: ui (the silent drop is closed)", async () => {
    // This used to assert the shell emitted the link UNGATED — the page's
    // `requires currentUser…` silently unenforced.  Phase ⑦ now refuses the
    // model instead (`requires` joined the currentUser-read placements).
    await expect(generateSystemFiles(SYS({ authUi: false, menu: true }))).rejects.toThrow(
      "loom.current-user-needs-auth-ui",
    );
  });
});
