// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md).
// The gates a `mask unless` field puts on others (`src/ir/enrich/mask-gates.ts`):
// a read it shapes, and an operation that changes it, wherever the read or the
// assignment stands.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { BoundedContextIR } from "../../src/ir/types/loom-ir.js";
import { parseString } from "../_helpers/parse.js";

interface Shape {
  /** Members of `P`. */
  agg?: string;
  /** More of context `C`. */
  ctx?: string;
  /** More contexts beside it. */
  beside?: string;
}

async function contextOf({ agg = "", ctx = "", beside = "" }: Shape): Promise<BoundedContextIR> {
  const { model, errors } = await parseString(`system S {
  roles { hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    context C has handlers {
      aggregate P has crud {
        name: string
        draft: int
        pay: int mask unless currentUser.role == hr
        contains lines: Line[]
        entity Line { label: string  cost: int mask unless currentUser.role == hr }
        ${agg}
      }
      ${ctx}
    }
    ${beside}
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  resources: [st]  port: 8080  auth: required  serves: none }
}
`);
  expect(errors).toEqual([]);
  return enrichLoomModel(lowerModel(model)).systems[0]!.subdomains[0]!.contexts[0]!;
}

/** The masked fields `op` of `P` requires the mask to write. */
async function writeGates(op: string, shape: Shape, aggregate = "P"): Promise<string[]> {
  const agg = (await contextOf(shape)).aggregates.find((a) => a.name === aggregate)!;
  const found = agg.operations.find((o) => o.name === op)!;
  return found.statements.flatMap((s) =>
    s.kind === "requires" && s.maskWriteOf ? [s.maskWriteOf] : [],
  );
}

