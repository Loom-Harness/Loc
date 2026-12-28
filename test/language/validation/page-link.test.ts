// Typed page links: `Board()`, `Admin.Users()`, `Board(id)` name a page of the
// enclosing ui, are checked against the page's declared parameters, and lower
// to the page's route as a string — the same IR a written route string gets,
// so every frontend renders them through its existing link path.

import { describe, expect, it } from "vitest";
import type { ExprIR } from "../../../src/ir/types/loom-ir.js";
import { walkExprDeep } from "../../../src/ir/util/walk.js";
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
  return lspCodes(diagnostics).filter((c) => c.startsWith("loom.link-"));
}

const DETAIL = 'page Detail(id: Thing id) { route: "/things/:id"  body: Text { "d" } }';
const AREA = 'area Admin { page Users { route: "/admin/users"  body: Text { "u" } } }';

describe("typed page links — validation", () => {
  it("accepts a link to a top-level page, an area page, and a page with parameters", async () => {
    expect(
      await codes(`${DETAIL} ${AREA}
        page Board(id: Thing id) { route: "/board/:id"  body: Stack {
          Anchor { "a", to: Board(id) }, Button { "b", to: Admin.Users() }, Anchor { "c", to: Detail(id) }
        } action go() { navigate(Admin.Users()) } }`),
    ).toEqual([]);
  });
  it("links to a page that shares an element's name", async () => {
    const model = await parseValid(
      sys(`page Empty { route: "/e"  body: Text { "e" } }
        page P { route: "/p"  body: Anchor { "x", to: Empty() } }`),
    );
    const page = toLoomModel(model).systems[0]!.uis[0]!.pages.find((p) => p.name === "P")!;
    const strings: string[] = [];
    walkExprDeep(page.body!, (e: ExprIR) => {
      if (e.kind === "literal" && e.lit === "string") strings.push(e.value);
    });
    expect(strings).toContain("/e");
  });
  it("links to a page that shares an enum value's name", async () => {
    const { errors } = await parseString(
      sys(`page Home { route: "/"  body: Text { "h" } }
        page P { route: "/p"  body: Anchor { "x", to: Home() } }`).replace(
        "aggregate Thing",
        "enum Kind { Home, Work }  aggregate Thing",
      ),
      { validate: true },
    );
    expect(errors).toEqual([]);
  });
  it("refuses a wrong argument count and a wrong argument type", async () => {
    expect(
      await codes(`${DETAIL} page P { route: "/p"  body: Anchor { "x", to: Detail() } }`),
    ).toEqual(["loom.link-args"]);
    expect(
      await codes(`${DETAIL} page P { route: "/p"  body: Anchor { "x", to: Detail("s") } }`),
    ).toEqual(["loom.link-arg-type"]);
  });
  it("refuses a link to a page whose route placeholders are not declared parameters", async () => {
    expect(await codes('page P { route: "/p/:id"  body: Anchor { "x", to: P() } }')).toEqual([
      "loom.link-params-undeclared",
    ]);
  });
  it("refuses an unknown page inside a known area, and a link outside a link position", async () => {
    expect(
      await codes(`${AREA} page P { route: "/p"  body: Anchor { "x", to: Admin.Nope() } }`),
    ).toEqual(["loom.link-unknown-page"]);
    expect(await codes('page P { route: "/p"  body: Text { P() } }')).toEqual([
      "loom.link-position",
    ]);
  });
  it("leaves a component of the same name alone", async () => {
    expect(
      await codes(
        'component Desk() = Text { "c" }  page Desk { route: "/b"  body: Anchor { "x", to: "/b" } }',
      ),
    ).toEqual([]);
  });
});

describe("typed page links — lowering", () => {
  it("lowers to the route string with each placeholder filled by its argument", async () => {
    const model = await parseValid(
      sys(`${DETAIL} ${AREA}
        page Board(id: Thing id) { route: "/board/:id"  body: Stack {
          Anchor { "a", to: Detail(id) }, Button { "b", to: Admin.Users() }
        } }`),
    );
    const ir = toLoomModel(model);
    const board = ir.systems[0]!.uis[0]!.pages.find((p) => p.name === "Board")!;
    const targets: ExprIR[] = [];
    walkExprDeep(board.body!, (e) => {
      if (e.kind === "call" && (e.name === "Anchor" || e.name === "Button")) {
        const i = e.argNames?.indexOf("to") ?? -1;
        if (i >= 0) targets.push(e.args[i]!);
      }
    });
    expect(targets).toHaveLength(2);
    const [detail, users] = targets;
    expect(users).toMatchObject({ kind: "literal", lit: "string", value: "/admin/users" });
    expect(detail).toMatchObject({
      kind: "binary",
      op: "+",
      left: { kind: "literal", value: "/things/" },
      right: { kind: "convert", target: "string", value: { kind: "ref", name: "id" } },
    });
  });
});

describe("typed page links — a page named like a primitive or a component", () => {
  const PAGES = `component Panel() { body: Text { "c" } }
    page Button { route: "/button"  body: Text { "b" } }
    page Panel { route: "/panel"  body: Text { "p" } }`;

  it("is the page where a link target is written, and the primitive elsewhere", async () => {
    const model = await parseValid(
      sys(`${PAGES}
        page Board { route: "/board"
          action go() { navigate(Button()) }
          body: Stack { Anchor { "a", to: Panel() }, Button { "b", onClick: go }, Panel() } }`),
    );
    const board = toLoomModel(model).systems[0]!.uis[0]!.pages.find((p) => p.name === "Board")!;
    expect(board.actions[0]!.body[0]).toMatchObject({
      name: "navigate",
      args: [{ kind: "literal", value: "/button" }],
    });
    const calls: string[] = [];
    const targets: ExprIR[] = [];
    walkExprDeep(board.body!, (e) => {
      if (e.kind !== "call") return;
      calls.push(e.name);
      const i = e.argNames?.indexOf("to") ?? -1;
      if (i >= 0) targets.push(e.args[i]!);
    });
    expect(calls).toEqual(expect.arrayContaining(["Button", "Panel"]));
    expect(targets).toMatchObject([{ kind: "literal", value: "/panel" }]);
  });

  it("is refused where no page has the name", async () => {
    for (const link of [
      'action go() { navigate(Card()) } body: Text { "x" }',
      'body: Anchor { "x", to: Card() }',
    ]) {
      const model = sys(`page P { route: "/p"  ${link} }`);
      const { diagnostics } = await parseString(model, { validate: true });
      expect(lspCodes(diagnostics).filter((c) => /link|element/.test(c))).toEqual([
        "loom.link-unknown-page",
      ]);
    }
  });
});
