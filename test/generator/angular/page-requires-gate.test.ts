// Page `requires` UI gate on Angular (D-AUTH-OIDC, UI gate).  A
// `page X { requires <expr> ... }` on an Angular frontend with `auth: ui`
// injects the root SessionService, exposes the verified claims as a
// `currentUser` accessor, and wraps the body template in an
// `@if (<gate>) { … } @else { … }` rendering a Forbidden fallback when the
// currentUser-only predicate fails — the client mirror of the backend 403.
// Without `auth: ui` (or without a gate) the page is byte-identical to before
// (no injected service, no accessor, unwrapped template).

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SYS = (opts: { authUi: boolean; gate: string }) =>
  bindUiApis(`
system Helpdesk {
  roles { manager }
  user { id: string role: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
  }
  subdomain Support {
    context Tickets has handlers {
      aggregate Ticket has crud { subject: string }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi has routes(of: Support)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
  ui WebApp {
    framework: angular
    page Secret {
      route: "/secret"
      ${opts.gate}body: Heading { "Top secret" }
    }
  }
  deployable web { platform: web design: angularMaterial targets: api ui: WebApp port: 3004${opts.authUi ? " auth: ui" : ""} }
}
`);

describe("angular page requires gate", () => {
  it("rejects a currentUser gate when the frontend has no auth: ui (the silent drop is closed)", async () => {
    // This used to assert the output emitted UNGUARDED — an access check
    // declared in the model and silently absent from the output.  Phase ⑦
    // now refuses the model instead (`requires` joined the currentUser-read
    // placements), so the unguarded output is output no user can obtain.
    await expect(
      generateSystemFiles(
        SYS({ authUi: false, gate: "requires currentUser.role == manager\n      " }),
      ),
    ).rejects.toThrow("loom.current-user-needs-auth-ui");
  });
});