describe("mask write gate", () => {
  it.each([
    ["its own assignment", "operation set(x: int) { pay := x }"],
    [
      "a called private operation",
      "private operation inner(x: int) { pay := x }  operation set(x: int) { inner(x) }",
    ],
    [
      "a private operation called by another",
      `private operation deep(x: int) { pay := x }  private operation inner(x: int) { deep(x + 1) }
       operation set(x: int) { inner(x) }`,
    ],
    [
      "a function of the value",
      "function twice(x: int): int = x * 2  operation set(x: int) { pay := twice(x) }",
    ],
    ["another field first", "operation set(x: int) { draft := x  pay := draft }"],
    [
      "another field and a private operation given nothing",
      "private operation settle() { pay := draft }  operation set(x: int) { draft := x  settle() }",
    ],
    ["a branch on it", "operation set(x: bool) { if x { pay := 1 } }"],
    ["a local", "operation set(x: int) { let v = x + 1  pay := v }"],
  ])("a value the caller sent, written through %s, is gated", async (_, agg) => {
    expect(await writeGates("set", { agg })).toEqual(["pay"]);
  });

  it.each([
    ["a constant", "operation set() { pay := 0 }"],
    ["a local holding a constant", "operation set(x: int) { let v = 0  pay := v  draft := x }"],
    [
      "a function that ignores what it is given",
      "function zero(x: int): int = 0  operation set(x: int) { pay := zero(x) }",
    ],
    ["the row's own value", "operation set(x: int) { pay := draft }"],
    [
      "the row's own value, read before the caller's is stored",
      "private operation settle() { pay := draft }  operation set(x: int) { settle()  draft := x }",
    ],
    ["a new part", 'operation set(x: int) { lines += Line { label: "a", cost: x } }'],
    [
      "a private operation that writes a constant",
      "private operation inner(x: int) { pay := 0 }  operation set(x: int) { inner(x) }",
    ],
  ])("%s is the author's, not the caller's", async (_, agg) => {
    expect(await writeGates("set", { agg })).toEqual([]);
  });

  // A new row has no stored value the caller may not see, so what they send for
  // a masked field of it changes nothing they may not read.
  it.each([
    ["a parameter", 'create(x: int) { name := "n"  pay := x }'],
    ["a local", 'create(x: int) { name := "n"  let v = x + 1  pay := v }'],
    [
      "a private operation",
      'private operation inner(x: int) { pay := x }  create(x: int) { name := "n"  pay := 0  inner(x) }',
    ],
    ["a part", 'create(x: int) { name := "n"  pay := 0  lines += Line { label: "a", cost: x } }'],
  ])("a create stores what the caller sent through %s without a gate", async (_, create) => {
    const ctx = `aggregate Q {
      name: string
      pay: int mask unless currentUser.role == hr
      contains lines: Line[]
      entity Line { label: string  cost: int mask unless currentUser.role == hr }
      ${create}
    }`;
    const q = (await contextOf({ ctx })).aggregates.find((a) => a.name === "Q")!;
    expect(q.creates.flatMap((c) => c.statements).map((s) => s.kind)).not.toContain("requires");
  });

  it("the caller carries the gate, not the private operation it calls", async () => {
    const agg = "private operation inner(x: int) { pay := x }  operation set(x: int) { inner(x) }";
    expect(await writeGates("inner", { agg })).toEqual([]);
  });

  describe("a replaced part carries its field gates", () => {
    const parts = `contains main: Line?  contains spare: Line?  contains others: Line[]  contains box: Box?  contains twin: Box?  contains boxes: Box[]
      derived other: Line? = spare  derived same: Line? = main  derived cheap: Line[] = others.where(l => l.label != "")
      entity Box { note: string  contains inner: Line?  contains second: Line?
        function got(): Line? = inner  derived seen: Line? = inner }
      function made(x: int): Line = Line { label: name, cost: x }`;
    const line = (cost: string) => `Line { label: t, cost: ${cost} }`;
    it.each([
      ["a part", `main := ${line("x")}`],
      ["a part held by a local", `let l = ${line("x")}  main := l`],
      ["a part a function builds", "main := made(x)"],
      ["one of two parts", `main := name == "" ? ${line("x")} : ${line("0")}`],
      ["a constant the caller chose to write", `if (x > 0) { main := ${line("0")} }`],
      ["which of two parts the caller chose", `main := x > 0 ? ${line("1")} : ${line("0")}`],
      ["a part inside a part", `box := Box { note: t, inner: ${line("x")} }`],
      ["a whole list", `lines := [${line("x")}]`],
      ["a stored part the caller chose", "main := x > 0 ? spare : main"],
      ["the same, by a branch", "if (x > 0) { main := spare }"],
      ["the same, held by a local", "let l = spare  if (x > 0) { main := l }"],
      ["a stored part inside a part", "if (x > 0 and box != null) { main := box.inner }"],
      ["an item of a list the caller picked", "main := lines.where(l => l.label == t).first()"],
      ["another stored list", "lines := x > 0 ? others : lines"],
      ["a stored part a derived answers", "main := x > 0 ? other : main"],
      ["one out of a derived list", "main := cheap.where(l => l.label == t).first()"],
      ["a derived list", "lines := x > 0 ? cheap : lines"],
      ["a part inside a part", 'box := Box { note: "n", inner: x > 0 ? spare : main }'],
      [
        "the same out of another part",
        'box := Box { note: "n", inner: x > 0 and twin != null ? twin.inner : null }',
      ],
      [
        "the same, where a branch chose",
        'if (x > 0 and box != null) { box := Box { note: "n", inner: box.second } }',
      ],
      [
        "a new part inside a part",
        `box := Box { note: "n", inner: x > 0 ? ${line("1")} : ${line("0")} }`,
      ],
      ["a derived, by a branch", "if (x > 0) { main := other }"],
      ["a swap", "let l = main  if (x > 0) { main := spare  spare := l }"],
      ["the item an order picks", "main := others.sortBy(l => l.label == t ? 0 : 1).first()"],
      ["the item a count picks", "main := others.skip(x).first()"],
      ["a part of a list", "lines := others.take(x)"],
      ["a stored part behind `??`", "main := (x > 0 ? spare : null) ?? main"],
      ["a stored part with a part inside", "box := x > 0 ? twin : box"],
      ["the same, picked from a list", "box := boxes.where(b => b.note == t).first()"],
      ["a built part around a stored one", "box := x > 0 ? Box { note: name, inner: spare } : box"],
      [
        "a choice held by a local, inside a part",
        'let i = x > 0 ? spare : main  box := Box { note: "n", inner: i }',
      ],
      ["what a part's function answers", "if (x > 0 and box != null) { main := box.got() }"],
      ["what a part's derived answers", "if (x > 0 and box != null) { main := box.seen }"],
      ["a part written before", "spare := main  if (x > 0) { main := spare }"],
      [
        "a list built from a stored one",
        "lines := others.map(l => Line { label: l.label, cost: x > 0 ? l.cost : 0 })",
      ],
      [
        "a part inside a picked one",
        "let b = boxes.where(b => b.note == t).firstOrNull()  if (b != null) { main := b.inner }",
      ],
      [
        "a part written unless the body stopped",
        "if (x > 0) { return t }  main := spare  return t",
      ],
      ["another list, one item longer", `lines := [${line("0")}] + ${line("x")}`],
    ])("%s", async (_, body) => {
      const agg = `${parts}  operation set(x: int, t: string)${body.includes("return") ? ": string" : ""} { ${body} }`;
      expect(await writeGates("set", { agg })).toEqual(["Line.cost"]);
    });

    it.each([
      ["a constant", `main := ${line("0")}`],
      ["a stored part nobody chose", "main := spare"],
      ["a derived nobody chose", "main := other"],
      ["a derived of the part itself", "main := x > 0 ? same : null"],
      ["a part inside a part nobody chose", 'box := Box { note: "n", inner: spare }'],
      ["a stored part that stays where it is", "main := x > 0 ? main : null"],
      ["a removal", "main := null"],
      ["a removal of its holder", "box := null"],
      ["a removal the caller chose", "if (x > 0) { main := null }"],
      ["an empty list", "lines := []"],
      ["a list without an item", "lines := lines.where(l => l.label != t)"],
      ["a new item", `lines += ${line("x")}`],
      ["a new item, as `list + item`", `lines := lines + ${line("x")}`],
      ["two of them", `lines := lines + ${line("x")} + ${line("x")}`],
      ["a new item the caller chose to add", `if (x > 0) { lines += ${line("0")} }`],
      ["the same, as `list + item`", `if (x > 0) { lines := lines + ${line("0")} }`],
    ])("not for %s, as for a plain field or a new part", async (_, body) => {
      const agg = `${parts}  operation set(x: int, t: string) { ${body} }`;
      expect(await writeGates("set", { agg })).toEqual([]);
    });

    it.each([
      ["the field", `let l = ${line("x")}  pay := l.cost`, ["pay"]],
      [
        "into another part",
        `let l = ${line("x")}  main := Line { label: t, cost: l.cost }`,
        ["Line.cost"],
      ],
      [
        "a part inside it",
        `let b = Box { note: t, inner: ${line("x")} }  main := b.inner`,
        ["Line.cost"],
      ],
      ["its other field", `let l = ${line("x")}  name := l.label`, []],
    ])("what the caller sent, read off a built part: %s", async (_, body, gates) => {
      const agg = `${parts}  operation set(x: int, t: string) { ${body} }`;
      expect(await writeGates("set", { agg })).toEqual(gates);
    });

    it("a stored part picked by a function, a private operation or the fold of an event", async () => {
      const own = `${parts}
        function pick(x: int): Line? = x > 0 ? spare : main
        private operation put(x: int) { if (x > 0) { main := spare } }`;
      const by = (body: string) =>
        writeGates("set", { agg: `${own}  operation set(x: int, t: string) { ${body} }` });
      expect(await by("main := pick(x)")).toEqual(["Line.cost"]);
      expect(await by("put(x)")).toEqual(["Line.cost"]);
      const ctx = `event Moved { who: A id, pay: int }
        event Opened { who: A id }
        aggregate A persistedAs: eventLog {
          contains main: Part?  contains spare: Part?
          entity Part { cost: int mask unless currentUser.role == hr }
          create open() { emit Opened { who: id } }
          operation set(x: int) { emit Moved { who: id, pay: x } }
          apply(e: Opened) { main := null }
          apply(e: Moved) { main := e.pay > 0 ? spare : main }
        }`;
      expect(await writeGates("set", { ctx }, "A")).toEqual(["Part.cost"]);
    });

    it("in the fold of an event", async () => {
      const ctx = `event Moved { who: A id, pay: int }
        aggregate A persistedAs: eventLog {
          contains main: Part?
          entity Part { cost: int mask unless currentUser.role == hr }
          create open() { emit Opened { who: id } }
          operation set(x: int) { emit Moved { who: id, pay: x } }
          apply(e: Opened) { main := null }
          apply(e: Moved) { main := Part { cost: e.pay } }
        }
        event Opened { who: A id }`;
      expect(await writeGates("set", { ctx }, "A")).toEqual(["Part.cost"]);
    });
  });

  // A part's masked field takes the gate a field of the aggregate takes, however the part is
  // reached: the caller's own value is gated, and so is any value put into a part the caller
  // picked.
  describe("a part changed in place", () => {
    const parts = `contains slots: Slot[]  contains one: Slot?  contains spare: Bit?  contains first: Bit?
      entity Slot { n: int  cost: int mask unless currentUser.role == hr
        tags: int[] mask unless currentUser.role == hr  contains inner: Bit?  contains bits: Bit[] }
      entity Bit { cost: int mask unless currentUser.role == hr }
      third: int
      private operation again(a: int, b: int) { pay := a  if a > 0 { again(b, b) } }
      private operation echo(v: int) { pay := draft  draft := v  if third > 0 { echo(v) } }
      private operation put(k: Slot id, v: int) { let s = slots.get(k)  s.cost := v }`;
    const s = "let s = slots.get(k) ";
    it.each([
      ["a list's part", `${s} s.cost := x`, ["Slot.cost"]],
      ["the same, added to", `${s} s.cost := s.cost + x`, ["Slot.cost"]],
      ["another of its fields first", `${s} s.n := x  s.cost := s.n`, ["Slot.cost"]],
      ["a field of the aggregate first", `${s} draft := x  s.cost := draft`, ["Slot.cost"]],
      ["a branch on it", `${s} if x > 0 { s.cost := 0 }`, ["Slot.cost"]],
      ["a list field", `${s} s.tags += x`, ["Slot.tags"]],
      ["a private operation", "put(k, x)", ["Slot.cost"]],
      ["a single part", "if one != null { one.cost := x }", ["Slot.cost"]],
      ["a part inside a part", `${s} let b = s.bits.get(j)  b.cost := x`, ["Bit.cost"]],
      [
        "a single part inside one",
        "if one != null and one.inner != null { one.inner.cost := x }",
        ["Bit.cost"],
      ],
      [
        "a new part in the place of one inside",
        "if one != null { one.inner := Bit { cost: x } }",
        ["Bit.cost"],
      ],
      ["a stored part the caller chose", `${s} if x > 0 { s.inner := spare }`, ["Bit.cost"]],
      ["out of a part into the aggregate", `${s} s.n := x  pay := s.n`, ["pay"]],
      [
        "the same through another reference",
        `${s} let o = slots.get(k)  s.n := x  pay := o.n`,
        ["pay"],
      ],
      ["each part of a list", "for s in slots { s.cost := x }", ["Slot.cost"]],
      ["the same through a field", "for s in slots { s.n := x  pay := s.n }", ["pay"]],
      ["an element of a sent list", "for y in ys { pay := y }", ["pay"]],
      ["the same into a part", "for y in ys { if one != null { one.cost := y } }", ["Slot.cost"]],
      [
        "a part of a part of each",
        "for s in slots { for b in s.bits { b.cost := x } }",
        ["Bit.cost"],
      ],
      ["a turn for each sent element", "for y in ys { spare := first }", ["Bit.cost"]],
      ["a constant, in a loop over the row's list", "for s in slots { s.cost := 0 }", []],
      ["the row's own value, in one", "for s in slots { s.cost := draft }", []],
      ["a new item per element", "for y in ys { slots += Slot { n: y, cost: 0, tags: [] } }", []],
      ["a constant into the part the caller picked", `${s} s.cost := 0`, ["Slot.cost"]],
      ["the row's own value into it", `${s} s.cost := draft`, ["Slot.cost"]],
      ["a constant into a single part", "if one != null { one.cost := 0 }", []],
      [
        "a new part beside the others, read back",
        "slots += Slot { n: x, cost: 0, tags: [], bits: [] }  pay := slots.sum(o => o.n)",
        ["pay"],
      ],
      [
        "one with nothing of the caller's, read back",
        "slots += Slot { n: 1, cost: 0, tags: [], bits: [] }  pay := slots.sum(o => o.n)",
        [],
      ],
      ["a value of an earlier turn", "for s in slots { pay := draft  draft := x }", ["pay"]],
      [
        "one of an earlier turn, through the parts",
        "for s in slots { s.cost := s.n  for o in slots { o.n := x } }",
        ["Slot.cost"],
      ],
      ["one three turns back", "for y in ys { pay := draft  draft := third  third := x }", ["pay"]],
      ["a body that calls itself", "again(1, x)", ["pay"]],
      ["one that reads what its last call wrote", "echo(x)", ["pay"]],
      ["the row's own values, turn after turn", "for s in slots { pay := draft  draft := 1 }", []],
      ["a field without a mask", `${s} s.n := x`, []],
      ["a new part in a list inside", `${s} s.bits += Bit { cost: x }`, []],
    ])("%s", async (_, body, gates) => {
      const agg = `${parts}  operation set(x: int, k: Slot id, j: Bit id, ys: int[]) { ${body} }`;
      expect(await writeGates("set", { agg })).toEqual(gates);
    });
  });

  it.each([
    ["before it", "for l in rows { if x > 3 { return 1 } } pay := 1", ["pay"]],
    ["before it, by a sent element", "for y in ys { if y > 3 { return 1 } } pay := 1", ["pay"]],
    ["in an earlier turn", "for l in rows { pay := 1 if x > 3 { return 1 } }", ["pay"]],
    ["before it, by the row's own value", "for l in rows { if l.n > 3 { return 1 } } pay := 1", []],
  ])("a write that runs only where no `return` in a loop did: %s", async (_, body, gates) => {
    const agg = `contains rows: Row[]  entity Row { n: int }
      operation set(x: int, ys: int[]): int { ${body} return 2 }`;
    expect(await writeGates("set", { agg })).toEqual(gates);
  });

  it("follows an event into its fold, and what the fold wrote into the next event", async () => {
    const log = (body: string) => ({
      ctx: `event Noted { e: Log id  n: int }  event Paid { e: Log id  n: int }  event Reset { e: Log id }
        aggregate Log persistedAs: eventLog {
          note: int  pay: int mask unless currentUser.role == hr
          create open() { emit Noted { e: id, n: 0 } }
          operation set(x: int, ys: int[]) { ${body} }
          apply(e: Noted) { note := e.n }
          apply(e: Paid) { pay := exposed(e.n) }
          apply(e: Reset) { pay := 0 }
        }`,
    });
    const gates = (body: string) => writeGates("set", log(body), "Log");
    expect(await gates("emit Paid { e: id, n: x }")).toEqual(["pay"]);
    expect(await gates("emit Noted { e: id, n: x }")).toEqual([]);
    expect(await gates("emit Noted { e: id, n: x } emit Paid { e: id, n: note }")).toEqual(["pay"]);
    expect(await gates("emit Paid { e: id, n: note } emit Noted { e: id, n: x }")).toEqual([]);
    expect(
      await gates("for y in ys { emit Paid { e: id, n: note } emit Noted { e: id, n: x } }"),
    ).toEqual(["pay"]);
    expect(await gates("if x > 0 { emit Reset { e: id } }")).toEqual(["pay"]);
    expect(await gates("emit Reset { e: id }")).toEqual([]);
  });

  it("an item added to a list carries its mask into the field", async () => {
    const agg = `marks: int[] mask unless currentUser.role == hr
      operation set(x: int) { marks := marks + x }`;
    expect(await writeGates("set", { agg })).toEqual(["marks"]);
  });

  it("a changed copy carries what the caller put in it, and not what it keeps", async () => {
    const agg = (
      value: string,
    ) => `v: V mask unless currentUser.role == hr  u: V mask unless currentUser.role == hr
      function same(of: V): V = of
      operation set(x: int, w: V) { v := ${value} }`;
    const ctx = "valueObject V { n: int  m: int }";
    const gates = (value: string) => writeGates("set", { agg: agg(value), ctx });
    expect(await gates("v with { n: x }")).toEqual(["v"]);
    expect(await gates("w with { n: 0 }")).toEqual(["v"]);
    expect(await gates("v with { n: 0 }")).toEqual([]);
    // A computed value: what the caller sent, or chose, into it or into the copy.
    expect(await gates("same(v) with { n: x }")).toEqual(["v"]);
    expect(await gates("same(w) with { n: 0 }")).toEqual(["v"]);
    expect(await gates("(x > 0 ? v : u) with { n: 0 }")).toEqual(["v"]);
    expect(await gates("same(v) with { n: 0 }")).toEqual([]);
  });

  it("a copy of a computed value keeps the label of each field it does not name", async () => {
    const ctx = "payload Card { a: int  b: int }  valueObject V { a: int  b: int }";
    const gates = (from: string, read: string) =>
      writeGates("set", {
        agg: `function made(v: int): V = V { a: v, b: 0 }
          operation set(x: int) { let c = Card { a: x, b: 0 }  let e = Card { a: 0, b: x }
          let o = draft > 0 ? c : null  let d = (${from}) with { b: 1 }  pay := d.${read} }`,
        ctx,
      });
    for (const from of ["draft > 0 ? c : c", "draft > 0 ? Card { a: x, b: 0 } : c", "made(x)"]) {
      expect(await gates(from, "a"), from).toEqual(["pay"]);
      expect(await gates(from, "b"), from).toEqual([]);
    }
    // Whether `o` is there is judged by all it holds, so the whole answer carries it.
    expect(await gates("o ?? c", "a")).toEqual(["pay"]);
    // The field that carried the caller's value is the one replaced.
    expect(await gates("draft > 0 ? e : e", "b")).toEqual([]);
    expect(await gates("draft > 0 ? e : e", "a")).toEqual([]);
    expect(await gates("draft > 0 ? c : e", "a")).toEqual(["pay"]);
  });

  it("an event the operation raises carries the value into the fold", async () => {
    const account = (
      body: string,
    ) => `event Raised { who: A id, pay: int mask unless currentUser.role == hr }
      aggregate A persistedAs: eventLog {
        pay: int mask unless currentUser.role == hr
        create open(x: int) { emit Raised { who: id, pay: x } }
        operation set(x: int) { emit Raised { who: id, pay: ${body} } }
        apply(e: Raised) { pay := e.pay }
      }`;
    expect(await writeGates("set", { ctx: account("x") }, "A")).toEqual(["pay"]);
    expect(await writeGates("set", { ctx: account("0") }, "A")).toEqual([]);
  });

  it("`exposed(…)` accepts a read, not a write", async () => {
    const agg = "operation set(x: int) { pay := exposed(pay + x) }";
    expect(await writeGates("set", { agg })).toEqual(["pay"]);
  });
});

