// The Flutter and Feliz session gate (sign-in prompt, forbidden view) and the
// Flutter app-bar title read the catalog under i18n: the chrome keys reach the
// per-app runtime catalog and the system `contracts/messages.en.json`, and the
// emitted widgets look them up instead of spelling English.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

const SYS = (platform: "flutter" | "feliz", auth: string) => `
system Helpdesk {
  roles { admin }
  user { id: string  role: string }
  auth { provider: keycloak oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") } }
  subdomain Support {
    context Tickets with scaffoldHandlers {
      aggregate Ticket { subject: string }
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
      title: "Helpdesk home"
      body: Stack { Heading { "Helpdesk", level: 1 } }
    }
    page Admin {
      route: "/admin"
      ${auth ? "requires currentUser.role == admin" : ""}
      body: Stack { Heading { "Admin", level: 1 } }
    }
  }
  deployable web { platform: ${platform}${designClauseFor(platform)} targets: api ui: WebApp { Support: api } port: 3001 ${auth} }
}`;

const AUTH_KEYS = [
  "chrome.signIn",
  "chrome.notSignedIn",
  "chrome.forbiddenTitle",
  "chrome.forbiddenBody",
];

describe("session gate chrome is catalogued", () => {
  it("joins the system catalog for a gated flutter/feliz ui, and only then", async () => {
    for (const platform of ["flutter", "feliz"] as const) {
      const on = JSON.parse(
        (await generateSystemFiles(SYS(platform, "auth: ui"))).get("contracts/messages.en.json")!,
      );
      for (const k of AUTH_KEYS) expect(on[k], `${platform} ${k}`).toBeDefined();
      const off = JSON.parse(
        (await generateSystemFiles(SYS(platform, ""))).get("contracts/messages.en.json")!,
      );
      for (const k of AUTH_KEYS) expect(off[k], `${platform} ungated ${k}`).toBeUndefined();
    }
  });
});
