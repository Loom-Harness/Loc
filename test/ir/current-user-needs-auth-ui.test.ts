// `loom.current-user-needs-auth-ui` — a page/component that reads
// `currentUser` on a deployable that binds no verified session.
//
// `currentUser` in a page body is the SESSION user, and the only thing that
// materialises one is the auth guard: `auth: ui` on a frontend deployable
// (React's `const currentUser = useSession().user` and its Vue/Svelte/Angular/
// Feliz twins) or `auth: required` on a deployable that renders the ui on the
// server (Phoenix `LiveAuth.on_mount` assigns `@current_user`).  Without one —
// `auth: required` on a frontend, or on a backend embedding an SPA, included —
// nothing downstream re-checks the read: react emits `currentUser.email`
// against no binding, flutter invalid Dart, feliz a `CurrentUser` match on a
// Model with no such field.  The model compiled clean and the claim read was
// garbage at runtime — this gate makes it a compile error.
//
// The positive control matters as much as the negative one: the SAME model
// with `auth: ui` added must stay clean, or the gate is just noise.
//
// A read inside a COMPONENT is covered too, and is the reason this file grew a
// third `where`: a component renders INTO a page, so the read is exactly as
// dangling, but `lowerComponent` used to thread `user: undefined` where
// `lowerPage` threads the system's user block — so the component's
// `currentUser` lowered to an unresolved ref and never reached this gate
// (audit finding A9).  The lowering threads it now; these cases pin that.
//
// NOT covered here: a missing `user { … }` block.  Without one the token never
// resolves to a principal at all, and `loom.auth-no-user-block` already names it.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";

async function currentUserErrors(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error" && d.code === "loom.current-user-needs-auth-ui")
    .map((d) => d.message);
}

/** `where` places the `currentUser.email` read; `auth` is the frontend
 *  deployable's auth clause (`` = none).
 *
 *  `requires` is the SECURITY-shaped placement, and the one the check's
 *  `UiRenderHost` shape originally left out: a page gate expression is exactly
 *  where a `currentUser` read is load-bearing, and without a session binding it
 *  renders against nothing — an access check that can never evaluate, shipped
 *  from a model that validated clean. */
function sys(opts: { where: "page" | "action" | "requires" | "component"; auth?: string }): string {
  const user = "user { id: string email: string }";
  const auth = opts.auth ? opts.auth : "";
  const read = "Text { `hello ${currentUser.email}` }";
  const uiBody =
    opts.where === "requires"
      ? `page X {
             route: "/x"
             requires currentUser.email == "root@example.com"
           body: Stack { Text { "hello" } }
         }`
      : opts.where === "page"
        ? `page X { route: "/x"  body: Stack { ${read} } }`
        : opts.where === "component"
          ? `component Greeting() { body: Stack { ${read} } }
           page X { route: "/x" body: Stack { Greeting() } }`
          : `page X {
             route: "/x"
             state { greeting: string = "" }
             action greet() { greeting := currentUser.email }
           body: Stack { Button { "greet", onClick: greet } }
         }`;
  return bindUiApis(`
system S {
  ${user}
  auth { provider: keycloak oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") } }
  subdomain Sales {
    context Orders has handlers {
      aggregate Customer { name: string }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  ui WebApp {
    framework: react
    ${uiBody}
  }
  deployable api { platform: node, contexts: [Orders], serves: SalesApi, port: 3000, auth: required }
  deployable web { platform: web design: mantine, targets: api, port: 3001, ui: WebApp ${auth} }
}
`);
}

