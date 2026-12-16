// Feliz `Action { instance.op }` — the one-click operation button (the fieldless
// sibling of OperationForm).  A parameterless public op invoked on a single-record
// QueryView instance dispatches a trigger Msg carrying the route id → a
// `POST /<id>/<op>` (empty body) → a Done result that refetches the detail.  Under
// `auth: ui`, a currentUser-only op `requires` hides the button via the decoded
// claims (the action-level mirror of the page gate).  Proven to Fable-compile
// (SDK 8.0) plain and gated.

import { describe, expect, it } from "vitest";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";

const DETAIL = (opBody: string, auth = "") => `
system Storefront {
  ${auth ? "user { id: string  role: string }" : ""}
  api ShopApi with scaffoldApi(of: Catalog)
  subdomain Catalog {
    context Cat with scaffoldHandlers {
      aggregate Product {
        name: string
        active: bool
        operation activate() { ${opBody} active := true }
      }
      repository Products for Product { }
    }
  }
  storage db { type: postgres }
  resource catState { for: Cat, kind: state, use: db }
  ui WebApp {
    api Shop: ShopApi
    page Home { route: "/"  body: Heading { "Home", level: 1 } }
    page ProductDetail {
      route: "/products/:id"
      body: QueryView {
        of: Shop.Product.byId(id), single: true,
        loading: Text { "…" }, error: Text { "err" }, empty: Text { "none" },
        data: p => Stack { Heading { p.name, level: 1 }, Action { p.activate } }
      }
    }
  }
  deployable api { platform: node contexts: [Cat] dataSources: [catState] serves: ShopApi port: 3000 ${auth ? "auth: required" : ""} }
  deployable web { platform: feliz design: corporate targets: api ui: WebApp { Shop: api } port: 3005 ${auth ? "auth: ui" : ""} }
}
`;

describe("feliz Action(x.op)", () => {
  it("REFUSES a param-carrying op at phase ⑦, and emits a comment (not broken F#)", async () => {
    // An op WITH a parameter is an OperationForm, not an Action.
    // `loom.action-op-has-params` now REJECTS the model: the gate reads the
    // instance ref's declared aggregate type, and a `QueryView` `data:` binding
    // used to carry the `string` placeholder — so the gate was silent on the one
    // shape it exists for and this reached the emitter at all.  The seam's own
    // comment is still what the walker emits for the model that reaches it.
    const src = `
system S {
  api A with scaffoldApi(of: Sub)
  subdomain Sub { context C with scaffoldHandlers {
    aggregate Product { name: string  active: bool  operation bump(by: int) { active := true } }
    repository Products for Product { }
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  ui W { api Shop: A
    page Home { route: "/"  body: Heading { "H", level: 1 } }
    page D { route: "/products/:id"
      body: QueryView { of: Shop.Product.byId(id), single: true,
        loading: Text { "x" }, error: Text { "x" }, empty: Text { "x" },
        data: p => Action { p.bump } } } }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  deployable web { platform: feliz design: corporate targets: api ui: W { Shop: api } port: 3005 }
}`;
    await expect(generateSystemFiles(src)).rejects.toThrow(/loom\.action-op-has-params/);
    const files = await generateSystemFilesUnchecked(
      src,
      "the phase-⑦ refusal above IS the subject; this asserts what the seam " +
        "emits for the model that reaches it",
    );
    const app = [...files.entries()].find(([p]) => p.endsWith("src/App.fs"))![1];
    expect(app).not.toContain("mutateAsync");
    expect(app).toContain("Action(p.bump): no parameterless public operation in scope");
  });

  it("validates cleanly through validateLoomModel", async () => {
    const { errors } = await parseString(DETAIL(""), { validate: true });
    expect(errors).toEqual([]);
  });
});
