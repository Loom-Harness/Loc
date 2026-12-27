// Where a page may use what an api read answers, and what names a page.
//
// A page holds a read as a query.  An element of a body waits for its answer
// (`test/behavioral/route-read-ui.ddd` drives that in a browser); nothing else
// does, so the other places are refused, each once.

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

const model = (ui: string, auth = "ui") => `
system S {
  roles { admin }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate Doc has crud { title: string  pages: int }
    query DocCount { k: string }
    queryHandler DocCount(q: DocCount): int { return 1 }
  } }
  api A has routes(of: M) { route GET "/doc-count" send C.DocCount }
  ui U { framework: react
    ${ui}
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required }
  deployable web { platform: web design: shadcn targets: d ui: U { A: d } port: 3001 auth: ${auth} }
}`;

const page = (members: string, body: string) => `
  page P(id: Doc id) { route: "/p/:id"  state { s: string = ""  n: int = 0 }
    use doc = A.getDocById(id: id)
    ${members}
    body: ${body} }`;

const errors = async (ui: string, auth?: string) =>
  (await validate(model(ui, auth))).diagnostics.filter(
    // A page here need not read the api it is bound to.
    (d) => d.severity === "error" && d.code !== "loom.ui-binding-unused",
  );
const codes = async (ui: string) => (await errors(ui)).map((d) => d.code);

const OUT = "loom.api-answer-out-of-place";
const GO = 'Stack { Button { "a", onClick: go }, Text { s } }';

describe(OUT, () => {
  it.each([
    ["a derived", page("derived t: string = doc.data.title", "Text { t }"), "derived 't'"],
    ["a derived's flag", page("derived w: bool = doc.isLoading", 'Text { w ? "a" : "b" }'), "'w'"],
    ["a page title", page("title: doc.data.title", 'Text { "a" }'), "page title"],
    ["an assignment", page("action go() { s := doc.data.title }", GO), "action 'go'"],
    ["a let", page('action go() { let c = A.docCount(k: "x")  n := c }', GO), "A.docCount"],
    [
      "a state default",
      `page Q { route: "/q" state { c: int = A.docCount(k: "x") } body: Text { c } }`,
      "state 'c'",
    ],
  ])("refuses %s, once", async (_place, ui, says) => {
    const found = await errors(ui);
    expect(found.map((d) => d.code)).toEqual([OUT]);
    expect(found[0]?.message).toContain(says);
  });

  it("refuses a list as text, by the name the author calls it", async () => {
    const found = await errors(page("", "Stack { A.listDoc() }"));
    expect(found.map((d) => d.code)).toEqual([OUT]);
    expect(found[0]?.message).toContain("A.listDoc(…)");
  });

  it.each([
    ["an element", page("", "Stack { Text { doc.data.title }, Badge { doc.data.title } }")],
    ["a call as a value", page("", 'Text { A.docCount(k: "x") }')],
    [
      "a choice of elements",
      page("", 'Stack { doc.data.pages > 1 ? Text { "a" } : Text { "b" } }'),
    ],
    ["a tested read", page("", 'Text { match { doc.isLoading => "…", else => doc.data.title } }')],
    [
      "a handler's argument",
      page("action go(t: string) { s := t }", 'Button { "a", onClick: go(doc.data.title) }'),
    ],
    ["a flag in an action", page('action go() { if doc.isLoading { s := "a" } }', 'Text { "a" }')],
  ])("leaves %s alone", async (_place, ui) => {
    expect(await codes(ui)).not.toContain(OUT);
  });
});

describe("loom.page-navigate-unknown", () => {
  const go = (target: string, more = "") => `
    page Start { route: "/"  action go() { navigate(${target}) }  body: Button { "a", onClick: go } }
    page Rows { route: "/doc_rows"  body: Text { "a" } } ${more}`;

  it("refuses a page nobody declares and suggests the nearest", async () => {
    const found = await errors(go("Strat"));
    expect(found.map((d) => d.code)).toEqual(["loom.page-navigate-unknown"]);
    expect(found[0]?.message).toContain("Did you mean 'Start'?");
  });

  it.each(["Rows", "DocRows", '"/anywhere"'])("allows %s", async (target) => {
    // `DocRows` is no page, and the path the walker makes of it, `/doc_rows`, is one.
    expect(await codes(go(target))).toEqual([]);
  });
});

describe("loom.page-gate-unenforced", () => {
  const gated = `
    page Admin { route: "/admin"  requires currentUser.role == admin  body: Text { "a" } }
    page Open { route: "/open"  body: Text { "a" } }`;
  const warned = async (ui: string, auth: string) =>
    (await validate(model(ui, auth))).diagnostics.filter(
      (d) => d.code === "loom.page-gate-unenforced",
    );

  it("warns of a gate no sign-in enforces, naming the gated pages", async () => {
    const found = await warned(gated, "required");
    expect(found.map((d) => d.severity)).toEqual(["warning"]);
    expect(found[0]?.message).toContain("page 'Admin'");
    expect(found[0]?.message).not.toContain("'Open'");
  });

  it("says nothing where `auth: ui` enforces it, or no page has a gate", async () => {
    expect(await warned(gated, "ui")).toEqual([]);
    expect(await warned('page Open { route: "/open"  body: Text { "a" } }', "required")).toEqual(
      [],
    );
  });
});
