// React `auth: ui` guard emission (D-AUTH-OIDC, Phase 6).  When a react
// deployable opts in via `auth: ui` and its target backend is
// `auth: required`, the generator emits the pack-agnostic session client +
// route guard, wraps <App/> in <AuthGate>, and sends credentials.  A
// react deployable WITHOUT auth: ui stays byte-identical (no auth files).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { livePages } from "../../_helpers/live-pages.js";

// A frozen pack renders no api call, so its ui is a static page: the guard under test
// wraps the whole app and does not depend on what a page reads.
const BASE = (authUi: boolean, design = "shadcn") =>
  livePages(`
system Helpdesk {
  user { id: string role: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
  }
  subdomain Support {
    context Tickets has handlers {
      aggregate Ticket is optimisticallyConcurrent, has crud { subject: string }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi has routes(of: Support)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
  ${
    design === "shadcn"
      ? "ui WebApp has pages(of: [SupportApi]), home { }"
      : 'ui WebApp { page Home { route: "/"  body: Heading { "Helpdesk" } } }'
  }
  deployable web { platform: web targets: api ui: WebApp${design === "shadcn" ? " { SupportApi: api }" : ""} port: 3001 design: ${design}${authUi ? " auth: ui" : ""} }
}
`);

function find(files: Map<string, string>, suffix: string): string {
  for (const [k, v] of files) if (k.endsWith(suffix)) return v;
  throw new Error(`no file ending ${suffix}`);
}
function has(files: Map<string, string>, suffix: string): boolean {
  for (const k of files.keys()) if (k.endsWith(suffix)) return true;
  return false;
}

describe("react auth: ui guard — emission", () => {
  it("emits the session client + guard and wraps the app", async () => {
    const files = await generateSystemFiles(BASE(true));
    expect(has(files, "web/src/auth/session.ts")).toBe(true);
    expect(has(files, "web/src/auth/AuthGate.tsx")).toBe(true);

    const session = find(files, "web/src/auth/session.ts");
    expect(session).toContain('api.get("/auth/me")');
    expect(session).toContain("${API_BASE_URL}/auth/login");

    const main = find(files, "web/src/main.tsx");
    expect(main).toContain('import { AuthGate } from "./auth/AuthGate";');
    expect(main).toContain("<AuthGate>");
    expect(main).toContain("</AuthGate>");

    // The kit client carries the session cookie + silent renewal; the model
    // switches it on through the params file.
    expect(find(files, "web/src/api/client.params.ts")).toContain("HAS_AUTH_UI: boolean = true");
    const client = find(files, "web/src/api/client.ts");
    expect(client).toContain('rawFetch("/auth/refresh", { method: "POST" })');
    expect(client).toContain("err.status === 401");
  });

  // Every React design pack must wrap <App/> in <AuthGate> (the wrap lives
  // in each pack's main.hbs; the guard files are pack-agnostic).
  it.each([
    "mantine",
    "shadcn",
    "mui",
    "chakra",
  ])("%s pack wraps <App/> in <AuthGate>", async (design) => {
    const files = await generateSystemFiles(BASE(true, design));
    const main = find(files, "web/src/main.tsx");
    expect(main).toContain('import { AuthGate } from "./auth/AuthGate";');
    expect(main).toContain("<AuthGate>");
    expect(main).toContain("</AuthGate>");
  });

  it("omits all auth wiring when the frontend has no auth: ui", async () => {
    const files = await generateSystemFiles(BASE(false));
    expect(has(files, "web/src/auth/session.ts")).toBe(false);
    expect(has(files, "web/src/auth/AuthGate.tsx")).toBe(false);
    const main = find(files, "web/src/main.tsx");
    expect(main).not.toContain("AuthGate");
    // Without auth: ui the switch is off, so api.* calls rawFetch directly.
    expect(find(files, "web/src/api/client.params.ts")).toContain("HAS_AUTH_UI: boolean = false");
  });
});
