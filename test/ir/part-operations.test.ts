// Operations declared on an entity part (docs/language-reference/06-behavior-and-statements.md
// → "Operations of a part"): how a call lowers, where its gates are judged, and what follows
// a write into the part.  What a request answers is `test/fixtures/corpus/part-operations.ddd`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { operationCallsIn } from "../../src/ir/plan/called-operations.js";
import { withLongWidenings } from "../../src/ir/plan/long-widening.js";
import { heldWrites } from "../../src/ir/plan/lost-parts.js";
import { copiedParts } from "../../src/ir/plan/part-copies.js";
import { partWritesOf } from "../../src/ir/plan/part-writes.js";
import type { AggregateIR, EnrichedLoomModel, OperationIR } from "../../src/ir/types/loom-ir.js";
import { operationGates } from "../../src/ir/util/op-gates.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

async function modelOf(
  root: string,
  { line = "", bill = "", creates = "", more = "", platform = "node" } = {},
): Promise<EnrichedLoomModel> {
  const { model, errors } = await parseString(`system S {
  roles { clerk hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate Shelf has crud { label: string }
    aggregate Order has crud {
      name: string  open: bool
      contains lines: Line[]
      contains bill: Bill
      contains spare: Spare?
      create(name: string, open: bool) { bill := Bill { city: "x", locked: false }  bill.move("y")  ${creates} }
      entity Bill {
        city: string  locked: bool
        derived free: bool = not locked
        operation move(to: string) requires not locked { city := to }
        operation shift(to: string) requires free { city := to }
        ${bill}
      }
      entity Spare { city: string  locked: bool  operation move(to: string) requires not locked { city := to } }
      entity Mark { text: string  operation rename(s: string) { text := s } }
      entity Line {
        qty: int  note: string?
        sal: int mask unless currentUser.role == hr
        contains marks: Mark[]
        operation change(q: int) requires currentUser.role == clerk { qty := q }
        operation few(q: int) requires q < 5 { qty := q }
        operation own() requires qty < 5 { qty := 1 }
        operation outer(q: int) { few(q) }
        operation pay(s: int) { sal := s }
        operation told(): int { return sal }
        operation wipe() { marks := [] }
        operation adopt(m: Mark) { marks += m }
        ${line}
      }
      ${root}
    }
    ${more}
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: ${platform}  contexts: [C]  resources: [st]  port: 8080  auth: required  serves: none }
}`);
  expect(errors).toEqual([]);
  return enrichLoomModel(lowerModel(model));
}

const orderIn = (m: EnrichedLoomModel): AggregateIR =>
  m.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find((a) => a.name === "Order")!;
const opOf = (agg: AggregateIR, name: string): OperationIR =>
  agg.operations.find((o) => o.name === name)!;

const codesOf = (m: EnrichedLoomModel): (string | undefined)[] =>
  validateLoomModel(m)
    .filter((d) => d.severity === "error")
    .map((d) => d.code);

const placing = (op: OperationIR) => ({
  leads: operationGates(op).flatMap((g) => (g.calledOp ? [`${g.calledOp}: ${g.source}`] : [])),
  atCall: operationCallsIn(op.statements).flatMap((c) =>
    c.called?.judged ? [`${c.part}.${c.name}`] : [],
  ),
});

const CLERK = 'currentUser.role == "clerk"';

