// A named argument reaches the parameter it names, in every kind of call and every kind of
// body: `e.two(b: 1, a: x)` lowers to the call `e.two(x, 1)` lowers to.  A name that is no
// parameter, and a parameter given twice, are refused in the same places.
//
// Each case is one call form, written with `#` where its two `int` arguments `a` and `b`
// stand.  The check compares the lowered model of the named spelling with that of the
// positional one, so it holds whatever node the call lowers to.

import { describe, expect, it } from "vitest";
import { lspCodes } from "../_helpers/diagnostics.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

type Slot = "handler" | "op" | "member" | "service" | "test" | "context" | "ui";

const source = (slot: Slot, text: string): string => {
  const at = (s: Slot): string => (s === slot ? text : "");
  return `
function top(a: int, b: int): int = a * 10 + b
system Demo {
  subdomain S {
    context C has handlers {
      valueObject Coin { amount: int  function worth(a: int, b: int): int = a * 10 + b }
      event Ev { n: int }
      port Bank { read quote(a: int, b: int): int  effect ping(a: int, b: int) }
      criterion Between(a: int, b: int) of Order = n > a and n < b
      criterion Big() of Order = n > 0
      retrieval Range(a: int, b: int) of Order { where n > a and n < b }
      policy CanDo(a: int, b: int): bool = a > b
      projection Slice(a: int, b: int) { t: int  from Order as o  where o.n > a and o.n < b  select t = o.n }
      domainService Svc {
        operation s(a: int, b: int): int { return a * 10 + b }
        ${slot === "service" ? `operation z(o: Order): int { ${text}  return 1 }` : ""}
      }
      aggregate Order has crud {
        n: int
        coin: Coin
        contains lines: Line[]
        entity Line { q: int  function worth(a: int, b: int): int = a * 10 + b }
        function g(a: int, b: int): int = a * 10 + b
        operation two(a: int, b: int) { n := a * 10 + b }
        operation ret(a: int, b: int): int { n := a * 10 + b  return n }
        operation ext(a: int, b: int) extern { precondition a > 0 }
        ${slot === "op" ? `operation go() { ${text} }` : ""}
        ${at("member")}
        ${slot === "test" ? `test "t" { let o = Order.create(n: 1, coin: Coin { amount: 1 })  ${text} }` : ""}
      }
      command Bump { order: Order id  x: int }
      commandHandler Bumping(c: Bump): int { let e = Order.get(c.order)  ${at("handler")}  return 1 }
      ${at("context")}
    }
  }
  adapter Ad for C.Bank { }
  storage primary { type: postgres }
  storage disk { type: localDisk }
  resource st { for: C, kind: state, use: primary }
  resource files { for: C, kind: objectStore, use: disk }
  api A has routes(of: S)
  ui W { ${at("ui")} }
  deployable api { platform: node contexts: [C] dataSources: [st, files] port: 3000  serves: A  adapters: [Ad] }
}
language Domain { term Order { plural: Orders } term Line { plural: Lines } }`;
};

const PAGE = `state { t: int = 0 }  action act(a: int, b: int) { t := a - b }`;

const CASES: readonly (readonly [Slot, string])[] = [
  // A row a handler loaded: its operations, functions and value objects.
  ["handler", "e.two(#)"],
  ["handler", "e.ext(#)"],
  ["handler", "let r = e.ret(#)"],
  ["handler", "let r = e.g(#)"],
  ["handler", "let r = e.coin.worth(#)"],
  ["handler", "if let q = Order.find(Big()) { q.two(#) }"],
  ["handler", "for q in Order.all(Big()) { q.two(#) }"],
  ["handler", "if e.g(#) > 1 { e.two(1, 2) }"],
  ["handler", "precondition e.g(#) > 1"],
  ["handler", "let r = match { e.n > 1 => e.g(#)  else => 0 }"],
  // Declarations: services, ports, functions, policies, queries.
  ["handler", "Svc.s(#)"],
  ["handler", "let r = Svc.s(#)"],
  ["handler", "Bank.ping(#)"],
  ["handler", "let r = Bank.quote(#)"],
  ["handler", "let r = top(#)"],
  ["handler", "let r = CanDo(#)"],
  ["handler", "let r = Order.all(Between(#))"],
  ["handler", "let r = Order.find(Between(#))"],
  ["handler", "let r = Order.all(Range(#), page: { limit: 2 })"],
  ["handler", "for q in Order.all(Between(#)) { q.two(1, 2) }"],
  [
    "context",
    "query Ask { x: int }  queryHandler Q(q: Ask): int { let r = Slice(#).all()  return 1 }",
  ],
  // The aggregate's own bodies.
  ["op", "two(#)"],
  ["op", "this.two(#)"],
  ["op", "n := g(#)"],
  ["op", "n := this.g(#)"],
  ["op", "n := coin.worth(#)"],
  ["op", "n := lines.sum(l => l.worth(#))"],
  ["op", "for l in lines { n := l.worth(#) }"],
  ["member", "operation one(line: Line id) { let l = lines.get(line)  n := l.worth(#) }"],
  ["op", "n := top(#)"],
  ["op", "let r = Svc.s(#)"],
  ["op", "Svc.s(#)"],
  ["op", "emit Ev { n: g(#) }"],
  ["member", "derived dd: int = g(#)"],
  ["member", "derived dd: int = coin.worth(#)"],
  ["member", "invariant Between(#)"],
  // A service, a workflow, a query, a test.
  ["service", "let r = s(#)"],
  ["service", "let r = o.g(#)"],
  ["service", "let r = Order.all(Between(#))"],
  ["service", "let r = Order.find(Between(#))"],
  ["service", "let r = Order.all(Range(#))"],
  [
    "context",
    "workflow W1 { function own(a: int, b: int): int = a - b  create(o: Order id) { let r = own(#) } }",
  ],
  ["context", "workflow W1 { on(e: Ev) { Svc.s(#) } }"],
  ["context", "criterion K of Order = n > 1 and Between(#)"],
  ["context", "retrieval K of Order { where Between(#) }"],
  [
    "context",
    "projection P1 { t: int  from Order as o  where Between(#)  select t = o.coin.worth(1, 2) }",
  ],
  [
    "context",
    "projection P1 { t: int  from Order as o  where o.n > 0  select t = o.coin.worth(#) }",
  ],
  ["test", "o.two(#)"],
  ["test", "expect(o.g(#)).toBe(1)"],
  ["test", "expect(Svc.s(#)).toBe(1)"],
  // A page, a component and a store.
  [
    "ui",
    `page P { route: "/p"  ${PAGE}  action oo() { act(#) }  body: Button { "x", onClick: oo } }`,
  ],
  ["ui", `page P { route: "/p"  ${PAGE}  body: Button { "x", onClick: act(#) } }`],
  ["ui", `component K(q: int) { ${PAGE}  body: Button { "x", onClick: act(#) } }`],
  [
    "ui",
    `store Cart { ${PAGE} }  page P { route: "/p"  action oo() { Cart.act(#) }  body: Button { "x", onClick: oo } }`,
  ],
  [
    "ui",
    `store Cart { ${PAGE} }  page P { route: "/p"  body: Button { "x", onClick: Cart.act(#) } }`,
  ],
  ["ui", `page P { route: "/p"  body: Text { string(top(#)) } }`],
  [
    "ui",
    `function fmt(a: int, b: int): string extern from "./x"  page P { route: "/p"  body: Text { fmt(#) } }`,
  ],
];

