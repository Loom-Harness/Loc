// Where the `requires` of a called operation is judged (`src/ir/enrich/called-gates.ts`,
// docs/auth.md → "An operation that calls another").  That a refusal is a 403 and stores
// nothing is `test/fixtures/corpus/called-operation-gates.ddd`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { operationCallsIn } from "../../src/ir/plan/called-operations.js";
import type { AggregateIR, EnrichedLoomModel, OperationIR } from "../../src/ir/types/loom-ir.js";
import { operationGates } from "../../src/ir/util/op-gates.js";
import { operationTakesCaller } from "../../src/ir/util/operation-calls.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

async function modelOf(
  body: string,
  { kind = "state", platform = "node" } = {},
): Promise<EnrichedLoomModel> {
  const { model, errors } = await parseString(`system S {
  roles { chief }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    valueObject Cap { top: int }
    aggregate Desk has crud { label: string }
    ${body}
  } }
  storage db { type: postgres }
  resource st { for: C, kind: ${kind}, use: db }
  deployable api { platform: ${platform}  contexts: [C]  ${platform === "elixir" ? "design: coreComponents" : ""}  resources: [st]  port: 8080  auth: required  serves: none }
}`);
  expect(errors).toEqual([]);
  return enrichLoomModel(lowerModel(model));
}

const ORDER = (members: string): string => `aggregate Order has crud {
  name: string  n: int  open: bool  cap: Cap?
  function big(): bool = n > 100
  operation lift(q: int) requires currentUser.role == chief { n := q }
  operation low(q: int) requires q < 5 { n := q }
  operation few() requires n < 5 { name := "few" }
  operation grown() requires big() { name := "grown" }
  ${members}
}`;

const orderIn = (m: EnrichedLoomModel): AggregateIR =>
  m.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find((a) => a.name === "Order")!;

/** How each gate `x` of `Order` calls is judged: the text of the ones that lead it, and the
 *  operations judged at their call. */
const placing = (op: OperationIR) => ({
  leads: operationGates(op).flatMap((g) => (g.calledOp ? [g.source] : [])),
  atCall: operationCallsIn(op.statements).flatMap((c) => (c.called?.judged ? [c.name] : [])),
});

async function placed(op: string, rest = "") {
  const order = orderIn(await modelOf(ORDER(`operation x${op} ${rest}`)));
  return placing(order.operations.find((o) => o.name === "x")!);
}

const CHIEF = 'currentUser.role == "chief"';

describe("a called operation's gate leads the caller", () => {
  it.each([
    ["a statement", "() { lift(1) }", [CHIEF]],
    ["after a write it does not read", '() { name := "a"  lift(1) }', [CHIEF]],
    ["an argument that is a parameter", "(k: int) { low(k) }", ["q < 5"]],
    ["an argument bound by a let", "(k: int) { let j = k + 1  low(j) }", ["q < 5"]],
    ["the row, unchanged so far", '() { name := "a"  few() }', ["n < 5"]],
    ["called twice", "() { lift(1)  lift(2) }", [CHIEF]],
  ])("%s", async (_, op, leads) => {
    expect(await placed(op)).toEqual({ leads, atCall: [] });
  });

  it("with the call's argument in the place of the parameter", async () => {
    const order = orderIn(await modelOf(ORDER("operation x(k: int) { low(k * 2) }")));
    const [gate] = operationGates(order.operations.find((o) => o.name === "x")!);
    expect(gate!.expr).toMatchObject({
      kind: "binary",
      op: "<",
      left: { kind: "paren", inner: { op: "*", left: { refKind: "param", name: "k" } } },
    });
  });

  it("through every operation on the way", async () => {
    expect(await placed("() { y() }", "operation y() { lift(1) }")).toEqual({
      leads: [CHIEF],
      atCall: [],
    });
  });

  it("not again where the caller requires the same", async () => {
    expect(await placed("() requires currentUser.role == chief { lift(1) }")).toEqual({
      leads: [],
      atCall: [],
    });
    expect(
      await placed("(k: int) requires currentUser.role == chief { if k > 1 { lift(k) } }"),
    ).toEqual({ leads: [], atCall: [] });
  });
});