describe("the gate of a part operation", () => {
  it.each([
    [
      "over the caller leads, though the line may be missing",
      "(l: Line id) { let k = lines.get(l)  k.change(1) }",
      [`Line.change: ${CLERK}`],
    ],
    [
      "over an argument leads",
      "(l: Line id, q: int) { let k = lines.get(l)  k.few(q) }",
      ["Line.few: q < 5"],
    ],
    [
      "passed through another part operation leads",
      "(l: Line id, q: int) { let k = lines.get(l)  k.outer(q) }",
      ["Line.few: q < 5"],
    ],
    ["over a part the row always has leads", '() { bill.move("a") }', ["Bill.move: not locked"]],
    ["over a derived member of it leads", '() { bill.shift("a") }', ["Bill.shift: free"]],
    [
      "leads after a write it does not read",
      '() { name := "b"  bill.move("a") }',
      ["Bill.move: not locked"],
    ],
  ])("%s", async (_, op, leads) => {
    const order = orderIn(await modelOf(`operation x${op}`));
    expect(placing(opOf(order, "x"))).toEqual({ leads, atCall: [] });
  });

  it.each([
    [
      "over a line a `get` may not find",
      "(l: Line id) { let k = lines.get(l)  k.own() }",
      "Line.own",
    ],
    [
      "over a part that may be absent",
      '() { precondition spare != null  spare.move("a") }',
      "Spare.move",
    ],
    ["over a part the body wrote", '() { bill.locked := false  bill.move("a") }', "Bill.move"],
    ["in a branch", '() { if open { bill.move("a") } }', "Bill.move"],
    ["in a loop", "() { for l in lines { l.change(1) } }", "Line.change"],
    ["after a part operation ran", '() { bill.move("a")  bill.shift("b") }', "Bill.shift"],
  ])("%s is judged at the call", async (_, op, called) => {
    const order = orderIn(await modelOf(`operation x${op}`));
    expect(placing(opOf(order, "x")).atCall).toEqual([called]);
  });

  // The caller leads with the same gate, and what it reads may have changed since.
  it.each([
    [
      "by an earlier turn of a loop",
      '(ks: int[]) requires not bill.locked { for k in ks { bill.move("a") } }',
      ["Bill.move"],
    ],
    [
      "by an earlier call of the same branch",
      '(b: bool) requires not bill.locked { if b { bill.move("a")  bill.move("b") } }',
      ["Bill.move", "Bill.move"],
    ],
    [
      "by a write into the part",
      '(b: bool) requires not bill.locked { if b { bill.locked := b  bill.move("a") } }',
      ["Bill.move"],
    ],
    [
      "by an operation of the row",
      '(b: bool) requires not bill.locked { if b { close()  bill.move("a") } }  operation close() { bill.locked := true }',
      ["Bill.move"],
    ],
  ])("where it was changed %s", async (_, op, atCall) => {
    const order = orderIn(await modelOf(`operation x${op}`));
    expect(placing(opOf(order, "x"))).toEqual({ leads: [], atCall });
  });

  it("over the caller holds for a call the body may make, once the body leads with it", async () => {
    const x =
      "operation x(b: bool) requires currentUser.role == clerk { if b { for l in lines { l.change(1) } } }";
    expect(placing(opOf(orderIn(await modelOf(x)), "x"))).toEqual({ leads: [], atCall: [] });
  });

  it("is asked at each call on the lines of a loop", async () => {
    const order = orderIn(
      await modelOf("operation x(q: int) { for l in lines { l.few(q)  l.own()  l.few(q) } }"),
    );
    expect(placing(opOf(order, "x")).atCall).toEqual(["Line.few", "Line.own", "Line.few"]);
  });

  it("is asked again where a part operation calls one of its part twice", async () => {
    const order = orderIn(await modelOf("", { line: "operation two() { own()  own() }" }));
    const two = order.parts
      .find((p) => p.name === "Line")!
      .operations.find((o) => o.name === "two")!;
    expect(placing(two)).toEqual({ leads: ["Line.own: qty < 5"], atCall: ["Line.own"] });
  });

  it("reads an argument as the called body does", async () => {
    const line = "operation far(k: long) requires k != 5 { qty := 1 }";
    const order = orderIn(
      await modelOf("operation x(l: Line id, q: int) { let k = lines.get(l)  k.far(q) }", { line }),
    );
    expect(operationGates(opOf(order, "x"))[0]!.expr).toMatchObject({
      left: { kind: "paren", inner: { name: "q" }, typed: { kind: "primitive", name: "long" } },
    });
  });

  // A part operation is reached from a body alone, and a body reads no database.
  it.each([
    [
      "its `requires`",
      "operation shelved(s: string) requires exists Shelf as k where k.label == s { qty := 1 }",
    ],
    [
      "its `when`",
      "operation shelved(s: string) when exists Shelf as k where k.label == name { qty := 1 }",
    ],
  ])("may not ask for a row in %s, said once", async (_, line) => {
    const m = await modelOf("operation x(s: string) { for l in lines { l.shelved(s) } }", {
      line: line.replace("== name", '== "a"'),
    });
    expect(codesOf(m)).toEqual(["loom.exists-outside-query"]);
  });

  it("converts what a call gives a wider parameter", async () => {
    const line = "operation far(k: long) { qty := 1 }";
    const m = await modelOf(
      "operation x(l: Line id, q: int) { let k = lines.get(l)  k.far(q) }  operation far(k: int) { open := true }",
      { line },
    );
    const x = opOf(orderIn({ ...m, systems: [withLongWidenings(m.systems[0]!)] }), "x");
    expect(operationCallsIn(x.statements)[0]!.args[0]).toMatchObject({
      kind: "convert",
      target: "long",
    });
  });

  describe("that never admits who runs the call", () => {
    const SIGN = "operation sign() requires currentUser.role == clerk { locked := true }";
    const codes = async (creates: string, more: string, root = "") =>
      validateLoomModel(await modelOf(root, { bill: SIGN, creates, more }))
        .map((d) => d.code ?? "")
        .filter((c) => /gate-(unsatisfiable|refuses)$/.test(c));
    const SEED = 'seed default { Order { name: "s", open: true } }';
    const listens = (runs: string) => `event Ping { o: Shelf id }  command Mk { name: string }
      workflow W { o: Shelf id  create(e: Ping) by e.o { send Mk { name: "x" } } }
      commandHandler DoMk(c: Mk) { let x = Order.create(name: c.name, open: true)  ${runs} }`;

    it.each([
      [
        "a seed row whose create always calls it",
        "bill.sign()",
        SEED,
        "loom.seed-gate-unsatisfiable",
      ],
      [
        "a seed row whose create may call it",
        "if open { bill.sign() }",
        SEED,
        "loom.called-operation-gate-refuses",
      ],
      [
        "a listener whose command's create always calls it",
        "bill.sign()",
        listens(""),
        "loom.reactor-gate-unsatisfiable",
      ],
      [
        "a listener whose command may call it, one operation further in",
        "",
        listens("x.maybe()"),
        "loom.called-operation-gate-refuses",
      ],
    ])("%s", async (_, creates, more, code) => {
      const maybe = "operation maybe() { if open { bill.sign() } }";
      expect(await codes(creates, more, maybe)).toEqual([code]);
    });
  });

  it("reads the part off the caller's row where it leads", async () => {
    const order = orderIn(await modelOf('operation x() { bill.move("a") }'));
    expect(operationGates(opOf(order, "x"))[0]!.expr).toMatchObject({
      kind: "unary",
      operand: { kind: "member", member: "locked", receiver: { kind: "ref", name: "bill" } },
    });
  });

  it("leads the part operation that calls another of its part", async () => {
    const order = orderIn(await modelOf(""));
    const outer = order.parts
      .find((p) => p.name === "Line")!
      .operations.find((o) => o.name === "outer")!;
    expect(placing(outer)).toEqual({ leads: ["Line.few: q < 5"], atCall: [] });
  });

  it("is judged at the call from a `create`", async () => {
    const order = orderIn(await modelOf(""));
    expect(operationCallsIn(order.creates[0]!.statements)).toMatchObject([
      { part: "Bill", name: "move", called: { judged: true } },
    ]);
  });
});

