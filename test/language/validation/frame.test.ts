// `frame:` on a ui and an area, `Frame` only as its value, and `NavLink` to a
// page without parameters — the AST rules of the frame (`validators/frame.ts`).

import { describe, expect, it } from "vitest";
import { frameOfPage } from "../../../src/ir/plan/page-frame.js";
import type { ExprIR } from "../../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { lspCodes } from "../../_helpers/diagnostics.js";
import { toLoomModel } from "../../_helpers/ir.js";
import { parseString, parseValid } from "../../_helpers/parse.js";

const sys = (members: string) => `
system S {
  subdomain Sub { context C {
    aggregate Thing with crudish { name: string }
    repository Things for Thing
  } }
  api SubApi from Sub
  ui WebApp {
    framework: react
    ${members}
  }
}`;

async function codes(members: string): Promise<string[]> {
  const { diagnostics } = await parseString(sys(members), { validate: true });
  return lspCodes(diagnostics).filter(
    (c) => c.startsWith("loom.frame-") || c.startsWith("loom.link-"),
  );
}

const HOME = 'page Home { route: "/"  title: "Home"  body: Text { "h" } }';

describe("frame: — validation", () => {
  it("accepts a ui frame, an area frame and `frame: none`", async () => {
    expect(
      await codes(`${HOME}
        frame: Frame { banner: { start: Anchor { "S", to: Home() }, end: Text { "e" } },
                       nav: Nav { NavLink { Home() } }, footer: Text { "f" }, notFound: Text { "n" } }
        area Admin { frame: Frame { banner: { start: Text { "a" } } }  page U { route: "/u"  body: Text { "u" } } }
        area Kiosk { frame: none  page K { route: "/k"  body: Text { "k" } } }`),
    ).toEqual([]);
  });
  it("refuses a second frame in one scope, and a value that is not a Frame", async () => {
    expect(await codes("frame: none  frame: none")).toEqual(["loom.frame-duplicate"]);
    expect(await codes('frame: Text { "x" }')).toEqual(["loom.frame-value"]);
  });
  it("refuses Frame outside a frame:, and an unknown banner region", async () => {
    expect(await codes('page P { route: "/p"  body: Frame { } }')).toEqual([
      "loom.frame-misplaced",
    ]);
    expect(await codes('frame: Frame { banner: { left: Text { "x" } } }')).toEqual([
      "loom.frame-banner-field",
    ]);
  });
  it("refuses notFound on an area frame, and layout: under a ui with a frame", async () => {
    expect(
      await codes(
        'area A { frame: Frame { notFound: Text { "x" } }  page P { route: "/p"  body: Text { "p" } } }',
      ),
    ).toEqual(["loom.frame-not-found-area"]);
    expect(
      await codes(
        'area A { frame: none }  page P { route: "/p"  layout: none  body: Text { "p" } }',
      ),
    ).toEqual(["loom.frame-layout"]);
  });
  it("refuses a NavLink to a page with parameters, without a label, or without a page", async () => {
    expect(
      await codes('page P(n: int) { route: "/p/:n"  title: "P"  body: Nav { NavLink { P(1) } } }'),
    ).toEqual(["loom.link-navlink-params"]);
    expect(
      await codes('page P { route: "/p"  title: "P" + "x"  body: Nav { NavLink { P() } } }'),
    ).toEqual(["loom.link-navlink-label"]);
    expect(await codes('page P { route: "/p"  body: Nav { NavLink { label: "x" } } }')).toEqual([
      "loom.link-navlink-target",
    ]);
  });
});

