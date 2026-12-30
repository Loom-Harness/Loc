// `loom.assign-to-immutable`: an `immutable` field is given once, when its aggregate
// or part is made.  Which bodies are refused, and which run at creation and may write one.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const CODE = "loom.assign-to-immutable";

const model = (members: string, header = "", more = "") => `
system S { ${more} subdomain D { context C {
  event Opened { order: Order id, code: string }
  event Recoded { order: Order id, code: string }
  aggregate Order ${header} {
    immutable code: string
    immutable tags: string[]
    immutable count: int = 0
    name: string
    contains lines: Line[]
    contains bill: Bill?
    entity Line { immutable sku: string  qty: int }
    entity Bill { immutable city: string  zip: string }
    ${members}
  }
} } }
language Domain { term Order { plural: Orders } }`;

const found = async (source: string) =>
  (await parseString(source, { validate: true })).diagnostics.filter((d) => d.code === CODE);
const count = async (members: string, header?: string, more?: string) =>
  (await found(model(members, header, more))).length;

describe("an `immutable` field is given once", () => {
  it.each([
    ["an operation", "operation go(c: string) { code := c }"],
    ["through `this`", "operation go(c: string) { this.code := c }"],
    ["a private operation", "private operation go(c: string) { code := c }"],
    ["a list, by `+=`", "operation go(t: string) { tags += t }"],
    ["a list, by `-=`", "operation go(t: string) { tags -= t }"],
    ["a number, by `+=`", "operation go() { count += 1 }"],
    ["inside an `if`", 'operation go(c: string) { if name == "x" { code := c } }'],
    ["a `destroy`", 'destroy { code := "gone" }'],
    ["a list's part", "operation go(l: Line id, s: string) { let x = lines.get(l)  x.sku := s }"],
    ["each part of a list", "operation go(s: string) { for l in lines { l.sku := s } }"],
    ["a single part", "operation go(s: string) { if bill != null { bill.city := s } }"],
  ])("refuses %s", async (_, members) => {
    expect(await count(members)).toBe(1);
  });

  it("refuses an operation of the part itself", async () => {
    const src = model("").replace(
      "qty: int }",
      "qty: int  operation relabel(s: string) { sku := s } }",
    );
    expect(await found(src)).toHaveLength(1);
  });

  it("refuses a field a base aggregate declares", async () => {
    const src = model("").replace(
      "aggregate Order  {",
      `abstract aggregate Base { immutable origin: string }
       aggregate Child extends Base { operation move(o: string) { origin := o } }
       aggregate Order {`,
    );
    expect(await found(src)).toHaveLength(1);
  });

  it("names the field, and the way out", async () => {
    const [d] = await found(model("operation go(c: string) { code := c }"));
    expect(d!.message).toContain("'code' is 'immutable'");
    expect(d!.message).toContain("Declare it 'protected'");
  });

  it("lets the `create` set it, and an ordinary field change", async () => {
    expect(
      await count(`create(code: string, name: string) {
        code := code
        if name == "x" { count := 1 }
        lines += Line { sku: "a", qty: 1 }
      }
      operation go(l: Line id, n: int) { name := "y"  let x = lines.get(l)  x.qty := n }`),
    ).toBe(0);
  });

  it("lets a part be added and taken out whole", async () => {
    expect(await count('operation go() { lines += Line { sku: "a", qty: 1 }  bill := null }')).toBe(
      0,
    );
  });
});

describe("the fold of an event-sourced aggregate", () => {
  const FOLD = `create open(c: string) { emit Opened { order: id, code: c } }
    apply(e: Opened) { code := e.code }`;

  it("sets it from the creation event", async () => {
    expect(await count(FOLD, "persistedAs: eventLog")).toBe(0);
  });

  it("is refused for an event an operation raises", async () => {
    const recode = `${FOLD}
      operation recode(c: string) { emit Recoded { order: id, code: c } }
      apply(e: Recoded) { code := e.code }`;
    expect(await count(recode, "persistedAs: eventLog")).toBe(1);
    const again = `${FOLD}
      operation reopen(c: string) { emit Opened { order: id, code: c } }`;
    expect(await count(again, "persistedAs: eventLog")).toBe(1);
  });
});

describe("a workflow's state", () => {
  const flow = (members: string, header = "") =>
    model("").replace(
      "\n} } }",
      `
  workflow Shipping ${header} {
    order: Order id
    immutable code: string
    seen: int
    ${members}
  }
} } }`,
    );
  const CREATE = "create(e: Opened) by e.order { order := e.order  code := e.code }";
  const flowCount = async (members: string, header?: string) =>
    (await found(flow(members, header))).length;

  it("is set by `create`", async () => {
    expect(await flowCount(`${CREATE} on(e: Recoded) by e.order { seen += 1 }`)).toBe(0);
  });

  it.each([
    ["plainly", "code := e.code"],
    ["through `this`", "this.code := e.code"],
    ["inside an `if`", "if seen > 1 { code := e.code }"],
  ])("is refused in an `on`, %s", async (_, body) => {
    const [d, ...rest] = await found(flow(`${CREATE} on(e: Recoded) by e.order { ${body} }`));
    expect(rest).toEqual([]);
    expect(d!.message).toContain("the workflow's 'create' sets it");
  });

  it("is refused in the fold of an event an `on` raises", async () => {
    const start = "create(e: Opened) by e.order { emit Started { order: e.order, code: e.code } }";
    const fold = "apply(s: Started) { order := s.order  code := s.code }";
    const events = (src: string) =>
      src.replace(
        "event Opened",
        "event Started { order: Order id, code: string }\n  event Opened",
      );
    const log = "persistedAs: eventLog";
    expect(await found(events(flow(`${start} ${fold}`, log)))).toEqual([]);
    const again = "on(e: Recoded) by e.order { emit Started { order: e.order, code: e.code } }";
    expect(await found(events(flow(`${start} ${fold} ${again}`, log)))).toHaveLength(1);
  });
});

it("a projection's field takes no `immutable`", async () => {
  const src = model("").replace(
    "\n} } }",
    `
  projection Codes key: order {
    order: Order id
    immutable code: string
    on(e: Opened) { code := e.code }
  }
} } }`,
  );
  const { diagnostics } = await parseString(src, { validate: true });
  expect(diagnostics.filter((d) => d.code?.toString().includes("immutable"))).toMatchObject([
    { code: "loom.projection-immutable-field" },
  ]);
});
