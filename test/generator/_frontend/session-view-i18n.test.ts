// The session view of the React / Vue / Svelte / Angular frontends (the
// loading state and the sign-in screen of the generated `AuthGate`) reads the
// shared chrome catalog under i18n, and stays literal English when the app
// ships no translation runtime.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

const SYS = (framework: string, auth: string, heading: string) =>
  bindUiApis(`
system Helpdesk {
  user { id: string  role: string }
  auth { provider: keycloak oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") } }
  subdomain Support {
    context Tickets has handlers {
      aggregate Ticket { subject: string }
      policy { read Ticket requires true }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi has routes(of: Support)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi resources: [st] port: 8080 auth: required }
  ui WebApp {
    framework: ${framework}
    page Home {
      route: "/"
      body: Stack { ${heading} }
    }
  }
  deployable web { platform: web${designClauseFor(framework)} targets: api ui: WebApp port: 3001 ${auth} }
}`);

const TARGETS = [
  { framework: "react", gate: "web/src/auth/AuthGate.tsx", t: 'import { t } from "../i18n";' },
  { framework: "vue", gate: "web/src/auth/AuthGate.vue", t: 'import { t } from "../lib/locale";' },
  {
    framework: "svelte",
    gate: "web/src/lib/auth/AuthGate.svelte",
    t: 'import { t } from "$lib/locale.svelte";',
  },
  {
    framework: "angular",
    gate: "web/src/app/auth/auth-gate.component.ts",
    t: 'import { t } from "../../lib/locale";',
  },
] as const;

const SIGN_IN = 't("chrome.signIn", "Sign in")';
const LOADING = 't("chrome.sessionLoading", "Loading…")';

describe("session view chrome", () => {
  for (const { framework, gate, t } of TARGETS) {
    it(`${framework}: reads the catalog keys, and the catalog carries them only when gated`, async () => {
      const on = await generateSystemFiles(SYS(framework, "auth: ui", 'Heading { "Helpdesk" }'));
      // The live gate asks for sign-in on a page of its own.
      const view = on.get(gate)! + (on.get("web/src/auth/SignIn.tsx") ?? "");
      expect(view).toContain(t);
      expect(view).toContain(SIGN_IN);
      expect(view).toContain(LOADING);
      expect(view).not.toMatch(/>\s*Sign in\s*</);
      expect(view).not.toMatch(/>\s*Loading…\s*</);
      const catalog = JSON.parse(on.get("contracts/messages.en.json")!);
      expect(catalog["chrome.signIn"]).toBe("Sign in");
      expect(catalog["chrome.sessionLoading"]).toBe("Loading…");
      expect(catalog["chrome.forbiddenTitle"]).toBe("Forbidden");
      expect(catalog["chrome.forbiddenBody"]).toBe("You do not have access to this page.");

      const off = JSON.parse(
        (await generateSystemFiles(SYS(framework, "", 'Heading { "Helpdesk" }'))).get(
          "contracts/messages.en.json",
        )!,
      );
      expect(off["chrome.signIn"]).toBeUndefined();
      expect(off["chrome.sessionLoading"]).toBeUndefined();
      expect(off["chrome.forbiddenTitle"]).toBeUndefined();
    });

    it(`${framework}: stays literal English when the app has no translation runtime`, async () => {
      const files = await generateSystemFiles(SYS(framework, "auth: ui", ""));
      const view = files.get(gate)! + (files.get("web/src/auth/SignIn.tsx") ?? "");
      expect(view).not.toContain("chrome.signIn");
      expect(view).toContain("Sign in");
      expect(view).toContain("Loading…");
    });
  }
});
