// Menu-link hiding on Angular (D-AUTH-OIDC, UI gate — nav side).  When an
// `auth: ui` Angular frontend has a sidebar nav link to a page carrying a
// currentUser-only `requires` gate, the app-shell `@if`-hides that link at
// runtime when the gate fails — the nav-side mirror of the page body guard
// (page-requires-gate).  The session user is injected only when a link is
// actually gated, so an `ng build` strict run sees no unused member.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SYS = (opts: { authUi: boolean; gate: string }) =>
  bindUiApis(`
system Helpdesk {
  roles { manager }
  user { id: string role: string permissions: string[] }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
  }
  subdomain Support {
    permissions { read }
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
    page Public {
      route: "/public"
      body: Heading { "public" }
    }
  }
  deployable web { platform: web design: angularMaterial targets: api ui: WebApp port: 3004${opts.authUi ? " auth: ui" : ""} }
}
`);

function find(files: Map<string, string>, suffix: string): string {
  for (const [k, v] of files) if (k.endsWith(suffix)) return v;
  throw new Error(`no file ending ${suffix}`);
}

describe("angular menu-link gate", () => {
  it("a permission-gated link stays hidden, without throwing, until the session loads", async () => {
    const shell = find(
      await generateSystemFiles(
        SYS({
          authUi: true,
          gate: "requires currentUser.permissions.contains(read)\n      ",
        }),
      ),
      "src/app/app.component.ts",
    );
    const cond = /@if \((.*?)\) \{ <a mat-list-item/.exec(shell)?.[1];
    expect(cond).toBeDefined();
    const run = (user: Record<string, unknown> | null): unknown =>
      new Function("session", "currentUser", `return ${cond};`)({ user: () => user }, user ?? {});
    // Before `/auth/me` resolves the shell's `currentUser` is `{}`.
    expect(run(null)).toBe(false);
    expect(run({ permissions: ["support.read"] })).toBe(true);
    expect(run({ permissions: [] })).toBe(false);
  });

  it("rejects a gated link without auth: ui (the silent drop is closed)", async () => {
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
