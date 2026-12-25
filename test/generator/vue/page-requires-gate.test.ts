// Page `requires` UI gate on Vue (D-AUTH-OIDC, UI gate).  A
// `page X { requires <expr> ... }` on a Vue frontend with `auth: ui` binds the
// verified session user in `<script setup>` and `v-if`-guards a `<Forbidden/>`
// fallback when the currentUser-only predicate fails — the client mirror of the
// backend 403.  Vue's `useSession().user` is a `Ref`, so the binding reads
// `.value`.  Without `auth: ui` (or without a gate) the page is byte-identical.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYS = (opts: { authUi: boolean; gate: string }) =>
  bindUiApis(`
system Helpdesk {
  roles { agent }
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
    framework: vue
    page Secret {
      route: "/secret"
      ${opts.gate}body: Heading { "Top secret" }
    }
  }
  deployable web { platform: web design: vuetify targets: api ui: WebApp port: 3001${opts.authUi ? " auth: ui" : ""} }
}
`);

describe("vue page requires gate", () => {
  it("rejects a currentUser gate when the frontend has no auth: ui (the silent drop is closed)", async () => {
    // This used to assert the page emitted UNGUARDED — an access check declared
    // in the model and silently absent from the output.  Phase ⑦ now refuses
    // the model instead (`requires` joined the currentUser-read placements),
    // so the unguarded page is output no user can obtain.
    await expect(
      generateSystemFiles(
        SYS({ authUi: false, gate: "requires currentUser.role == agent\n      " }),
      ),
    ).rejects.toThrow("loom.current-user-needs-auth-ui");
  });
});
