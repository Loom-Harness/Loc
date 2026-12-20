// `frame:` on a ui and an area, `Frame` only as its value, and `NavLink` to a
// page without parameters — the AST rules of the frame (`validators/frame.ts`).

import { describe, expect, it } from "vitest";
import { frameOfPage } from "../../../src/ir/plan/page-frame.js";
import type { ExprIR } from "../../../src/ir/types/loom-ir.js";
import { isFrameClause, isSystem, isUi, type Model } from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { lspCodes } from "../../_helpers/diagnostics.js";
import { toLoomModel } from "../../_helpers/ir.js";
import { parseString, parseValid } from "../../_helpers/parse.js";

const sys = (members: string) => `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api SubApi has routes(of: Sub)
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
  it("refuses a component holding state in a frame region, directly or nested", async () => {
    const picker = 'component Picker() { state { open: bool = false }  body: Text { "p" } }';
    const menu = "component Menu() { body: Nav { Picker {} } }";
    expect(await codes(`${picker}  frame: Frame { nav: Picker {} }`)).toEqual([
      "loom.frame-local-state",
    ]);
    expect(await codes(`${picker}  ${menu}  frame: Frame { nav: Menu {} }`)).toEqual([
      "loom.frame-local-state",
    ]);
    expect(
      await codes(`${picker}  area A { subframe: Subframe { side: Picker {} }  ${HOME} }`),
    ).toEqual(["loom.frame-local-state"]);
    // A stateless component, and a stateful one on a page, are fine.
    expect(
      await codes(
        `${menu.replace("Picker {}", "NavLink { Home() }")}  ${HOME}  frame: Frame { nav: Menu {} }`,
      ),
    ).toEqual([]);
    expect(await codes(`${picker}  page P { route: "/p"  body: Picker {} }`)).toEqual([]);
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
  it("refuses notFound on an area frame", async () => {
    expect(
      await codes(
        'area A { frame: Frame { notFound: Text { "x" } }  page P { route: "/p"  body: Text { "p" } } }',
      ),
    ).toEqual(["loom.frame-not-found-area"]);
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

describe("frame: extern from", () => {
  it("is accepted on a ui and on an area, with no notFound rule", async () => {
    expect(
      await codes(`${HOME}
        frame: extern from "./shell/Shell"
        area Field { frame: extern from "./frames/Tabs"  page F { route: "/f"  body: Text { "f" } } }`),
    ).toEqual([]);
  });
  it("counts as the duplicate of a second frame:", async () => {
    expect(await codes('frame: extern from "./a"  frame: none')).toEqual(["loom.frame-duplicate"]);
  });
  it("lowers to an externPath with no markup, and is not `none`", async () => {
    const doc = await parseValid(
      sys(`${HOME}
        frame: extern from "./shell/Shell"
        area Field { frame: extern from "./frames/Tabs"  page F { route: "/f"  body: Text { "f" } } }`),
    );
    const ui = toLoomModel(doc).systems[0]!.uis[0]!;
    expect(ui.frames).toEqual([
      { area: [], externPath: "./shell/Shell" },
      { area: ["field"], externPath: "./frames/Tabs" },
    ]);
    const page = ui.pages.find((p) => p.name === "F")!;
    expect(frameOfPage(ui, page)?.externPath).toBe("./frames/Tabs");
  });
  it("prints back as the same clause", async () => {
    const doc = await parseValid(sys(`${HOME} frame: extern from "./shell/Shell"`));
    const ui = (doc as Model).members.flatMap((m) =>
      isSystem(m) ? m.members.filter(isUi) : [],
    )[0]!;
    const clause = ui.members.find(isFrameClause)!;
    expect(printStructural(clause)).toBe('frame: extern from "./shell/Shell"');
  });
});