describe("a called operation's gate is judged at the call", () => {
  it.each([
    ["in a branch", "(k: int) { if k > 1 { lift(k) } }", ["lift"]],
    ["in a loop", "(ks: int[]) { for k in ks { lift(k) } }", ["lift"]],
    [
      "after a return that may have ended it",
      '(k: int): string { if k > 1 { return "a" }  lift(k)  return "b" }',
      ["lift"],
    ],
    ["after a write it reads", "() { n := 1  few() }", ["few"]],
    [
      "after a call that may have written what it reads",
      "() requires currentUser.role == chief { lift(1)  few() }",
      ["few"],
    ],
    ["after a write, for a function of the row", "() { n := 1  grown() }", ["grown"]],
    ["with an argument read before a write to it", "() { let k = n  n := 1  low(k) }", ["low"]],
    [
      "for an argument the body has shown to be there",
      "(c: Cap?) { precondition c != null  low(c.top) }",
      ["low"],
    ],
  ])("%s", async (_, op, atCall) => {
    expect(await placed(op)).toEqual({ leads: [], atCall });
  });

  // The caller leads with the same gate, and what it reads may have changed since.
  it.each([
    [
      "by an earlier turn of a loop",
      "(ks: int[]) requires n < 5 { for k in ks { few() } }",
      ["few"],
    ],
    [
      "by an earlier call of the same branch",
      "(b: bool) requires n < 5 { if b { few()  few() } }",
      ["few", "few"],
    ],
    [
      "by a write of the same branch",
      "(b: bool) requires n < 5 { if b { n := 9  few() } }",
      ["few"],
    ],
    [
      "by another call of the expression",
      "(): int requires n < 5 { return less() + less() }",
      ["less", "less"],
    ],
    [
      "by an earlier turn of a lambda",
      "(ks: int[]): bool requires n < 5 { return ks.all(k => less() > 0) }",
      ["less"],
    ],
  ])("where it was changed %s", async (_, op, atCall) => {
    const less = "operation less(): int requires n < 5 { n := n + 1  return n }";
    expect(await placed(op, less)).toEqual({ leads: [], atCall });
  });

  it("where operations call each other in a circle", async () => {
    const order = orderIn(
      await modelOf(
        ORDER(`operation x(k: int) { if k > 0 { y(k) } }
               operation y(k: int) requires currentUser.role == chief { x(k - 1)  lift(k) }`),
      ),
    );
    const of = (name: string) => placing(order.operations.find((o) => o.name === name)!);
    expect(of("x")).toEqual({ leads: [], atCall: ["y"] });
    expect(of("y").atCall).toEqual([]);
  });

  it("in a create, which a reaction runs without the gates of its header", async () => {
    const order = orderIn(
      await modelOf(ORDER("create(name: string) { n := 0  open := true  lift(1) }")),
    );
    expect(placing(order.creates[0]!)).toEqual({ leads: [], atCall: ["lift"] });
  });
});