const RICH = "criterion Rich(m: int) of P = this.pay > m";
const NAMED = 'criterion Named() of P = this.name != ""';
const SERVICE = `${RICH}  domainService Look { operation any(m: int): bool { return P.find(Rich(m)) != null } }`;
const BY_PAY = "criterion Held(m: int) of Q = exists P as p where p.id == this.boss and p.pay > m";

/** Whether handler `H` leads with a mask gate. */
async function gated(shape: Shape): Promise<boolean> {
  const h = (await contextOf(shape)).queryHandlers!.find((x) => x.name === "H")!;
  return h.statements[0]?.kind === "requires" && h.statements[0].readGateOf !== undefined;
}

describe("mask read gate", () => {
  it.each([
    [
      "a criterion",
      `${RICH}  query H { m: int }  queryHandler H(q: H): P[] { let r = P.all(Rich(q.m))  return r }`,
    ],
    [
      "a criterion inside another",
      `${RICH}  criterion Both(m: int) of P = Rich(m) and this.name != ""
       query H { m: int }
       queryHandler H(q: H): P[] { let r = P.all(Both(q.m))  return r }`,
    ],
    [
      "a sort",
      `${NAMED}  query H { }  queryHandler H(q: H): P[] { let r = P.all(Named(), sort: [pay])  return r }`,
    ],
    [
      "a sort by a contained part's field",
      `${NAMED}  query H { }  queryHandler H(q: H): P[] { let r = P.all(Named(), sort: [lines[].cost])  return r }`,
    ],
    [
      "a reading service",
      `${SERVICE}  query H { m: int }  queryHandler H(q: H): bool { let b = Look.any(q.m)  return b }`,
    ],
    [
      "a reading service it answers directly",
      `${SERVICE}  query H { m: int }  queryHandler H(q: H): bool { return Look.any(q.m) }`,
    ],
    [
      "a service that calls a reading one",
      `${SERVICE}  domainService Ask { operation any(m: int): bool { return Look.any(m) } }
       query H { m: int }
       queryHandler H(q: H): bool { return Ask.any(q.m) }`,
    ],
    [
      "an `exists` over the masked aggregate",
      `aggregate Q has crud { name: string  boss: P id }  ${BY_PAY}
       query H { m: int }
       queryHandler H(q: H): Q[] { let r = Q.all(Held(q.m))  return r }`,
    ],
  ])("a read shaped by a masked field through %s is gated", async (_, ctx) => {
    expect(await gated({ ctx })).toBe(true);
  });

  it.each([
    [
      "a clear criterion",
      `${NAMED}  query H { }  queryHandler H(q: H): P[] { let r = P.all(Named())  return r }`,
    ],
    [
      "an `exists` that reads no masked field",
      `aggregate Q has crud { name: string  boss: P id }
       criterion Held() of Q = exists P as p where p.id == this.boss and p.name != ""
       query H { }
       queryHandler H(q: H): Q[] { let r = Q.all(Held())  return r }`,
    ],
  ])("%s is not", async (_, ctx) => {
    expect(await gated({ ctx })).toBe(false);
  });

  it("an `exists` over another context's aggregate is gated too", async () => {
    const ctx = `aggregate Q has crud { name: string }
      criterion Held(m: int) of Q = exists Far as f where f.name == this.name and f.pay > m
      query H { m: int }
      queryHandler H(q: H): Q[] { let r = Q.all(Held(q.m))  return r }`;
    const beside = `context D has handlers {
      aggregate Far has crud { name: string  pay: int mask unless currentUser.role == hr }
    }`;
    expect(await gated({ ctx, beside })).toBe(true);
  });
});

