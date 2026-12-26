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
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080  auth: required  serves: none }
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

  it("the caller carries the gate, not the private operation it calls", async () => {
    const agg = "private operation inner(x: int) { pay := x }  operation set(x: int) { inner(x) }";
    expect(await writeGates("inner", { agg })).toEqual([]);
  });

  it("an existing part's masked field is gated under the part's name", async () => {
    const agg = "contains main: Line  operation set(x: int) { main.cost := x }";
    expect(await writeGates("set", { agg })).toEqual(["Line.cost"]);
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
const BY_PAY = "criterion Held(m: int) of Q = exists P as p where p.id == this.boss && p.pay > m";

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
      `${RICH}  criterion Both(m: int) of P = Rich(m) && this.name != ""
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
       criterion Held() of Q = exists P as p where p.id == this.boss && p.name != ""
       query H { }
       queryHandler H(q: H): Q[] { let r = Q.all(Held())  return r }`,
    ],
  ])("%s is not", async (_, ctx) => {
    expect(await gated({ ctx })).toBe(false);
  });

  it("an `exists` runs the filter of the aggregate it reads", async () => {
    const ctx = `aggregate Q has crud { name: string  boss: P id }
      criterion Held() of Q = exists P as p where p.id == this.boss
      query H { }
      queryHandler H(q: H): Q[] { let r = Q.all(Held())  return r }`;
    expect(await gated({ ctx, agg: "filter this.pay > 10" })).toBe(true);
    expect(await gated({ ctx, agg: "filter this.draft > 10" })).toBe(false);
  });

  it("an `exists` over another context's aggregate is gated too", async () => {
    const ctx = `aggregate Q has crud { name: string }
      criterion Held(m: int) of Q = exists Far as f where f.name == this.name && f.pay > m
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
    ["a negated one", `operation set(guess: int) requires !(${HELD}) { key := guess }`],
    [
      "an operation's `when`",
      "operation set() when exists P as p where p.pay == this.key { key := 0 }",
    ],
    [
      "one nested in another",
      `operation set(guess: int) requires exists Q as q where exists P as p where p.name == q.label && p.pay == guess { key := 0 }`,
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
      `operation set(guess: int) requires currentUser.role == hr && ${HELD} { key := guess }`,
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
  // `Far` of `D` is the one an `exists` in `C` reads: the first declared.
  const far = (name: string, mask: string) =>
    `context ${name} has handlers { aggregate Far has crud { name: string  pay: int${mask} } }`;
  const beside = `${far("D", " mask unless currentUser.role == hr")} ${far("E", "")}`;

  it("gates a read by the one its `exists` reads", async () => {
    const ctx = `aggregate Q has crud { name: string }
      criterion Held(m: int) of Q = exists Far as f where f.name == this.name && f.pay == m
      query H { m: int }
      queryHandler H(q: H): Q[] { let r = Q.all(Held(q.m))  return r }`;
    expect(await gated({ ctx, beside })).toBe(true);
  });

  it("gates an operation by the one its `requires` looks up", async () => {
    const ctx = `aggregate Q { label: string
      operation set(guess: int) requires exists Far as f where f.pay == guess { label := "x" } }`;
    const q = (await contextOf({ ctx, beside })).aggregates.find((a) => a.name === "Q")!;
    expect(q.operations[0]!.statements[0]).toMatchObject({ kind: "requires", maskLookup: true });
  });
});