describe("a masked field written by a part operation", () => {
  const maskGates = (op: OperationIR) =>
    op.statements.flatMap((s) => (s.kind === "requires" && s.maskWriteOf ? [s.maskWriteOf] : []));

  it("puts the mask's gate on the operation of the aggregate, not on the part's", async () => {
    const order = orderIn(
      await modelOf("operation x(l: Line id, s: int) { let k = lines.get(l)  k.pay(s) }"),
    );
    expect(maskGates(opOf(order, "x"))).toEqual(["Line.sal"]);
    const pay = order.parts
      .find((p) => p.name === "Line")!
      .operations.find((o) => o.name === "pay")!;
    expect(maskGates(pay)).toEqual([]);
  });

  it("refuses its answer to a caller the mask refuses", async () => {
    const m = await modelOf(
      "operation x(l: Line id): int { let k = lines.get(l)  let t = k.told()  return t }",
    );
    expect(codesOf(m)).toContain("loom.mask-flow");
  });

  it("refuses it in a clear field of the row", async () => {
    const m = await modelOf(
      "total: int  operation x(l: Line id) { let k = lines.get(l)  total := k.told() }",
    );
    expect(codesOf(m)).toContain("loom.mask-flow");
  });

  it("refuses a clear field of the part it is copied into", async () => {
    const m = await modelOf("", { line: "operation leak() { qty := sal }" });
    expect(codesOf(m)).toContain("loom.mask-flow");
  });
});

