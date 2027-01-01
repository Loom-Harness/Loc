// `loom.statement-in-lambda`: a lambda in a body of a context is one expression.  A block
// would be rendered as a comment, so its statements would never run.
// `loom.waiting-call-in-lambda`: that expression calls nothing that waits for an answer.
// That what is admitted compiles is the compile sweep's (`lambdaCells`).

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const refusals = async (members: string, order = ""): Promise<string[]> => {
  const { model, errors } = await parseString(`system S { subdomain D { context C has handlers {
    event Seen { n: int }
    aggregate Order is optimisticallyConcurrent { amounts: int[]  ${order} }
    ${members}
  } } }`);
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.statement-in-lambda")
    .map((d) => `${d.severity} ${d.source}`);
};

const EMIT = "let k = [1].map(n => { emit Seen { n: n }  return 1 })";

describe("loom.statement-in-lambda", () => {
  it.each([
    ["a reaction", `workflow t { on(e: Seen) { ${EMIT} } }`, "", "t"],
    [
      "a branch of a handler",
      `command Go { n: int }
      commandHandler Go(c: Go) { if c.n > 1 { ${EMIT} } }`,
      "",
      "Go",
    ],
    [
      "a domain service",
      "domainService Sums { operation all(): int { let k = [1].map(n => { return n }) return k.count } }",
      "",
      "Sums.all",
    ],
    ["an operation", "", `operation go() { ${EMIT} }`, "Order.go"],
    [
      "a derived field",
      "",
      "derived size: int = amounts.map(n => { return n }).count",
      "Order.size",
    ],
    [
      "a lambda in a lambda",
      "",
      "derived size: int = amounts.map(n => amounts.map(m => { return m }).count).count",
      "Order.size",
    ],
  ])("refuses a block in %s", async (_what, members, order, place) => {
    expect(await refusals(members, order)).toEqual([`error C/${place}`]);
  });

  it("admits an expression, and the loop the message names", async () => {
    expect(
      await refusals(
        "",
        `derived size: int = amounts.map(n => n + 1).count
         operation go() { for n in amounts { emit Seen { n: n } } }`,
      ),
    ).toEqual([]);
  });
});

describe("loom.waiting-call-in-lambda", () => {
  const waiting = async (handler: string, operation = ""): Promise<string[]> => {
    const { model, errors } = await parseString(`system S { subdomain D { context C has handlers {
      aggregate H is optimisticallyConcurrent { name: string  n: int }
      criterion Named(v: string) of H = name == v
      valueObject V { k: int }
      domainService Count {
        operation named(v: string): int { let r = H.all(Named(v)) return r.count }
        operation next(n: int): int { return n + 1 }
        operation pair(n: int): V { return V { k: n } }
        ${operation}
      }
      port Far { read ask(n: int): int  read asks(ns: int[]): int[] }
      command Go { name: string  ns: int[] }
      commandHandler Go(c: Go): int { let r = H.all(Named(c.name))  ${handler} }
    } } }`);
    expect(errors).toEqual([]);
    return validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.code === "loom.waiting-call-in-lambda")
      .map((d) => d.message);
  };

  it.each([
    ["a port call", "let z = r.map(x => Far.ask(n: x.n))  return 1", "`for x in … { … }`"],
    [
      "a port call that reads no element",
      "let z = r.map(x => Far.ask(n: 1))  return 1",
      "Bind the call with a `let`",
    ],
    [
      "a service that reads",
      "let z = r.map(x => Count.named(x.name))  return 1",
      "takes the whole list",
    ],
    [
      "a port call given a plain value of a list",
      "let z = c.ns.map(n => Far.ask(n: n))  return 1",
      "Give the port an operation that takes the whole list",
    ],
    ["one in the answer", "return r.map(x => Count.named(x.name)).count", "takes the whole list"],
    [
      "one in a lambda in a lambda",
      "let z = r.map(y => r.map(x => Far.ask(n: x.n)).count)  return 1",
      "the lambda `x => …`",
    ],
    [
      "one in a copy of a computed value",
      "let v = Count.pair(1) with { k: Far.ask(n: 1) }  return v.k",
      "the copy `… with { … }`",
    ],
  ])("refuses %s, once", async (_what, handler, said) => {
    expect(await waiting(handler)).toEqual([expect.stringContaining(said)]);
  });

  it.each([
    ["the service's own operation", "named(x.name)", "'named(…)'"],
    ["a read", "H.all(Named(x.name))", "'H.all(…)'"],
  ])("refuses %s in a service, once", async (_what, call, said) => {
    const two = `operation two(v: string): int { let r = H.all(Named(v)) let z = r.map(x => ${call}) return z.count }`;
    expect(await waiting("return 1", two)).toEqual([expect.stringContaining(said)]);
  });

  it("offers a loop only where the list holds rows", async () => {
    for (const list of ["c.ns", "r"]) {
      const [said] = await waiting(
        `let z = ${list}.map(x => Far.ask(n: ${list === "r" ? "x.n" : "x"}))  return 1`,
      );
      expect(said!.includes("`for x in")).toBe(list === "r");
    }
  });

  it("admits a service that computes, and each spelling the messages name", async () => {
    expect(
      await waiting(`let a = r.map(x => Count.next(x.n))
        let b = Far.ask(n: 1)  let k = r.where(x => x.n > b)
        let d = Far.asks(ns: r.map(x => x.n))
        for x in r { let e = Far.ask(n: x.n) }
        return 1`),
    ).toEqual([]);
  });
});