describe("loom.current-user-needs-auth-ui", () => {
  for (const where of ["page", "action", "requires", "component"] as const) {
    it(`rejects a currentUser read in a ${where} with no auth guard`, async () => {
      const errs = await currentUserErrors(sys({ where }));
      expect(errs.length, `expected the gate to fire for a ${where} read`).toBe(1);
      if (where === "component") expect(errs[0]).toContain("component 'Greeting'");
      expect(errs[0]).toContain("'web'");
      expect(errs[0]).toContain("currentUser");
      // The message must name the fix, not just the symptom.
      expect(errs[0]).toContain("auth: ui");
    });

    // Positive control — the same model, guard added, must be silent.
    it(`accepts the same ${where} read once the deployable declares auth: ui`, async () => {
      expect(await currentUserErrors(sys({ where, auth: "auth: ui" }))).toEqual([]);
    });
  }

  it("fires on a `requires` gate even though the BODY never mentions currentUser", async () => {
    // The regression this pins: the walked-member shape (`UiRenderHost`) listed
    // body / state / derived / actions and NOT `requires`, so the one placement
    // where the read is an access check went ungated.  The body here is a plain
    // string — the gate must come from the `requires` expression alone.
    const src = sys({ where: "requires" });
    expect(src).not.toContain("${currentUser");
    expect((await currentUserErrors(src)).length).toBe(1);
  });

  it("stays silent on a ui with no currentUser read at all", async () => {
    const clean = sys({ where: "page" }).replace(
      "Text { `hello ${currentUser.email}` }",
      'Text { "hello" }',
    );
    expect(await currentUserErrors(clean)).toEqual([]);
  });
});

// `auth: required` binds a session only where the server renders the ui.  On a
// client-state ui it mounts no AuthGate, so a read would import a module that is
// never written.
describe("loom.current-user-needs-auth-ui under auth: required", () => {
  const onFrontend = (where: "page" | "action" | "requires" | "component") =>
    sys({ where, auth: "auth: required" });

  for (const where of ["page", "action", "component"] as const) {
    it(`rejects a currentUser read in a ${where} on a frontend deployable`, async () => {
      const errs = await currentUserErrors(onFrontend(where));
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain("'web'");
    });
  }

  // The read sites a page has besides its body and actions.
  for (const [where, member] of [
    ["derived", "derived g: string = currentUser.email"],
    ["state", "state { g: string = currentUser.email }"],
  ] as const) {
    it(`rejects a currentUser read in ${where} on a frontend deployable`, async () => {
      const src = onFrontend("page").replace(
        "body: Stack { Text { `hello ${currentUser.email}` } }",
        `${member} body: Stack { Text { g } }`,
      );
      expect(await currentUserErrors(src)).toHaveLength(1);
    });
  }

  it("rejects a currentUser read in a page title", async () => {
    const src = onFrontend("page").replace(
      "body: Stack { Text { `hello ${currentUser.email}` } }",
      'title: currentUser.email body: Stack { Text { "hello" } }',
    );
    expect(await currentUserErrors(src)).toHaveLength(1);
  });

  it("rejects a currentUser read in a frame region", async () => {
    const src = onFrontend("page")
      .replace("Text { `hello ${currentUser.email}` }", 'Text { "hello" }')
      .replace(
        "ui WebApp {",
        "ui WebApp { frame: Frame { banner: { start: Text { currentUser.email } } }",
      );
    expect(src).toContain("frame: Frame");
    const errs = await currentUserErrors(src);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain("a frame");
  });

  // The client renders no page guard without `auth: ui` and the backend's 403
  // decides, so the model builds; scaffolded pages carry `policy` gates.
  it("accepts a `requires` gate alone, which emits no client guard", async () => {
    expect(await currentUserErrors(onFrontend("requires"))).toEqual([]);
  });

  it("stays silent on the same deployable with no currentUser read", async () => {
    const clean = onFrontend("page").replace(
      "Text { `hello ${currentUser.email}` }",
      'Text { "hello" }',
    );
    expect(await currentUserErrors(clean)).toEqual([]);
  });

  const hosted = (platform: string, framework: string, design: string) =>
    sys({ where: "page" })
      .replace("framework: react", `framework: ${framework}`)
      .replace(
        "deployable web { platform: web design: mantine, targets: api, port: 3001, ui: WebApp  }",
        "",
      )
      .replace(
        "platform: node, contexts: [Orders], serves: SalesApi,",
        `platform: ${platform}, contexts: [Orders], serves: SalesApi, ui: WebApp, design: ${design},`,
      );

  for (const platform of ["dotnet", "java", "python", "elixir"]) {
    it(`rejects a currentUser read in an SPA embedded in a ${platform} backend`, async () => {
      const errs = await currentUserErrors(hosted(platform, "react", "shadcn"));
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain("'api'");
    });
  }

  it("accepts the read on a LiveView ui, where the request principal is the session", async () => {
    const src = hosted("elixir", "phoenixLiveView", "coreComponents");
    expect(src).toContain("ui: WebApp, design: coreComponents");
    expect(await currentUserErrors(src)).toEqual([]);
  });
});
