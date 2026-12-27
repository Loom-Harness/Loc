// An `action(T)` parameter of a component is fired with one `T`, a bare
// `action` with nothing, and a named action passed for it accepts a `T`.  The
// same argument check covers a page's own action called as a statement.  A
// mismatch would fail only the generated frontend's `tsc`.

import { describe, expect, it } from "vitest";
import { lspCodes } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

const COUNT = "loom.call-arg-count";
const TYPE = "loom.call-arg-type";
const PROP = "loom.component-prop-type";

async function codes(o: { component?: string; body?: string }): Promise<string[]> {
  const { diagnostics } = await parseString(
    `system S {
  subdomain M { context C { } }
  ui Web {
    ${o.component ?? ""}
    component Pick(cb: action(int)) { body: Button { "go", onClick: cb(1) } }
    component Fire(cb: action) { body: Button { "go", onClick: cb() } }
    page Home {
      route: "/"
      state { n: int = 0  t: string = "" }
      action takesInt(v: int) { n := v }
      action takesDecimal(v: decimal) { n := 1 }
      action takesText(v: string) { t := v }
      action takesNone() { n := 0 }
      body: ${o.body ?? 'Text { "x" }'}
    }
  }
  deployable api { platform: node, contexts: [C], port: 3000, serves: none }
  deployable web { platform: web design: shadcn targets: api ui: Web port: 3001 }
}`,
    { validate: true },
  );
  return lspCodes(diagnostics).filter((c) => c === COUNT || c === TYPE || c === PROP);
}

const component = (params: string, rest: string) => ({
  component: `component X(${params}) { ${rest} }`,
});

describe("firing a component's action parameter", () => {
  it.each([
    ["the wrong type", "cb: action(int), s: string", 'body: Button { "go", onClick: cb(s) }', TYPE],
    ["no value", "cb: action(int)", 'body: Button { "go", onClick: cb() }', COUNT],
    ["a value for a bare action", "cb: action", 'body: Button { "go", onClick: cb(1) }', COUNT],
    [
      "the wrong type in a lambda",
      "cb: action(int), s: string",
      'body: Button { "go", onClick: _ => { cb(s) } }',
      TYPE,
    ],
    [
      "the wrong type in an action body",
      "cb: action(int), s: string",
      'action go() { cb(s) }  body: Button { "go", onClick: go }',
      TYPE,
    ],
  ])("refuses %s", async (_name, params, rest, code) => {
    expect(await codes(component(params, rest))).toEqual([code]);
  });

  it("accepts a value that fits", async () => {
    expect(
      await codes(component("cb: action(decimal)", 'body: Button { "go", onClick: cb(1) }')),
    ).toEqual([]);
    expect(
      await codes(
        component(
          "cb: action(string), s: string",
          'body: Button { "go", onClick: _ => { cb(s) } }',
        ),
      ),
    ).toEqual([]);
  });
});

describe("passing an action to a component", () => {
  it.each([
    "Pick { cb: takesText }",
    "Pick(cb: takesText)",
    "Fire { cb: takesInt }",
  ])("refuses one that does not accept the value: %s", async (body) => {
    expect(await codes({ body })).toEqual([PROP]);
  });

  it.each([
    "Pick { cb: takesInt }",
    "Pick { cb: takesDecimal }",
    "Pick { cb: takesNone }",
    "Pick { cb: v => { n := v } }",
    "Fire { cb: takesNone }",
  ])("accepts %s", async (body) => {
    expect(await codes({ body })).toEqual([]);
  });
});

describe("a page's own action", () => {
  it("has its arguments checked in a statement call too", async () => {
    expect(await codes({ body: 'Button { "k", onClick: _ => { takesInt("no") } }' })).toEqual([
      TYPE,
    ]);
    expect(await codes({ body: 'Button { "k", onClick: _ => { takesInt(3) } }' })).toEqual([]);
  });
});
