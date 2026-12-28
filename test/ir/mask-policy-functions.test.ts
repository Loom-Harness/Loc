// A policy function called on a masked value.  Lowering writes the function's
// body where it is called, with the arguments in it, so every mask rule sees
// what the call reads: nothing here knows of policy functions.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { joinedMembers, maskCovers } from "../../src/ir/plan/gathered-read.js";
import { echoedParams, readMasks } from "../../src/ir/plan/mask-points.js";
import { loweredProjectionQuery } from "../../src/ir/types/lowered.js";
import { wireMask } from "../../src/ir/util/mask-of.js";
import { responseWireFor } from "../../src/ir/util/response-wire.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

async function built(context: string, members = "") {
  const { model, errors } = await parseString(`system S {
  roles { hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    policy Over(amount: int): bool = amount > 100
    policy Told(amount: int): bool = currentUser.role == hr || Over(amount)
    policy Own(name: string): bool = name == currentUser.id
    policy Whole(p: P): bool = p.pay > 100
    aggregate Q has crud { name: string  boss: P id }
    aggregate P has crud {
      name: string
      pay: int mask unless currentUser.role == hr
      ${members}
    }
    error Low { why: bool }
    ${context}
  } }
  api A has routes(of: M)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080  auth: required  serves: A }
}`);
  expect(errors).toEqual([]);
  const loom = enrichLoomModel(lowerModel(model));
  const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
  const refused = validateLoomModel(loom)
    .filter((d) => d.severity === "error")
    .map((d) => d.code);
  return { ctx, refused, p: ctx.aggregates.find((a) => a.name === "P")! };
}

const answer = (call: string) =>
  `query H { p: P id }  queryHandler H(q: H): bool { let e = P.get(q.p)  return ${call} }`;

describe("a policy function on a masked value", () => {
  it.each([
    ["an answer", answer("Over(e.pay)")],
    ["an answer, through another policy function", answer("Told(e.pay)")],
    ["an answer, reading the field in its own body", answer("Whole(e)")],
    [
      "a declared error",
      `command H { p: P id }  commandHandler H(cmd: H): int or Low {
         let e = P.get(cmd.p)  if e.name == "" { fail Low { why: Over(e.pay) } }  return 1 }`,
    ],
  ])("is refused in %s", async (_, context) => {
    expect((await built(context)).refused).toEqual(["loom.mask-flow"]);
  });

  it.each([
    ["an answer", answer("Own(e.name)")],
    ["a projection's select", "projection R { a: bool  from P as p  select a = Own(p.name) }"],
  ])("is admitted in %s when it reads nothing masked", async (_, context) => {
    expect((await built(context)).refused).toEqual([]);
  });

  it("nulls a projection's `select`, and gates its `where`", async () => {
    const query = async (projection: string) => {
      const { ctx, refused } = await built(projection);
      expect(refused).toEqual([]);
      return ctx.projections[0]!.query!;
    };
    const selected = await query("projection R { a: bool  from P as p  select a = Over(p.pay) }");
    expect(selected.rowMasks?.map((m) => m.field)).toEqual(["a"]);
    const filtered = await query(
      "projection R { a: string  from P as p where Over(p.pay)  select a = p.name }",
    );
    expect(loweredProjectionQuery(filtered).requires).toBeDefined();
  });

  it("is refused in an operation's gate, unless it is `exposed(…)`", async () => {
    const op = (gate: string) => `operation go() requires ${gate} { name := name }`;
    expect((await built("", op("Over(this.pay)"))).refused).toEqual(["loom.mask-flow"]);
    expect((await built("", op("exposed(Over(this.pay))"))).refused).toEqual([]);
  });

  it("hides the value it compared from a refusal's `params`", async () => {
    const { p, refused } = await built("", "invariant rich: Over(this.pay)");
    expect(refused).toEqual([]);
    const rule = p.invariants.find((i) => i.message !== undefined)!;
    const params = echoedParams(rule, p);
    expect(params.map((x) => [x.name, x.seenWhen !== undefined])).toEqual([["pay", true]]);
  });

  it("hides a `derived` built on it, and a projection column read over a join", async () => {
    const { ctx, p } = await built(
      "projection R { a: bool?  from Q as q join P as p on q.boss  select a = Over(p.pay) }",
      "derived rich: bool = Over(this.pay)",
    );
    const rich = responseWireFor(ctx.payloads, p).find((f) => f.name === "rich")!;
    expect(wireMask(rich)).toBeDefined();
    const [read] = joinedMembers(ctx.projections[0]!, "p");
    expect(readMasks(p).some((m) => maskCovers(m, read!))).toBe(true);
  });

  it("gates a read whose criterion calls it", async () => {
    const read = (body: string) => `criterion K() of P = ${body}
      query H { }
      queryHandler H(q: H): P[] { let r = P.all(K())  return r }`;
    const gate = async (body: string) =>
      (await built(read(body))).ctx.queryHandlers!.find((h) => h.name === "H")!.statements[0]!.kind;
    expect(await gate("Over(this.pay)")).toBe("requires");
    expect(await gate("Own(this.name)")).not.toBe("requires");
  });
});