describe("the parts a body changes through their operations", () => {
  it("are settled at the end of the aggregate's body", async () => {
    const order = orderIn(await modelOf("", { line: "invariant pos: qty > 0" }));
    const { written, settled } = partWritesOf(order);
    expect([...written.get("Line")!].sort()).toEqual(["marks", "qty", "sal"]);
    expect([...settled]).toEqual(["Line"]);
  });

  it.each([
    ["taken out before the call", "lines -= k  k.few(1)", ["loom.part-write-lost"]],
    ["called first", "k.few(1)  lines -= k", []],
  ])("%s", async (_, body, codes) => {
    const m = await modelOf(`operation x(l: Line id) { let k = lines.get(l)  ${body} }`);
    expect(codesOf(m)).toEqual(codes);
  });

  it.each([
    ["the list may have dropped the line", "lines := lines.where(x => x.qty > 1)  k.few(1)", 1],
    ["a part operation took parts out", 'let m = k.marks.get(n)  k.wipe()  m.rename("a")', 1],
    ["the call and the removal stand in one statement", "let z = k.told() + gone()", 1],
    ["nothing left", "k.few(1)  k.few(2)", 0],
  ])("a call asks whether its part is held: %s", async (_, body, held) => {
    const order = orderIn(
      await modelOf(`operation x(l: Line id, n: Mark id) { let k = lines.get(l)  ${body} }
        private operation gone(): int { lines := []  return 1 }`),
    );
    expect(heldWrites(order, opOf(order, "x").statements).size).toBe(held);
  });

  it.each([
    [
      "a loop of the aggregate",
      "operation x() { for l in lines { for m in l.marks { l.wipe() } } }",
      "",
    ],
    ["a loop of the part", "", "operation y() { for m in marks { wipe() } }"],
    [
      "one it calls in turn",
      "",
      "operation y() { for m in marks { via() } }  operation via() { wipe() }",
    ],
  ])("%s may not change the list it walks", async (_, root, line) => {
    expect(codesOf(await modelOf(root, { line }))).toEqual(["loom.for-changes-list"]);
  });

  it("a loop that calls one which changes another list is allowed", async () => {
    const m = await modelOf("operation x() { for l in lines { l.wipe() } }");
    expect(codesOf(m)).toEqual([]);
  });

  it("a part handed to one that stores it is stored as a part of its own", async () => {
    const order = orderIn(
      await modelOf(
        "operation x(l: Line id, n: Mark id) { let k = lines.get(l)  let m = k.marks.get(n)  k.adopt(m) }",
      ),
    );
    expect([...copiedParts(order)]).toEqual(["Mark"]);
  });
});

it("an append-only aggregate's operation may not change a part through one", async () => {
  const { isMutatingOperation } = await import("../../src/ir/util/domain-service-tier.js");
  const order = orderIn(await modelOf('operation x() { bill.move("a") }'));
  expect(isMutatingOperation(opOf(order, "x"))).toBe(true);
});
