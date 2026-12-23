// `loom.page-unlinked`: a routed page that no menu entry or link points to
// builds, and a warning names it (ruling 549: warning only, no mark).

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const ui = (members: string) => `
system S {
  subdomain Sub { context C has handlers { aggregate Thing has crud { name: string } } }
  api SubApi has routes(of: Sub)
  ui Web {
    framework: react
    page Home { route: "/"  title: "Home"  body: Text { "h" } }
    ${members}
  }
}
language Domain { term Thing { plural: Things } }
`;

async function unlinked(members: string): Promise<string[]> {
  const { model, errors } = await parseString(ui(members));
  if (errors.length) throw new Error(errors.join("\\n"));
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.page-unlinked")
    .map((d) => `${d.severity} ${d.source}`);
}

const DETAIL = 'page ThingView { route: "/things/:id"  body: Text { "t" } }';

describe("loom.page-unlinked", () => {
  it("warns on a page with parameters nothing links to", async () => {
    expect(await unlinked(DETAIL)).toEqual(["warning Web/page ThingView"]);
  });

  it("counts a link that starts the route, an IdLink, and a typed page link", async () => {
    const list = (link: string) =>
      `page Things { route: "/things"  body: QueryView { of: Thing.all, data: rows => For { each: rows, r => ${link} } } }`;
    expect(
      await unlinked(`${DETAIL}  ${list('Anchor { r.name, to: "/things/" + r.id }')}`),
    ).toEqual([]);
    expect(await unlinked(`${DETAIL}  ${list("IdLink { r.id, of: Thing }")}`)).toEqual([]);
    expect(
      await unlinked(
        'page About { route: "/about"  title: "About"  body: Text { "a" } }  frame: Frame { nav: Nav { NavLink { About() } } }',
      ),
    ).toEqual([]);
  });

  it("lists a parameterless page in the default sidebar, but not under a frame of the ui's own", async () => {
    const about = 'page About { route: "/about"  title: "About"  body: Text { "a" } }';
    expect(await unlinked(about)).toEqual([]);
    expect(await unlinked(`${about}  frame: Frame { nav: Nav { NavLink { Home() } } }`)).toEqual([
      "warning Web/page About",
    ]);
  });
});