const NAME_CODES = /^loom\.(call-arg|link-arg)/;

/** The model without what repeats the source text or names the arguments. */
const shape = (model: unknown): string =>
  JSON.stringify(model, (k, v) =>
    ["origin", "source", "argNames", "span"].includes(k) ? undefined : v,
  );

async function read(slot: Slot, text: string, args: string) {
  const parsed = await parseString(source(slot, text.replace("#", args)), { validate: true });
  return {
    errors: parsed.errors,
    codes: lspCodes(parsed.diagnostics).filter((c) => NAME_CODES.test(c)),
    model: parsed.model,
  };
}

describe("a named argument binds to the parameter it names", () => {
  it.each(CASES)("%s: %s", async (slot, text) => {
    // One parse at a time: the next one evicts this one's document.
    const positional = await read(slot, text, "1111, 2222");
    expect(positional.errors, "the positional spelling is a valid model").toEqual([]);
    const wanted = shape(toLoomModel(positional.model));
    expect(wanted, "the call reaches the lowered model").toMatch(/1111.*2222/s);

    const named = await read(slot, text, "b: 2222, a: 1111");
    expect(named.errors).toEqual([]);
    expect(shape(toLoomModel(named.model))).toBe(wanted);

    expect((await read(slot, text, "zz: 2222, a: 1111")).codes).toEqual(["loom.call-arg-unknown"]);
    expect((await read(slot, text, "1111, a: 2222")).codes).toEqual(["loom.call-arg-duplicate"]);
  });

  it("binds a resource verb's arguments by the verb's own parameters", async () => {
    const wanted = shape(toLoomModel((await read("handler", 'files.put("k", e.n)', "")).model));
    const named = await read("handler", 'files.put(body: e.n, key: "k")', "");
    expect(named.errors).toEqual([]);
    expect(shape(toLoomModel(named.model))).toBe(wanted);
    expect((await read("handler", 'files.put(body: e.n, zz: "k")', "")).codes).toEqual([
      "loom.call-arg-unknown",
    ]);
  });
});

describe("a callee that takes its arguments by position refuses a name", () => {
  it.each([
    ["handler", "let r = Order.get(#c.order)"],
    ["handler", "if let r = Order.find(#c.order) { r.two(1, 2) }"],
    ["handler", "Order.remove(#e)"],
    ["handler", "let r = typeName(#e)"],
    ["test", "expect(o.n).toBe(#1)"],
    [
      "ui",
      `page P { route: "/p"  action oo() { navigate(#"/x") }  body: Button { "x", onClick: oo } }`,
    ],
    [
      "ui",
      `page P { route: "/p"  action oo() { toast(#"x") }  body: Button { "x", onClick: oo } }`,
    ],
    [
      "ui",
      `component K(done: action(int)) { action oo() { done(#5) }  body: Button { "x", onClick: oo } }`,
    ],
  ] as const)("%s: %s", async (slot, text) => {
    expect((await read(slot, text, "")).errors).toEqual([]);
    expect((await read(slot, text, "zz: ")).codes).toEqual(["loom.call-arg-unknown"]);
  });

  it("admits `id:` on a read by id, a part's too", async () => {
    expect((await read("handler", "let r = Order.get(id: c.order)", "")).errors).toEqual([]);
    const part = (arg: string) => `operation one(line: Line id) { let l = lines.get(${arg}) }`;
    expect((await read("member", part("id: line"), "")).errors).toEqual([]);
    expect((await read("member", part("zz: line"), "")).codes).toEqual(["loom.call-arg-unknown"]);
  });
});
