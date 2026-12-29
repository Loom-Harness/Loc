// Where the `requires` of a called operation is judged (`src/ir/enrich/called-gates.ts`,
// docs/auth.md → "An operation that calls another").  That a refusal is a 403 and stores
// nothing is `test/fixtures/corpus/called-operation-gates.ddd`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { operationCallsIn } from "../../src/ir/plan/called-operations.js";
import type { AggregateIR, EnrichedLoomModel, OperationIR } from "../../src/ir/types/loom-ir.js";
import { operationGates } from "../../src/ir/util/op-gates.js";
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
  deployable api { platform: ${platform}  contexts: [C]  ${platform === "elixir" ? "design: coreComponents" : ""}  dataSources: [st]  port: 8080  auth: required  serves: none }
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
    ["a stamp", "stamp onUpdate { n := taken() }"],
  ])("refuses a call in %s", async (_, member) => {
    const found = validateLoomModel(
      await modelOf(ORDER(`private operation taken(): int { n := 2  return 3 }  ${member}`)),
    ).map((d) => d.code);
    expect(found).toContain("loom.operation-call-placement");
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
