// `loom.unknown-name` — a bare identifier (`NameRef` head) in an executable
// domain expression that resolves to nothing in scope is an error.
//
// Finding 1 of https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/full-code-review-2026-07.md: `NameRef` is not a
// cross-reference, so an unresolvable head types as `T.unknown` and every
// downstream gate suppresses on it (assuming an upstream reporter that never
// existed).  `checkUnknownMemberAccess` closes the hole for member suffixes
// (`order.totl`); this closes it for the *head* (`total := amout`, previously
// zero diagnostics → emitted `this._total = amout;`).
//
// The check is conservative: it fires only inside the executable domain
// zones (operation / create / destroy / function / derived / invariant /
// property / workflow bodies) and only for a name that is declared / bound
// *nowhere* — so params, lets, this-props, enum values, `currentUser`, loop
// vars, and constructor names never trip it.

import { describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";
import { parseString } from "../../_helpers/index.js";

const wrap = (members: string) => `system S { subdomain M { context C has handlers {
  ${members}
}}}`;

const errs = async (members: string): Promise<string[]> =>
  (await parseString(wrap(members), { validate: true })).errors;

const unknownName = (e: string[]) => e.filter((s) => /Unknown name/.test(s));

describe("loom.unknown-name — unresolved bare identifier", () => {
  // --- negative: a typo'd head is flagged in every expression position ---
  it("flags an unknown head of a member-call statement, not as an internal error", async () => {
    const e = await errs(`aggregate Order { total: int
      operation a() { nope.foo() }
      operation b() { Nope.foo() } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(2);
    expect(e.join("\n")).not.toMatch(/ill-formed/);
  });

  it("flags a call of an undeclared function in a handler and a domain service", async () => {
    const calls = async (call: string) =>
      unknownName(
        await errs(`payload V { a: int }
        domainService DS { operation o(n: int): int { return ${call} } }
        query Q { n: int }
        queryHandler Q(q: Q): int { return ${call} }
        query R { n: int }
        queryHandler R(q: R): V { return V { a: ${call} } }
        command H { n: int }
        commandHandler H(cmd: H): int { return ${call} }`),
      );
    expect(await calls("zork(1)")).toHaveLength(4);
    expect(await calls("(1)")).toEqual([]);
  });

  it("accepts a domain-service head and a param head in a member-call statement", async () => {
    const e = await errs(`aggregate Order { total: int
      operation a(o: Order) { o.b() }
      operation b() { total := 1 } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(0);
  });

  it("flags a typo'd head on the RHS of `:=`", async () => {
    const e = await errs(`aggregate Order { total: int
      operation reprice(amount: int) { total := amout } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(1);
    expect(e.join("\n")).toMatch(/Unknown name 'amout' — did you mean 'amount'\?/);
  });

  it("flags a typo'd head in a `let` initializer", async () => {
    const e = await errs(`aggregate Order { total: int
      operation reprice(amount: int) { let x = amout + 1 } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(1);
    expect(e.join("\n")).toMatch(/Unknown name 'amout'/);
  });

  it("flags a typo'd head in an emit argument (exactly once, no double report)", async () => {
    const e = await errs(`aggregate Order { total: int }
      event Repriced { amount: int }
      aggregate A { total: int
        operation reprice(amount: int) { emit Repriced { amount: amout } } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(1);
    // A2.2: `checkEmit` now suppresses on `unknown`, so there is no second
    // "Field 'amount' expects 'int' but got 'unknown'" error.
    expect(
      e.filter((s) => /expects 'int' but got/.test(s)),
      e.join("\n"),
    ).toHaveLength(0);
  });

  it("flags a typo'd head in a `requires` / invariant predicate", async () => {
    const e = await errs(`aggregate Order { total: int
      invariant totl > 0 }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(1);
    expect(e.join("\n")).toMatch(/Unknown name 'totl' — did you mean 'total'\?/);
  });

  it("flags a typo'd head in a `requires` statement", async () => {
    const e = await errs(`aggregate Order { total: int
      operation f(limit: int) { requires limt > 0 } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(1);
    expect(e.join("\n")).toMatch(/Unknown name 'limt'/);
  });

  it("flags a typo'd head inside a lambda body", async () => {
    const e = await errs(`aggregate Order { total: int
      lines: Line id[]
      operation f() requires lines.all(l => amout > 0) { } }
      aggregate Line { qty: int }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(1);
    expect(e.join("\n")).toMatch(/Unknown name 'amout'/);
  });

  it("flags a typo'd head inside a workflow body", async () => {
    const e = await errs(`aggregate Order { total: int }
      event Paid { amount: int }
      workflow W { seen: int
        create(paid: Paid) by paid.amount { seen := amout } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(1);
    expect(e.join("\n")).toMatch(/Unknown name 'amout' — did you mean 'amount'\?/);
  });

  // --- positive: legitimate names must NOT be flagged ---

  it("accepts a parameter, a let-binding, and a this-property", async () => {
    const e = await errs(`aggregate Order { total: int
      operation reprice(amount: int) {
        let bump = amount + 1
        total := total + bump
      } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(0);
  });

  it("accepts an enum value referenced bare", async () => {
    const e = await errs(`enum Status { Draft, Active }
      aggregate Order { status: Status
        operation activate() { status := Active } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(0);
  });

  it("accepts the magic `currentUser`", async () => {
    const e = await errs(`user { id: string, role: string }
      aggregate Order { owner: string
        operation claim() { owner := currentUser.id } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(0);
  });

  it("accepts a `for` loop variable and an `if let` binding", async () => {
    const e = await errs(`aggregate Order { total: int }
      event Tick { at: datetime }
      workflow W { sum: int
        create(t: Tick) by t.at {
          for o in Order.all() { sum := sum + o.total }
        } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(0);
  });

  it("accepts a value-object constructor (builder) call and a derived reference", async () => {
    const e = await errs(`valueObject Cost { amount: int, currency: string }
      aggregate Order { price: Cost
        derived doubled: int = price.amount
        operation reprice(a: int) { price := Cost { amount: a, currency: "USD" } } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(0);
  });

  it("accepts a repository / factory head and a helper-function call", async () => {
    const e = await errs(`aggregate Order { total: int
      function half(): int { total / 2 }
      operation f() { let h = half() total := h } }
     `);
    expect(unknownName(e), e.join("\n")).toHaveLength(0);
  });

  it("accepts `cause`, the principal of a `with` block, and no other use of the name", async () => {
    const listener = (body: string) => `
      event Filed { order: Order id }
      aggregate Order { note: string }
      command Close { order: Order id }
      commandHandler CloseIt(cmd: Close): int { return 1 }
      workflow W { order: Order id  create(e: Filed) by e.order { ${body} } }`;
    const send = "send Close { order: e.order }";
    expect(await errs(listener(`with currentUser = cause { ${send} }`))).not.toContainEqual(
      expect.stringContaining("Unknown name"),
    );
    expect(await errs(listener(`let who = cause  ${send}`))).toContainEqual(
      expect.stringContaining("Unknown name 'cause'"),
    );
  });

  it("does not fire in a `ui` page body (allowlisted zone)", async () => {
    const e = await errs(`aggregate Order { total: int }
      api SalesApi has routes(of: M)
      ui Web { serves: SalesApi
        page Home { route: "/" body: Stack { Heading { "Hi" } } } }`);
    expect(unknownName(e), e.join("\n")).toHaveLength(0);
  });
});

// The name of a call is looked up as a name and as something to call: a name
// declared elsewhere in the model is no answer to the second question.
describe("loom.unknown-name — a call that nothing answers", () => {
  const desk = (members: string, more = "") => `
    context C {
      ${more}
      aggregate Other has crud { nosuch: string  function twice(x: int): int = x * 2 }
      aggregate Desk has crud { born: date  n: int  code: string
        ${members} } }`;
  const unknown = async (src: string) => {
    const { diagnostics } = await validate(src);
    return diagnostics.filter((d) => d.severity === "error" && d.code === "loom.unknown-name");
  };

  it.each([
    ["a derived", 'derived old: bool = born < date("2030-01-01")'],
    ["an invariant", 'invariant born < date("2030-01-01")'],
    ["a gate", 'operation go() requires born < date("2030-01-01") { n := 1 }'],
    ["an assignment", 'operation go() { born := date("2030-01-01") }'],
  ])("refuses `date(…)` in %s and says how to get a date", async (_place, member) => {
    const found = await unknown(desk(member));
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("today().addDays(30)");
  });

  it.each([
    ["another aggregate's field", 'derived x: bool = nosuch("a")', "'nosuch'"],
    ["another aggregate's function", "derived x: int = twice(n)", "'twice'"],
    ["a parameter", 'operation go(p: string) { let q = p("a")  code := q }', "'p'"],
  ])("refuses a call of %s", async (_what, member, name) => {
    const found = await unknown(desk(member));
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain(name);
  });

  it.each([
    ["its own function", "function half(x: int): int = x\n derived x: int = half(n)", ""],
    ["a built-in", "derived x: bool = born < today()", ""],
    [
      "a retrieval in a query",
      "",
      `criterion ByCode(c: string) of Desk = code == c
       retrieval Coded(c: string) of Desk { where ByCode(c) }
       command Go { c: string }
       commandHandler Go(cmd: Go) {
         let hits = Desk.all(Coded(cmd.c), page: { offset: 0, limit: 10 })
         for h in hits { h.touch() }
       }`,
    ],
  ])("accepts %s", async (_what, member, more) => {
    expect(await unknown(desk(`${member}  operation touch() { n := 1 }`, more))).toEqual([]);
  });
});
