import { describe, expect, it } from "vitest";
import { validate } from "../../_helpers/versioned.js";

const model = (at: {
  sys?: string;
  ctx?: string;
  ui?: string;
  root?: string;
}): string => `system S {
  subdomain D {
    context C {
      event Placed { code: string }
      aggregate Order { code: string  create place(code: string) { code := code } }
      ${at.ctx ?? ""}
    }
  }
  api A { }
  ${at.sys ?? ""}
  ui Web { page Home { route: "/" body: Text { "a" } } ${at.ui ?? ""} }
}
${at.root ?? ""}`;

async function duplicates(at: Parameters<typeof model>[0]): Promise<string[]> {
  const { diagnostics } = await validate(model(at));
  return diagnostics
    .filter((d) => /^loom\.(duplicate-|rule-name-duplicate)/.test(d.code ?? ""))
    .map((d) => `${d.code}: ${d.message}`);
}

const declared = (what: string): string[] => [
  `loom.duplicate-declaration: ${what} twice, and only one takes effect. Rename or remove one.`,
];
const given = (record: string, name: string): string[] => [
  `loom.duplicate-argument: ${record} gives '${name}' twice, and only one value takes effect. Remove one.`,
];

describe("a second declaration of one kind and name in one scope is refused", () => {
  it.each([
    [
      "component",
      { ui: 'component K() { body: Text { "a" } } component K() { body: Text { "b" } }' },
      "ui 'Web' declares component 'K'",
    ],
    [
      "state fields of two blocks",
      { ui: 'page P { route: "/p" state { n: int = 0 } state { n: int = 1 } body: Text { "a" } }' },
      "page 'P' declares state field 'n'",
    ],
    [
      "store actions",
      { ui: "store T { state { n: int = 0 } action a() { n := 1 } action a() { n := 2 } }" },
      "store 'T' declares action 'a'",
    ],
    [
      "capability",
      { sys: "capability Stamped { by: string } capability Stamped { at: datetime }" },
      "system 'S' declares capability 'Stamped'",
    ],
    [
      "a dictionary entry",
      { root: "language Domain { term Order { plural: Orders plural: Order2 } }" },
      "term 'Order' declares entry 'plural'",
    ],
  ])("%s", async (_what, at, text) => {
    expect(await duplicates(at)).toEqual(declared(text));
  });

  it("one key declared by two `unique` lines, in either column order", async () => {
    expect(
      await duplicates({ ctx: "aggregate B { a: string b: string unique (a, b) unique (b, a) }" }),
    ).toEqual(["loom.duplicate-declaration: 'unique (a, b)' is declared twice. Remove one."]);
  });

  it("two preconditions of a workflow", async () => {
    const found = await duplicates({
      ctx: "workflow W { create(n: int) { precondition ok: n > 0 precondition ok: n > 1 } }",
    });
    expect(found.map((d) => d.split(":")[0])).toEqual(["loom.rule-name-duplicate"]);
  });

  it("a name used once per scope, or for two kinds, is free", async () => {
    expect(
      await duplicates({
        ui: `component K(n: int) { body: Text { "a" } }
          page P { route: "/p" state { n: int = 0 } body: Text { "a" } }
          page Q { route: "/q" state { n: int = 0 } body: Text { "a" } }
          store K { state { n: int = 0 } }`,
      }),
    ).toEqual([]);
  });
});

describe("one name given two values is refused", () => {
  it.each([
    [
      "a page element",
      { ui: 'page P { route: "/p" body: Heading { "x", level: 1, level: 2 } }' },
      given("'Heading'", "level"),
    ],
    [
      "a component call",
      {
        ui: 'component K(n: int) { body: Text { "a" } } page P { route: "/p" body: K(n: 1, n: 2) }',
      },
      given("the call", "n"),
    ],
    [
      "an event",
      { ctx: 'workflow W { create(n: int) { emit Placed { code: "a", code: "b" } } }' },
      given("emit Placed", "code"),
    ],
  ])("%s", async (_what, at, messages) => {
    expect(await duplicates(at)).toEqual(messages);
  });
});