describe("a gate that leads the caller", () => {
  const gateOf = async (members: string) => {
    const order = orderIn(await modelOf(ORDER(members)));
    return operationGates(order.operations.find((o) => o.name === "x")!)[0]?.expr;
  };

  it("compares an argument as its parameter's type, never as the one value a literal has", async () => {
    const same = 'operation same(s: string) requires s == "a" { name := s }';
    expect(await gateOf(`${same}  operation x() { same("b") }`)).toMatchObject({
      left: { kind: "paren", typed: { kind: "primitive", name: "string" } },
    });
  });

  it("holds an argument in a slot of a wider parameter's type, also what is only read", async () => {
    const far = "operation far(k: long?) requires k == null or k != 5 { n := 1 }";
    expect(await gateOf(`${far}  operation x(q: int) { far(q) }`)).toMatchObject({
      left: {
        left: {
          kind: "paren",
          inner: { refKind: "param", name: "q" },
          typed: { kind: "optional", inner: { kind: "primitive", name: "long" } },
        },
      },
    });
  });

  it("asks a `null` argument at the call, where the test for it narrows", async () => {
    const opt = "operation opt(k: int?) requires k == null or k < 5 { n := 1 }";
    expect(await placed("() { opt(null) }", opt)).toEqual({ leads: [], atCall: ["opt"] });
  });

  it("keeps an argument apart from the row the gate looks at", async () => {
    const named =
      "operation named(l: string) requires exists Desk as k where k.label == l { n := 1 }";
    expect(await gateOf(`${named}  operation x(k: string) { named(k) }`)).toMatchObject({
      kind: "exists",
      binding: "k_",
      where: { left: { receiver: { name: "k_" } }, right: { refKind: "param", name: "k" } },
    });
  });

  it("is asked beside one that runs only when the request carries a field", async () => {
    const order = orderIn(
      await modelOf(`aggregate Order has crud {
        name: string  n: int  pay: int mask unless currentUser.role == chief
        operation lift(q: int) requires currentUser.role == chief { n := q }
        operation update(name: string, pay: int) { patch(name, pay)  lift(1) }
      }`),
    );
    const update = order.operations.find((o) => o.name === "update")!;
    expect(operationGates(update).map((g) => [g.maskWriteIfSent, g.calledOp])).toEqual([
      [true, undefined],
      [undefined, "lift"],
    ]);
  });

  it("is the same gate whatever it calls the row it looks at", async () => {
    const looks = (row: string) => `requires exists Desk as ${row} where ${row}.label == "a"`;
    expect(
      await placed(
        `(q: int) ${looks("d")} { if q > 1 { seen() } }`,
        `operation seen() ${looks("k")} { n := 1 }`,
      ),
    ).toEqual({ leads: [], atCall: [] });
  });
});

describe("a hand-written operation", () => {
  it("is handed the caller where another one's gate reads them", async () => {
    const takes = async (rest: string) => {
      const { model, errors } = await parseString(`context C has handlers {
        aggregate Note has crud { n: int  operation ext(q: int) extern { }  ${rest} } }`);
      expect(errors).toEqual([]);
      const note = enrichLoomModel(lowerModel(model)).contexts[0]!.aggregates[0]!;
      return operationTakesCaller(note.operations.find((o) => o.name === "ext")!, note);
    };
    expect(await takes("operation low() requires n < 5 { n := 1 }")).toBe(false);
    expect(await takes("operation own() requires currentUser.isSystem { n := 1 }")).toBe(true);
  });
});

describe("the pass", () => {
  it("adds nothing the second time", async () => {
    const once = await modelOf(
      ORDER("operation x(k: int) when open { lift(k)  if k > 1 { low(k) } }"),
    );
    expect(enrichLoomModel(once as never)).toEqual(once);
  });

  it("hands the caller to an operation that reads them, however deep", async () => {
    const order = orderIn(
      await modelOf(
        ORDER(`operation x() { y() }  private operation y() { z() }
               private operation z() { name := currentUser.id }`),
      ),
    );
    const calls = order.operations.flatMap((o) => operationCallsIn(o.statements));
    expect(calls.map((c) => [c.name, c.called])).toEqual([
      ["y", { readsCaller: true }],
      ["z", { readsCaller: true }],
    ]);
  });
});

