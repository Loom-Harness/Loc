// `signOut()` — the view effect that ends the session of a ui behind
// `auth: ui`.  Legal as a call statement in a page or component `action` body;
// refused in any other position, with arguments, on a deployable without
// `auth: ui`, and on a frozen target.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const system = (ui: string, opts: { authUi?: boolean; frontend?: string } = {}) => {
  const frontend = opts.frontend ?? "react";
  return bindUiApis(`
system Demo {
  user { id: string  role: string }
  auth {
    enforcement: opt
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: env("OIDC_AUDIENCE") }
    sessions: cookie
    claims: { role: "realm_access.roles" }
  }
  subdomain S { context C has handlers { aggregate Order has crud { customerId: string } } }
  api A has routes(of: S)
  ui Web {
    framework: ${frontend}
    ${ui}
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api {
    platform: node
    contexts: [C]
    dataSources: [st]
    serves: A
    port: 3000
    auth: required
  }
  deployable web {
    platform: web${designClauseFor(frontend)}
    targets: api
    ui: Web
    port: 3001${opts.authUi === false ? "" : "\n    auth: ui"}
  }
}`);
};

async function diagnostics(src: string) {
  const { model, errors } = await parseString(src);
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

const codes = async (ui: string, opts?: Parameters<typeof system>[1]) =>
  (await diagnostics(system(ui, opts))).filter((d) => d.code === "loom.action-sign-out");

describe("signOut() effect", () => {
  it("is legal in a page action body", async () => {
    expect(
      await codes(`page Home { route: "/" body: Button { "Out", onClick: leave }
        action leave() { signOut() } }`),
    ).toEqual([]);
  });

  it("is legal in a component action body hosted by a frame region", async () => {
    expect(
      await codes(`frame: Frame { banner: { end: Account {} } }
        component Account() {
          action leave() { signOut() }
          body: Button { "Out", onClick: leave }
        }
        page Home { route: "/" body: Text { "hi" } }`),
    ).toEqual([]);
  });

  it("is refused in a lambda handler", async () => {
    const found = await codes(
      `page Home { route: "/" body: Button { "Out", onClick: e => { signOut() } } }`,
    );
    expect(found.map((d) => d.message).join("\n")).toMatch(/only an `action` body/);
  });

  it("is refused in a value position (a `then:` slot)", async () => {
    const found = await codes(
      `page Home { route: "/" body: Button { "Out", onClick: e => signOut() } }`,
    );
    expect(found.length).toBeGreaterThan(0);
  });

  it("is refused with arguments", async () => {
    const found = await codes(`page Home { route: "/" body: Button { "Out", onClick: leave }
        action leave() { signOut("now") } }`);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toMatch(/takes no arguments/);
  });

  it("is refused on a deployable without `auth: ui`", async () => {
    const found = await codes(
      `page Home { route: "/" body: Button { "Out", onClick: leave }
        action leave() { signOut() } }`,
      { authUi: false },
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toMatch(/does not declare `auth: ui`/);
  });

  it("is refused on a frozen ui framework", async () => {
    const all = await diagnostics(
      system(
        `page Home { route: "/" body: Button { "Out", onClick: leave }
          action leave() { signOut() } }`,
        { frontend: "vue" },
      ),
    );
    const frozen = all.filter((d) => d.code === "loom.target-frozen-unsupported");
    expect(frozen.map((d) => d.message).join("\n")).toMatch(/signOut/);
  });

  it("is refused inside a store action", async () => {
    const all = await diagnostics(
      system(`store S { state { n: int = 0 } action out() { signOut() } }
        page Home { route: "/" body: Text { "hi" } }`),
    );
    expect(all.some((d) => d.code === "loom.store-action-view-effect")).toBe(true);
  });
});
