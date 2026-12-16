// Which frame and which sub-frames wrap a page (`src/ir/plan/page-frame.ts`):
// sub-frames stack down the area chain, outermost first, and a `frame:` below an
// ancestor's `subframe:` replaces everything inherited from above it.

import { describe, expect, it } from "vitest";
import { frameOfPage, subframesOfPage } from "../../../src/ir/plan/page-frame.js";
import { toLoomModel } from "../../_helpers/ir.js";
import { parseValid } from "../../_helpers/parse.js";

const sys = (members: string) => `
system S {
  subdomain Sub { context C with scaffoldHandlers {
    aggregate Thing with crudish { name: string }
    repository Things for Thing
  } }
  api SubApi with scaffoldApi(of: Sub)
  ui WebApp {
    framework: react
    ${members}
  }
}`;

const page = (name: string, route: string) =>
  `page ${name} { route: "${route}"  title: "${name}"  body: Text { "${name}" } }`;

async function ui(members: string) {
  return toLoomModel(await parseValid(sys(members))).systems[0]!.uis[0]!;
}

/** The area paths of the sub-frames around page `name`, outermost first. */
function chainOf(u: Awaited<ReturnType<typeof ui>>, name: string): string[] {
  const p = u.pages.find((x) => x.name === name)!;
  return subframesOfPage(u, p).map((s) => s.area.join("."));
}

describe("subframesOfPage", () => {
  it("stacks the sub-frames of the area chain, outermost first", async () => {
    const u = await ui(`
      area A {
        subframe: Subframe { top: Text { "a" } }
        ${page("PA", "/a")}
        area B { subframe: Subframe { top: Text { "b" } }  ${page("PB", "/a/b")} }
        area C { ${page("PC", "/a/c")} }
      }
      ${page("Top", "/top")}`);
    expect(chainOf(u, "PA")).toEqual(["a"]);
    expect(chainOf(u, "PB")).toEqual(["a", "a.b"]);
    expect(chainOf(u, "PC")).toEqual(["a"]);
    expect(chainOf(u, "Top")).toEqual([]);
  });

  it("sits inside whichever frame frameOfPage chose, and applies without any frame", async () => {
    const u = await ui(`
      frame: Frame { nav: Nav { NavLink { Top() } } }
      area A { subframe: Subframe { top: Text { "a" } }  ${page("PA", "/a")} }
      ${page("Top", "/top")}`);
    const pa = u.pages.find((x) => x.name === "PA")!;
    expect(frameOfPage(u, pa)?.area).toEqual([]);
    expect(subframesOfPage(u, pa)).toHaveLength(1);
    const bare = await ui(`area A { subframe: Subframe { } ${page("PA", "/a")} }`);
    expect(chainOf(bare, "PA")).toEqual(["a"]);
  });

  it("drops the sub-frames above an area's `frame:` or `frame: none`, keeps those below", async () => {
    const u = await ui(`
      area A {
        subframe: Subframe { top: Text { "a" } }
        ${page("PA", "/a")}
        area Replaced {
          frame: Frame { banner: { start: Text { "r" } } }
          ${page("PR", "/a/r")}
          area Inner { subframe: Subframe { top: Text { "i" } }  ${page("PI", "/a/r/i")} }
        }
        area Bare { frame: none  ${page("PN", "/a/n")} }
      }`);
    expect(chainOf(u, "PA")).toEqual(["a"]);
    expect(chainOf(u, "PR")).toEqual([]);
    expect(chainOf(u, "PI")).toEqual(["a.replaced.inner"]);
    expect(chainOf(u, "PN")).toEqual([]);
  });
});
