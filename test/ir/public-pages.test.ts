// Public pages (`requires true` under `auth: ui`): which pages are, what a
// visitor reaches from them, the read of `currentUser` nobody tested, and the
// refusal on a frozen target.  The behaviour is `test/behavioral/public-pages-ui`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { navLinkGate } from "../../src/ir/plan/nav-link-gate.js";
import { isPublicPage, pageAccess, visitorReach } from "../../src/ir/plan/public-pages.js";
import type { UiIR } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const system = (ui: string, opts: { authUi?: boolean; frontend?: string } = {}) => {
  const frontend = opts.frontend ?? "react";
  return `
system Demo {
  roles { agent }
  user { id: string  role: string }
  auth {
    enforcement: opt
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: env("OIDC_AUDIENCE") }
    sessions: cookie
    claims: { role: "realm_access.roles" }
  }
  subdomain S { context C has handlers { aggregate Order has crud { name: string } } }
  api A has routes(of: S)
  ui Web { framework: ${frontend} ${ui} }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required }
  deployable web {
    platform: web${designClauseFor(frontend)} targets: api ui: Web port: 3001${opts.authUi === false ? "" : " auth: ui"}
  }
}
language Domain { term Order { plural: Orders } }`;
};

async function model(src: string) {
  const { model: ast, errors } = await parseString(src);
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return enrichLoomModel(lowerModel(ast));
}
const uiOf = async (ui: string): Promise<UiIR> => (await model(system(ui))).systems[0]!.uis[0]!;
const messages = async (code: string, ui: string, opts?: Parameters<typeof system>[1]) =>
  validateLoomModel(await model(system(ui, opts)))
    .filter((d) => d.code === code)
    .map((d) => d.message);
const absent = (ui: string, opts?: Parameters<typeof system>[1]) =>
  messages("loom.current-user-may-be-absent", ui, opts);

describe("which pages are public", () => {
  it("only a gate that is exactly `requires true` opens a page", async () => {
    const ui = await uiOf(`
      page Open { route: "/" requires true body: Text { "a" } }
      page Plain { route: "/plain" body: Text { "a" } }
      page Gated { route: "/gated" requires currentUser.role == agent body: Text { "a" } }
      page Either { route: "/either" requires true || currentUser.role == agent body: Text { "a" } }`);
    expect(ui.pages.filter(isPublicPage).map((p) => p.name)).toEqual(["Open"]);
    // The closed ones first: of two routes that fit an address equally, sign-in wins.
    expect(pageAccess(ui)).toEqual([
      { route: "/plain", open: false },
      { route: "/gated", open: false },
      { route: "/either", open: false },
      { route: "/", open: true },
    ]);
    // A link to a public page is always shown.
    expect(ui.pages.map((p) => navLinkGate(p, true) !== undefined)).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });

  it("a visitor reaches the components a public page renders, and the frames around it", async () => {
    const ui = await uiOf(`
      frame: Frame { banner: { start: Brandy {} } }
      component Brandy() { body: Inner {} }
      component Inner() { body: Text { "x" } }
      component Closed() { body: Text { "x" } }
      page Open { route: "/" requires true body: Text { "a" } }
      page Desk { route: "/desk" body: Closed {} }
      area Kiosk {
        frame: Frame { banner: { start: Text { "k" } } }
        page Till { route: "/till" body: Text { "a" } }
      }`);
    const reach = visitorReach(ui);
    expect([...reach.components.keys()].sort()).toEqual(["Brandy", "Inner"]);
    expect([...reach.frames.keys()]).toEqual([""]);
  });
});

describe("loom.current-user-may-be-absent", () => {
  const open = (body: string, more = "") =>
    `page Open { route: "/" requires true ${more} body: ${body} }`;

  it.each([
    ["a bare read", "Text { currentUser.id }"],
    [
      "a test the read is not behind",
      `Stack { currentUser != null ? Text { "x" } : Text { "y" }, Text { currentUser.id } }`,
    ],
    ["the wrong branch", `currentUser != null ? Text { "x" } : Text { currentUser.id }`],
    [
      "an `||` that lets nobody through",
      `(currentUser != null || 1 < 2) ? Text { currentUser.id } : Text { "y" }`,
    ],
    ["a default behind the read", `Text { currentUser.id ?? "nobody" }`],
  ])("refuses %s", async (_what, body) => {
    const found = await absent(open(body));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^page 'Open' reads `currentUser`/);
  });

  it.each([
    ["a ternary", `currentUser != null ? Text { currentUser.id } : Text { "y" }`],
    ["the null on the left", `null == currentUser ? Text { "y" } : Text { currentUser.id }`],
    [
      "an `&&` chain",
      `(currentUser != null && currentUser.role == agent) ? Text { currentUser.id } : Text { "y" }`,
    ],
    [
      "an `||` chain",
      `(currentUser == null || currentUser.role != agent) ? Text { "y" } : Text { currentUser.id }`,
    ],
    ["a match", `match { currentUser == null => Text { "y" }, else => Text { currentUser.id } }`],
  ])("accepts %s", async (_what, body) => {
    expect(await absent(open(body))).toEqual([]);
  });

  it("covers a derived value, a component and a frame that a public page has on screen", async () => {
    expect(await absent(open("Text { who }", "derived who: string = currentUser.id"))).toHaveLength(
      1,
    );
    const shared = `component Who() { body: Text { currentUser.id } }
      page Desk { route: "/desk" body: Who {} }`;
    expect(await absent(`${shared} ${open('Text { "a" }')}`)).toEqual([]);
    const reached = await absent(`${shared} ${open("Who {}")}`);
    expect(reached).toHaveLength(1);
    expect(reached[0]).toMatch(/^component 'Who' .*page 'Open'/);
    const framed = await absent(
      `frame: Frame { banner: { start: Text { currentUser.id } } } ${open('Text { "a" }')}`,
    );
    expect(framed[0]).toMatch(/^the frame reads/);
  });

  it("says nothing without a public page, or without sign-in on the ui", async () => {
    expect(await absent(`page Desk { route: "/" body: Text { currentUser.id } }`)).toEqual([]);
    expect(await absent(open("Text { currentUser.id }"), { authUi: false })).toEqual([]);
  });
});

describe("signIn()", () => {
  const enter = (where: string) => `page Open { route: "/" requires true ${where} }`;
  it("stands in an action body only, without arguments, on a ui with `auth: ui`", async () => {
    const code = "loom.action-sign-in";
    const ok = enter(`body: Button { "In", onClick: go } action go() { signIn() }`);
    expect(await messages(code, ok)).toEqual([]);
    expect(await messages(code, ok, { authUi: false })).toHaveLength(1);
    expect(
      await messages(code, enter(`body: Button { "In", onClick: go } action go() { signIn("x") }`)),
    ).toHaveLength(1);
    expect(
      (await messages(code, enter(`body: Button { "In", onClick: e => signIn() }`))).length,
    ).toBeGreaterThan(0);
  });
});

describe("a frozen ui framework", () => {
  it("refuses a public page and signIn()", async () => {
    const found = await messages(
      "loom.target-frozen-unsupported",
      `page Open { route: "/" requires true body: Button { "In", onClick: go } action go() { signIn() } }`,
      { frontend: "vue" },
    );
    expect(found.join("\n")).toMatch(/page 'Open' of ui 'Web'/);
    expect(found.join("\n")).toMatch(/signIn/);
  });
});
