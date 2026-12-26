// A built-in page element is written with braces.  `Button("Go")` parses as a
// call, whose arguments the element rules do not see, so it is refused and the
// message shows the braces form.

import { describe, expect, it } from "vitest";
import { diagText } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

const CODE = "loom.page-element-parentheses";

const sys = (members: string, root: string) => `${root}
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api A has routes(of: D)
  ui W { framework: react
    ${members}
  }
}`;

async function messages(members: string, root = ""): Promise<string[]> {
  const { diagnostics } = await parseString(sys(members, root), { validate: true });
  return diagnostics.filter((d) => d.code === CODE).map(diagText);
}

const page = (body: string) => `page Home { route: "/"  body: ${body} }`;

describe("page elements with parentheses", () => {
  it("refuses each one and shows the braces form", async () => {
    expect(await messages(page(`Stack { Heading("Hi", level: 2), Divider() }`))).toEqual([
      'A page element is written with braces: `Heading { "Hi", level: 2 }`.',
      "A page element is written with braces: `Divider {}`.",
    ]);
  });

  it("refuses the outer and the inner element, and shortens a long one", async () => {
    const long = "x".repeat(80);
    expect(await messages(page(`Card(Text("${long}"))`))).toEqual([
      "A page element is written with braces: `Card { … }`.",
      "A page element is written with braces: `Text { … }`.",
    ]);
  });

  it("refuses the parts of a table and of tabs, and an element in a component", async () => {
    expect(
      await messages(
        page(`Tabs { Tab("One", Text { "1" }) }`),
        `component Panel(rows: string[]) { body: Table { rows: rows, Column("Name", r => r) } }`,
      ),
    ).toEqual([
      'A page element is written with braces: `Column { "Name", r => r }`.',
      'A page element is written with braces: `Tab { "One", Text { "1" } }`.',
    ]);
  });

  it("leaves calls of functions, components and pages alone", async () => {
    expect(
      await messages(
        `function shout(s: string): string extern from "./shout"
         component Greeting(who: string) { body: Text { shout(who) } }
         page Chart(id: Thing id) { route: "/chart/:id"  body: Text { "c" } }
         page Empty { route: "/empty"  body: Text { "e" } }
         ${page(`Stack { Greeting("a"), Anchor { "e", to: Empty() } }`)}`,
      ),
    ).toEqual([]);
  });
});