describe("subframe: — validation", () => {
  const PAGES = 'page P { route: "/p"  title: "P"  body: Text { "p" } }';
  it("accepts a sub-frame on an area, alone or nested, beside a ui frame", async () => {
    expect(
      await codes(`${HOME}
        frame: Frame { nav: Nav { NavLink { Home() } } }
        area A {
          subframe: Subframe { side: Nav { NavLink { A.P() } }, top: Text { "t" }, loading: Text { "l" } }
          ${PAGES}
          area B { subframe: Subframe { top: Text { "b" } }  page Q { route: "/q"  body: Text { "q" } } }
        }`),
    ).toEqual([]);
  });
  it("refuses a sub-frame on a ui", async () => {
    expect(await codes('subframe: Subframe { top: Text { "t" } }')).toEqual([
      "loom.frame-subframe-ui",
    ]);
  });
  it("refuses a value that is not a Subframe, including `none`", async () => {
    expect(await codes("area A { subframe: none }")).toEqual(["loom.frame-subframe-value"]);
    expect(await codes('area A { subframe: Text { "x" } }')).toEqual(["loom.frame-subframe-value"]);
  });
  it("refuses a second sub-frame in one area, and a frame beside a sub-frame", async () => {
    expect(await codes("area A { subframe: Subframe { }  subframe: Subframe { } }")).toEqual([
      "loom.frame-duplicate",
    ]);
    expect(await codes("area A { frame: none  subframe: Subframe { } }")).toEqual([
      "loom.frame-subframe-with-frame",
    ]);
  });
  it("refuses Subframe outside a subframe:, and a notFound: or error: region", async () => {
    expect(await codes('page P { route: "/p"  body: Subframe { } }')).toEqual([
      "loom.frame-misplaced",
    ]);
    expect(await codes("frame: Subframe { }")).toEqual([
      "loom.frame-value",
      "loom.frame-misplaced",
    ]);
    expect(await codes('area A { subframe: Subframe { notFound: Text { "x" } } }')).toEqual([
      "loom.frame-subframe-region",
    ]);
    expect(await codes('area A { subframe: Subframe { error: Text { "x" } } }')).toEqual([
      "loom.frame-subframe-region",
    ]);
  });
  it("refuses layout: under a ui whose only shell clause is a sub-frame", async () => {
    expect(
      await codes(
        'area A { subframe: Subframe { } }  page P { route: "/p"  layout: none  body: Text { "p" } }',
      ),
    ).toEqual(["loom.frame-layout"]);
  });
});

describe("frame: — lowering", () => {
  it("lowers each frame clause with its area path, `none` without markup", async () => {
    const doc = await parseValid(
      sys(`${HOME}
        frame: Frame { nav: Nav { NavLink { Home() } } }
        area Kiosk { frame: none  page K { route: "/k"  body: Text { "k" } } }
        area Reports { page R { route: "/r"  body: Text { "r" } } }`),
    );
    const ui = toLoomModel(doc).systems[0]!.uis[0]!;
    expect(ui.frames!.map((f) => [f.area, f.markup !== undefined])).toEqual([
      [[], true],
      [["kiosk"], false],
    ]);
    const page = (name: string) => ui.pages.find((p) => p.name === name)!;
    expect(frameOfPage(ui, page("K"))?.markup).toBeUndefined();
    expect(frameOfPage(ui, page("R"))?.area).toEqual([]);
  });
  it("labels a NavLink by the page's constant title and links it to the page's route", async () => {
    const doc = await parseValid(sys(`${HOME} frame: Frame { nav: Nav { NavLink { Home() } } }`));
    const frame = toLoomModel(doc).systems[0]!.uis[0]!.frames![0]!.markup as ExprIR & {
      kind: "call";
    };
    const nav = frame.args[0] as ExprIR & { kind: "call" };
    const link = nav.args[0] as ExprIR & { kind: "call" };
    expect(link.name).toBe("NavLink");
    expect(link.args).toEqual([
      expect.objectContaining({ kind: "literal", value: "/" }),
      expect.objectContaining({ kind: "literal", value: "Home" }),
    ]);
    expect(link.argNames).toEqual([undefined, "label"]);
  });
});