/** Whether the operation, create or destroy `op` of `Q` leads with a mask's
 *  gate on its lookups. */
async function lookupGated(member: string, name: string | null): Promise<boolean> {
  const ctx = `aggregate Q { label: string  key: int  ${member} }`;
  const q = (await contextOf({ ctx })).aggregates.find((a) => a.name === "Q")!;
  const op = [...q.operations, ...q.creates, ...q.destroys].find((o) => o.name === name)!;
  const lead = op.statements[0];
  return lead?.kind === "requires" && lead.maskLookup === true;
}

const HELD = "exists P as p where p.pay == guess";

describe("mask gate on a lookup", () => {
  it.each([
    ["an operation's `requires`", `operation set(guess: int) requires ${HELD} { key := guess }`],
    ["a negated one", `operation set(guess: int) requires not (${HELD}) { key := guess }`],
    [
      "an operation's `when`",
      "operation set() when exists P as p where p.pay == this.key { key := 0 }",
    ],
    [
      "one nested in another",
      `operation set(guess: int) requires exists Q as q where exists P as p where p.name == q.label and p.pay == guess { key := 0 }`,
    ],
  ])("%s that compares a masked field is gated", async (_, member) => {
    expect(await lookupGated(member, "set")).toBe(true);
  });

  it("a create's and a destroy's are gated", async () => {
    const make =
      "create(label: string, key: int) requires exists P as p where p.pay == key { label := label  key := key }";
    expect(await lookupGated(make, "create")).toBe(true);
    const drop = "destroy requires exists P as p where p.pay == this.key { }";
    expect(await lookupGated(drop, "destroy")).toBe(true);
  });

  it.each([
    [
      "a clear lookup",
      "operation set(guess: string) requires exists P as p where p.name == guess { key := 0 }",
    ],
    ["an exposed one", `operation set(guess: int) requires exposed(${HELD}) { key := guess }`],
    [
      "one with the comparison exposed",
      "operation set(guess: int) requires exists P as p where exposed(p.pay == guess) { key := guess }",
    ],
    [
      "one led by the author's own gate",
      `operation set(guess: int) requires currentUser.role == hr and ${HELD} { key := guess }`,
    ],
  ])("%s is not", async (_, member) => {
    expect(await lookupGated(member, "set")).toBe(false);
  });

  it("a rule on the gate's own row is a refusal, not a lookup", async () => {
    const agg = "operation set(guess: int) requires this.pay == guess { draft := guess }";
    const op = (await contextOf({ agg })).aggregates[0]!.operations.find((o) => o.name === "set")!;
    expect(op.statements.filter((s) => s.kind === "requires")).toHaveLength(1);
  });
});

describe("two aggregates of one name", () => {
  // An `exists` in `C` reads the `Far` of `D`, and `E` declares another.
  const far = (name: string, mask: string) =>
    `context ${name} has handlers { aggregate Far has crud { name: string  pay: int${mask} } }`;
  const beside = `${far("D", " mask unless currentUser.role == hr")} ${far("E", "")}`;

  it("gates a read by the one its `exists` reads", async () => {
    const ctx = `aggregate Q has crud { name: string }
      criterion Held(m: int) of Q = exists D.Far as f where f.name == this.name and f.pay == m
      query H { m: int }
      queryHandler H(q: H): Q[] { let r = Q.all(Held(q.m))  return r }`;
    expect(await gated({ ctx, beside })).toBe(true);
  });

  it("gates an operation by the one its `requires` looks up", async () => {
    const ctx = `aggregate Q { label: string
      operation set(guess: int) requires exists D.Far as f where f.pay == guess { label := "x" } }`;
    const q = (await contextOf({ ctx, beside })).aggregates.find((a) => a.name === "Q")!;
    expect(q.operations[0]!.statements[0]).toMatchObject({ kind: "requires", maskLookup: true });
  });
});
