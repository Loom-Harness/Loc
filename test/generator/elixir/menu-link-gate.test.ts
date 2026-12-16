// Phoenix (LiveView) sidebar menu-link hiding — the Phoenix sibling of the
// React/Svelte/Vue/Angular menu-link gating.  When the app has auth
// (`auth: required` → `LiveAuth.on_mount` assigns `@current_user`) AND a
// page carries a currentUser-only `requires` gate, the sidebar nav link to
// that page is wrapped in a HEEx `<%= if (<gate>) do %> … <% end %>` against
// `@current_user`, hiding it server-side when the gate fails.
//
//   - An ungated page's link is emitted unconditionally (no `if` wrapper).
//   - A no-auth app emits NO gating (no `@current_user` exists) — the sidebar
//     is byte-identical to before, and the layout passes no `current_user`.
//   - A non-currentUser predicate (one touching `this`/params) leaves the
//     link ungated (the sidebar has no record context).
//
// The two no-auth cases below carry NO page gate, and that is load-bearing.
// They used to keep the default `requires currentUser.role == "agent"` while
// dropping `auth: required` — a model `loom.current-user-needs-auth-ui` exists
// to refuse, which validated clean only because `currentUser` lowered to
// `refKind: "unknown"` without a `user { }` block (F-046).  So the emitter
// silently DROPPED the gate and this suite pinned that as "byte-identical",
// when what the author wrote was an authorization rule that never ran.  Now the
// model is refused; the no-auth behaviour these cases actually care about — no
// gating machinery, no `current_user` attr, no layout forwarding — is proved
// with an ungated page, which is a model a user can still obtain.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

/** Auth (or no-auth) Phoenix LiveView app with two pages — one gated by a
 *  currentUser-only `requires`, one ungated — plus an explicit menu so both
 *  are sidebar links. */
function system(opts: { auth: boolean; gate?: string }): string {
  const authBits = opts.auth ? `  user { id: string  role: string }\n` : "";
  const deployAuth = opts.auth ? "    auth: required\n" : "";
  const gateClause = opts.gate ?? "requires currentUser.role == agent";
  return `
system Acme {
  roles { agent }
${authBits}  subdomain Sales {
    context Tickets with scaffoldHandlers {
      aggregate Ticket { subject: string  open: bool }
      repository Tickets for Ticket { }
    }
  }
  ui Web {
    page Admin { route: "/admin" ${gateClause} body: Stack { Heading("Admin", level: 1) } }
    page Public { route: "/public" body: Stack { Heading("Public", level: 1) } }
    menu {
      section "Main" {
        link Admin
        link Public
      }
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  storage primary { type: postgres }
  resource salesState { for: Tickets, kind: state, use: primary }
  deployable app {
    platform: elixir
    design: coreComponents
    contexts: [Tickets]
    dataSources: [salesState]
    serves: SalesApi
    ui: Web
    port: 4000
${deployAuth}  }
}
`;
}

async function sidebar(opts: { auth: boolean; gate?: string }): Promise<string> {
  const files = await generateSystemFiles(system(opts));
  const src = files.get("app/lib/app_web/components/sidebar.ex");
  expect(src, "sidebar.ex not emitted").toBeDefined();
  return src!;
}

describe("phoenix sidebar — menu-link gate", () => {
  it("leaves an ungated page's link unwrapped", async () => {
    const src = await sidebar({ auth: true });
    // Only ONE `if` wrapper (Admin); Public is not gated.
    const ifCount = src.split("<%= if (").length - 1;
    expect(ifCount).toBe(1);
    // The Public link's <.link> is not immediately preceded by an `if`.
    const publicIdx = src.indexOf('navigate={~p"/public"}');
    const before = src.slice(0, publicIdx);
    expect(before.lastIndexOf("<%= if (")).toBeLessThan(before.lastIndexOf("<% end %>"));
  });

  it("REFUSES a non-currentUser predicate instead of silently leaving the link ungated", async () => {
    // This case used to assert the sidebar emitted NO `if` wrapper for
    // `requires open == true` — "the sidebar can't evaluate it, so the link
    // stays ungated even though auth is on".  That is the same degrade the
    // header above calls out for the two no-auth cases: an authorization rule
    // the author wrote, turned into an ungated link with no diagnostic.
    //
    // `loom.page-gate-not-client-evaluable` now refuses it at phase ⑦ — `open`
    // is an aggregate field, and a page gate is evaluated in the BROWSER before
    // the page's data is read, so there is nothing to evaluate it against.  The
    // model never reaches the emitter, which is why this asserts the refusal
    // rather than the emitted output.  The sidebar's genuinely-ungated path is
    // still covered, by the ungated-page cases above.
    const loom = await buildLoomModel(system({ auth: true, gate: "requires open == true" }));
    const errs = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errs.map((d) => d.code)).toContain("loom.page-gate-not-client-evaluable");
    expect(errs.find((d) => d.code === "loom.page-gate-not-client-evaluable")!.message).toContain(
      "`open` is outside that set",
    );
  });

  it("REFUSES a no-auth ui whose page gate reads currentUser", async () => {
    // The combination the two no-auth cases above used to rely on.  A page gate
    // reading `currentUser` with no verified session user has nothing to
    // evaluate against, so it is refused rather than silently dropped — which
    // is what the sidebar emitter did before, turning an authorization rule
    // into an ungated link with no diagnostic.
    // The principal is declared (`user { }`), so the claim read itself is
    // legal; what the ui lacks is the auth that would bind it.
    const loom = await buildLoomModel(
      system({ auth: false }).replace(
        "system Acme {",
        "system Acme { roles { agent }\n  user { id: string  role: string }",
      ),
    );
    const codes = validateLoomModel(loom)
      .filter((d) => d.severity === "error")
      .map((d) => d.code);
    expect(codes).toContain("loom.current-user-needs-auth-ui");
  });
});