describe("frame: — local state (loom.frame-local-state)", () => {
  const frameOf = (inner: string, extra = "") =>
    `${HOME} ${extra} frame: Frame { banner: { start: ${inner} } }`;
  it("refuses a write to a bare local name in a region", async () => {
    expect(await codes(frameOf('Button { "x", onClick: _ => { n := 1 } }'))).toEqual([
      "loom.frame-local-state",
    ]);
    expect(await codes(frameOf('Button { "x", onClick: _ => { n += 1 } }'))).toEqual([
      "loom.frame-local-state",
    ]);
  });
  it("refuses the same write inside a subframe: region", async () => {
    expect(
      await codes(
        `${HOME} area A { subframe: Subframe { top: Button { "x", onClick: _ => { n := 1 } } } }`,
      ),
    ).toEqual(["loom.frame-local-state"]);
  });
  it("allows a component with its own state, a store write and a navigation", async () => {
    expect(
      await codes(
        frameOf(
          "Counter { }",
          `component Counter() { state { n: int = 0 } body: Button { "+", onClick: _ => { n := n + 1 } } }`,
        ),
      ),
    ).toEqual([]);
    expect(
      await codes(
        frameOf(
          'Button { "x", onClick: _ => { Session.count := 1 } }',
          "store Session { state { count: int = 0 } }",
        ),
      ),
    ).not.toContain("loom.frame-local-state");
  });
});

describe("loom.page-unlinked", () => {
  async function unlinked(members: string): Promise<string[]> {
    const doc = await parseValid(sys(members));
    return validateLoomModel(toLoomModel(doc))
      .filter((d) => d.code === "loom.page-unlinked")
      .map((d) => d.message.match(/Page '(\w+)'/)![1]!);
  }
  const lost = 'page Lost { route: "/lost"  layout: none  body: Text { "l" } }';
  const target = (name: string) =>
    `page ${name} { route: "/${name.toLowerCase()}"  layout: none  body: Text { "t" } }`;
  it("warns on a page nothing points to, and not on the root page", async () => {
    expect(await unlinked(`${HOME} ${lost}`)).toEqual(["Lost"]);
  });
  it("counts a link from a page, a component, an action's navigate() and a frame NavLink", async () => {
    const t = (n: string) => target(n);
    expect(
      await unlinked(
        `${HOME} ${t("A")} page B { route: "/b"  layout: none  body: Anchor { "a", to: A() } }`,
      ),
    ).toEqual(["B"]);
    expect(
      await unlinked(
        `${HOME} ${t("A")} component C() { body: Anchor { "a", to: A() } }
         page B { route: "/b"  layout: none  body: C { } }`,
      ),
    ).toEqual(["B"]);
    expect(
      await unlinked(
        `${HOME} ${t("A")}
         page B { route: "/b"  layout: none  action go() { navigate(A()) }  body: Button { "g", onClick: go } }`,
      ),
    ).toEqual(["B"]);
    expect(
      await unlinked(
        `${HOME} page A { route: "/a"  body: Text { "a" } } frame: Frame { nav: Nav { NavLink { A(), label: "A" } } }`,
      ),
    ).toEqual([]);
  });
  it("does not count a page's link to itself", async () => {
    expect(
      await unlinked(
        `${HOME} page A(n: int) { route: "/a/:n"  body: Anchor { "again", to: A(n) } }`,
      ),
    ).toEqual(["A"]);
  });
  it("counts the auto sidebar and a menu block, and warns under a frame without a link", async () => {
    expect(await unlinked(`${HOME} page Shown { route: "/shown"  body: Text { "s" } }`)).toEqual(
      [],
    );
    expect(
      await unlinked(
        `${HOME} page Hid { route: "/hid"  menu { hidden: true }  body: Text { "s" } }`,
      ),
    ).toEqual(["Hid"]);
    expect(
      await unlinked(
        `${HOME} page Shown { route: "/shown"  body: Text { "s" } }
         menu { section "S" { link Shown } }`,
      ),
    ).toEqual([]);
    expect(
      await unlinked(`${HOME} page Shown { route: "/shown"  body: Text { "s" } } frame: Frame { }`),
    ).toEqual(["Shown"]);
  });
});
