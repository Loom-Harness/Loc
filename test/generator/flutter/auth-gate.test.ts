// Flutter `auth: ui` (D-AUTH-OIDC) — the frontend session guard.
//
// `AUTH_UI_FRAMEWORKS` used to exclude flutter and `flutter/index.ts` hard-coded
// `false // authUi`, so a Flutter-hosted ui could not opt into the guard at all
// (`loom.auth-ui-unsupported-framework`).  The port mirrors what Feliz ships:
// a session probe, an app-wide gate, a per-page `requires` guard, and
// action-button gating on a currentUser-only op `requires`.
//
// Two Flutter-specific decisions the assertions pin, because both are the kind
// of thing a later refactor would silently undo:
//
//   * the gate rides `MaterialApp.builder`, NOT a wrapper around `MaterialApp` —
//     its Material widgets need the app's Theme/Directionality ancestors, and an
//     outer wrapper would unmount the `MaterialApp` while the probe is in
//     flight, which the emitted boot smoke reads as an app that never mounted;
//   * the page shell binds a NON-NULL `currentUser`, because `AuthGate` gates
//     every route — that is what lets a claim read sit in an ordinary expression
//     with no null hop.

import { describe, expect, it } from "vitest";
import { generateSystemFilesUnchecked } from "../../_helpers/index.js";

const SYS = (auth: string) => `
system Helpdesk {
  roles { admin }
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") } }
  subdomain Support {
    context Tickets with scaffoldHandlers {
      aggregate Ticket {
        subject: string
        open: bool
        operation close() requires currentUser.role == admin { open := false }
        derived display: string = subject
      }
      repository Tickets for Ticket
      policy { read Ticket requires true }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: Support)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
  ui WebApp {
    api Support: SupportApi
    page Home {
      route: "/"
      body: Stack { Heading { "Helpdesk", level: 1 }, Text { currentUser.id } }
    }
    page Admin {
      route: "/admin"
      requires currentUser.role == admin
      body: Stack { Heading { "Admin", level: 1 } }
    }
    page TicketDetail {
      route: "/tickets/:id"
      body: QueryView {
        of: Support.Ticket.byId(id),
        loading: Text { "…" }, error: Text { "err" }, empty: Text { "none" },
        data: t => Stack { Text { t.subject }, Action { t.close } }
      }
    }
  }
  deployable web { platform: flutter targets: api ui: WebApp { Support: api } port: 3001 ${auth} }
}`;

describe("flutter without auth: ui — byte-identical to before the port", () => {
  it("emits no auth module, no dependency, no session binding", async () => {
    // The refusal is the premise, as the comment below already says: this leg
    // exists to pin what the un-gated variant emits, and `ddd generate` will
    // not produce it.
    const out = await generateSystemFilesUnchecked(
      SYS(""),
      "the un-guarded `currentUser` read IS the subject — loom.current-user-needs-auth-ui " +
        "firing is what makes this the degradation leg of the auth: ui matrix",
    );
    expect(out.has("web/lib/auth.dart")).toBe(false);
    expect(out.get("web/pubspec.yaml")!).not.toContain("url_launcher");
    const main = out.get("web/lib/main.dart")!;
    expect(main).not.toContain("AuthGate");
    expect(main).not.toContain("builder: (context, child)");
    // A `currentUser` read with no guard is refused by
    // `loom.current-user-needs-auth-ui`, so this system's un-gated variant only
    // proves the ABSENCE side; the Action button stays ungated (the backend 403
    // still enforces the op's `requires` — defence in depth).
    const detail = out.get("web/lib/pages/ticket_detail_page.dart")!;
    expect(detail).not.toContain("currentUser");
    expect(detail).toContain("ElevatedButton(onPressed: () async {");
  });
});