describe("what no place can judge", () => {
  const codes = async (body: string, opts = {}): Promise<string[]> =>
    validateLoomModel(await modelOf(body, opts))
      .map((d) => d.code ?? "")
      .filter((c) => c.startsWith("loom.called-") || c === "loom.target-frozen-unsupported");
  const LOOKUP =
    "operation booked(d: string) requires exists Desk as k where k.label == d { name := d }";

  it("refuses a lookup judged at the call, and takes one ahead of the body", async () => {
    expect(
      await codes(ORDER(`${LOOKUP}  operation x(d: string) { if n > 1 { booked(d) } }`)),
    ).toEqual(["loom.called-operation-gate-invalid"]);
    expect(await codes(ORDER(`${LOOKUP}  operation x(d: string) { booked(d) }`))).toEqual([]);
  });

  it("refuses a call of an operation whose `when` looks a row up", async () => {
    const when = "operation w() when exists Desk as k where k.label == this.name { n := 1 }";
    expect(await codes(ORDER(`${when}  operation x() { w() }`))).toEqual([
      "loom.called-operation-gate-invalid",
    ]);
  });

  it("refuses an event-sourced create that calls one which asks about the caller", async () => {
    const acc = (gate: string) => `event Opened { acc: Acc id }  event Moved { acc: Acc id }
      aggregate Acc persistedAs: eventLog { n: int
        operation move() requires ${gate} { emit Moved { acc: id } }
        create(start: int) { emit Opened { acc: id }  move() }
        apply(e: Opened) { n := 0 }  apply(e: Moved) { n := n + 1 }
      }`;
    const es = { kind: "eventLog" };
    expect(await codes(acc("currentUser.role == chief"), es)).toEqual([
      "loom.called-operation-gate-invalid",
    ]);
    expect(await codes(acc("n < 3"), es)).toEqual([]);
  });

  it.each([
    ["a `when`", "operation x() when taken() > 2 { n := 1 }"],
    ["a `requires`", "operation x() requires taken() > 2 { n := 1 }"],
    ["a one-line function", "function x(): int = taken()"],
    ["a stamp", "stamped seen: int?  stamp onUpdate { seen := taken() }"],
  ])("refuses a call in %s", async (_, member) => {
    const found = validateLoomModel(
      await modelOf(ORDER(`private operation taken(): int { n := 2  return 3 }  ${member}`)),
    ).map((d) => d.code);
    expect(found).toContain("loom.operation-call-placement");
  });

  describe("a gate that never admits who runs the call", () => {
    const EVENT = "event Ping { o: Desk id }";
    const LISTENS = `command Mk { name: string }
      workflow W { o: Desk id  create(e: Ping) by e.o { send Mk { name: "x" } } }`;
    const found = async (body: string) =>
      validateLoomModel(await modelOf(body))
        .map((d) => d.code ?? "")
        .filter((c) => /gate-(unsatisfiable|refuses)$/.test(c));
    const CREATES = "create(name: string) { n := 0  open := true  lift(3) }";
    const MAKES = "commandHandler DoMk(c: Mk) { let x = Order.create(name: c.name) }";

    it("a seed row whose create always asks it", async () => {
      const seed = 'seed default { Order { name: "s" } }';
      expect(await found(`${ORDER(CREATES)}  ${seed}`)).toEqual(["loom.seed-gate-unsatisfiable"]);
    });
    it("a hint for a seed row whose create may ask it", async () => {
      const creates = 'create(name: string) { n := 0  open := true  if name != "o" { lift(3) } }';
      expect(await found(`${ORDER(creates)}  seed default { Order { name: "s" } }`)).toEqual([
        "loom.called-operation-gate-refuses",
      ]);
    });
    it("a listener whose command's create always asks it", async () => {
      expect(await found(`${EVENT}  ${ORDER(CREATES)}  ${LISTENS}  ${MAKES}`)).toEqual([
        "loom.reactor-gate-unsatisfiable",
      ]);
    });
    it("a hint where the call may happen", async () => {
      const maybe = `create(name: string) { n := 0  open := true }
        operation maybe(to: int) { if to > 5 { lift(to) } }`;
      const runs = "commandHandler DoMk(c: Mk) { let x = Order.create(name: c.name)  x.maybe(7) }";
      expect(await found(`${EVENT}  ${ORDER(maybe)}  ${LISTENS}  ${runs}`)).toEqual([
        "loom.called-operation-gate-refuses",
      ]);
    });
  });

  it("says where `can` does not know a called gate", async () => {
    const x = (body: string) => ORDER(`operation x(k: int) when open { ${body} }`);
    expect(await codes(x("if k > 1 { lift(k) }"))).toEqual([
      "loom.called-operation-gate-not-in-can",
    ]);
    expect(await codes(x("low(k)"))).toEqual(["loom.called-operation-gate-not-in-can"]);
    expect(await codes(x("lift(k)"))).toEqual([]);
  });

  it.each([
    "dotnet",
    "java",
    "python",
    "elixir",
  ])("a frozen backend refuses the call: %s", async (platform) => {
    expect(await codes(ORDER("operation x() { lift(1) }"), { platform })).toContain(
      "loom.target-frozen-unsupported",
    );
    expect(
      await codes(ORDER("operation x() { y() }  operation y() { n := 1 }"), { platform }),
    ).toEqual([]);
  });
});
