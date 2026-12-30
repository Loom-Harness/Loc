// The visibility taint of a `mask unless` field (`src/ir/enrich/mask-members.ts`):
// every sink a masked value flows to inherits the mask or is refused.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { applyMaskWriteGates } from "../../src/ir/enrich/mask-gates.js";
import { carriesFieldMask, maskedReadPredicates } from "../../src/ir/enrich/mask-members.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { ExprIR } from "../../src/ir/types/loom-ir.js";
import { snapshotFields } from "../../src/ir/util/audit-history.js";
import { wireMask } from "../../src/ir/util/mask-of.js";
import { maskWritePresenceParam } from "../../src/ir/util/op-gates.js";
import { responseMaskPlan, responseWireFor } from "../../src/ir/util/response-wire.js";
import { walkExprDeep } from "../../src/ir/util/walk.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const sys = (members: string, extra = "") => `system S {
  roles { hr }
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    permissions { unmask }
    context C has handlers {
      aggregate P has crud {
        name: string
        salary: decimal mask unless currentUser.permissions.contains(permissions.unmask)
        ssn: string mask unless currentUser.role == hr
        ${members}
      }
      ${extra}
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080  auth: required  serves: none }
}
language Domain { term P { plural: Ps } }
`;

async function enriched(src: string) {
  const { model } = await parseString(src, { validate: false });
  const ir = enrichLoomModel(lowerModel(model));
  const ctx = ir.systems[0]!.subdomains[0]!.contexts[0]!;
  return { ir, ctx, agg: ctx.aggregates.find((a) => a.name === "P")! };
}

describe("visibility taint — read sinks", () => {
  it("a derived reading a masked field carries its mask on the wire", async () => {
    const { ctx, agg } = await enriched(sys(`derived d: string = name + " " + ssn`));
    const d = responseWireFor(ctx.payloads, agg).find((w) => w.name === "d")!;
    expect(wireMask(d)).toBeDefined();
  });

  it("a derived of a derived inherits transitively; two masks conjoin", async () => {
    const { agg } = await enriched(
      sys(`derived a: string = ssn + string(salary)
        derived b: string = a + name`),
    );
    const masks = maskedReadPredicates(agg);
    expect(masks.get("b")).toBeDefined();
    expect(masks.get("a")!.kind).toBe("binary");
    expect((masks.get("a") as { op: string }).op).toBe("&&");
  });

  // Each arm reads the masked field one way a value can flow through a call.
  it.each([
    ["its body", `function f(): string = ssn`, "f()"],
    ["a function it calls", `function g(): string = ssn  function f(): string = g()`, "f()"],
    ["an argument", `function f(v: string): string = v`, "f(ssn)"],
    ["a block body's let", `function f(): string { let v = ssn  return v }`, "f()"],
    [
      "a block body's branch",
      `function f(): string { if ssn == "" { return "none" } return "some" }`,
      "f()",
    ],
    ["a recursive body", `function f(n: int): string = n > 0 ? f(n - 1) : ssn`, "f(3)"],
  ])("a derived reading a masked field through a function carries its mask: %s", async (_w, fn, call) => {
    const { ctx, agg } = await enriched(sys(`${fn}  derived d: string = ${call}`));
    const d = responseWireFor(ctx.payloads, agg).find((w) => w.name === "d")!;
    expect(wireMask(d)).toBeDefined();
  });

  it("a function that reads nothing masked, or ignores a masked argument, masks nothing", async () => {
    const { agg } = await enriched(
      sys(`function up(v: string): string = v + "!"
        function fixed(v: string): string = "x"
        derived a: string = up(name)
        derived b: string = fixed(ssn)`),
    );
    expect([...maskedReadPredicates(agg).keys()].sort()).toEqual(["salary", "ssn"]);
  });

  it("a derived calling a contained part's function carries the part member's mask", async () => {
    const { agg } = await enriched(
      sys(`contains notes: Note[]
        entity Note {
          secret: bool mask unless currentUser.role == hr
          open: bool
          function hidden(): bool = secret
          function shown(): bool = open
        }
        derived anyHidden: bool = notes.any(n => n.hidden())
        derived anyShown: bool = notes.any(n => n.shown())`),
    );
    const masks = maskedReadPredicates(agg);
    expect(masks.get("anyHidden")).toBeDefined();
    expect(masks.get("anyShown")).toBeUndefined();
  });

  it("a part derived reading its own and another part's masked member is refused", async () => {
    const parts = (expr: string) => `contains notes: Note[]  contains slips: Slip[]
        entity Slip { net: int mask unless currentUser.role == hr }
        entity Note {
          contains slips: Slip[]
          own: int mask unless currentUser.permissions.contains(permissions.unmask)
          derived mixed: int = ${expr}
        }`;
    const codes = async (expr: string) =>
      validateLoomModel((await enriched(sys(parts(expr)))).ir).map((d) => d.code);
    expect(await codes("own + slips.sum(s => s.net)")).toContain("loom.field-mask-on-part");
    expect(await codes("own + 1")).not.toContain("loom.field-mask-on-part");
  });

  it("a mask-free derived carries no mask", async () => {
    const { ctx, agg } = await enriched(sys(`derived d: string = name`));
    expect(
      wireMask(responseWireFor(ctx.payloads, agg).find((w) => w.name === "d")!),
    ).toBeUndefined();
  });

  it("a handler read filtering on a masked field inherits the mask as a read gate", async () => {
    const { ctx } = await enriched(
      sys(
        "",
        `criterion BySsn(s: string) of P = this.ssn == s
      query GetBySsn { s: string }
      queryHandler GetBySsn(q: GetBySsn): P {
        if let p = P.find(BySsn(q.s)) { return p } else { notFound }
      }
      criterion ByName(n: string) of P = this.name == n
      query GetByName { n: string }
      queryHandler GetByName(q: GetByName): P {
        if let p = P.find(ByName(q.n)) { return p } else { notFound }
      }`,
      ),
    );
    const bySsn = ctx.queryHandlers!.find((h) => h.name === "GetBySsn")!;
    expect(bySsn.statements[0]).toMatchObject({ kind: "requires", readGateOf: "P" });
    const byName = ctx.queryHandlers!.find((h) => h.name === "GetByName")!;
    expect(byName.statements[0]!.kind).not.toBe("requires");
  });

  it("a workflow's command create reading through a masked predicate inherits the gate", async () => {
    const { ctx } = await enriched(
      sys(
        "",
        `criterion BySsn(s: string) of P = this.ssn == s
      workflow CheckSsn {
        create(s: string) {
          let p = P.find(BySsn(s))
        }
      }`,
      ),
    );
    const wf = ctx.workflows.find((w) => w.name === "CheckSsn")!;
    expect(wf.creates[0]!.statements[0]).toMatchObject({ kind: "requires", readGateOf: "P" });
    // The deprecated facade follows its create.
    expect(wf.statements[0]).toMatchObject({ kind: "requires", readGateOf: "P" });
  });

  it("a handler inherits the gate of a reading domain service it calls", async () => {
    const { ctx } = await enriched(
      sys(
        "",
        `criterion BySsn(s: string) of P = this.ssn == s
      domainService Lookup {
        operation known(s: string): bool { return P.find(BySsn(s)) != null }
      }
      query Known { s: string }
      queryHandler Known(q: Known): bool {
        let k = Lookup.known(q.s)
        return k
      }
      query Direct { s: string }
      queryHandler Direct(q: Direct): bool { return Lookup.known(q.s) }`,
      ),
    );
    const h = ctx.queryHandlers!.find((x) => x.name === "Known")!;
    expect(h.statements[0]).toMatchObject({ kind: "requires", readGateOf: "P" });
    const direct = ctx.queryHandlers!.find((x) => x.name === "Direct")!;
    expect(direct.statements[0]).toMatchObject({ kind: "requires", readGateOf: "P" });
  });

  it("a predicate over two masked fields requires both masks (AND)", async () => {
    const { ctx } = await enriched(
      sys(
        "",
        `criterion Both(s: string, n: decimal) of P = this.ssn == s and this.salary > n
      query GetBoth { s: string  n: decimal }
      queryHandler GetBoth(q: GetBoth): P {
        if let p = P.find(Both(q.s, q.n)) { return p } else { notFound }
      }`,
      ),
    );
    const h = ctx.queryHandlers!.find((x) => x.name === "GetBoth")!;
    const gates = h.statements.filter((s) => s.kind === "requires");
    expect(gates).toHaveLength(1);
    expect((gates[0] as { expr: ExprIR }).expr).toMatchObject({ kind: "binary", op: "&&" });
  });
});

describe("visibility taint — sort sinks", () => {
  const members = `criterion ByName(n: string) of P = this.name == n
      retrieval BySsnOrder(n: string) of P { where this.name == n, sort: [ssn] }
      response Hit { n: int }
      query Q { n: string }
      queryHandler Inline(q: Q): Hit { let xs = P.all(ByName(q.n), sort: [salary])  return Hit { n: xs.count } }
      queryHandler Named(q: Q): Hit { let xs = P.all(BySsnOrder(q.n))  return Hit { n: xs.count } }
      queryHandler Paged(q: Q): P paged { return P.all(BySsnOrder(q.n)) }
      queryHandler Open(q: Q): Hit { let xs = P.all(ByName(q.n), sort: [name])  return Hit { n: xs.count } }`;

  it("a read ordered by a masked field inherits the mask as a read gate", async () => {
    const { ctx } = await enriched(sys("", members));
    const gate = (name: string) => ctx.queryHandlers!.find((h) => h.name === name)!.statements[0]!;
    for (const name of ["Inline", "Named", "Paged"]) {
      expect(gate(name), name).toMatchObject({ kind: "requires", readGateOf: "P" });
    }
    expect(gate("Open").kind).not.toBe("requires");
  });
});

describe("visibility taint — write sinks", () => {
  it("the crud update gets a hoisted write gate per masked field", async () => {
    const { agg } = await enriched(sys(""));
    const update = agg.operations.find((o) => o.name === "update")!;
    const gates = update.statements.filter((s) => s.kind === "requires");
    expect(gates.map((g) => (g as { maskWriteOf?: string }).maskWriteOf)).toEqual([
      "salary",
      "ssn",
    ]);
  });

  const gatesOf = async (members: string, op: string) =>
    (await enriched(sys(members))).agg.operations
      .find((o) => o.name === op)!
      .statements.flatMap((s) => (s.kind === "requires" && s.maskWriteOf ? [s.maskWriteOf] : []));

  it("a caller's value handed to a private operation that writes it is gated on the caller", async () => {
    const inner = "private operation inner(v: string) { ssn := v }";
    expect(await gatesOf(`${inner} operation put(v: string) { inner(v) }`, "put")).toEqual(["ssn"]);
    expect(await gatesOf(`${inner} operation put(v: string) { inner(v) }`, "inner")).toEqual([]);
    expect(
      await gatesOf(
        `${inner} private operation mid(v: string) { inner(v) }
         operation put(v: string) { mid(v) }`,
        "put",
      ),
    ).toEqual(["ssn"]);
    expect(await gatesOf(`${inner} operation clear() { inner("") }`, "clear")).toEqual([]);
  });

  it("a create is not a write sink", async () => {
    const { agg } = await enriched(sys(""));
    for (const c of agg.creates ?? []) {
      expect(c.statements.some((s) => s.kind === "requires")).toBe(false);
    }
  });

  it("enrichment is idempotent", async () => {
    const { agg } = await enriched(sys(""));
    const again = applyMaskWriteGates(agg, {});
    const count = (a: typeof agg) =>
      a.operations.find((o) => o.name === "update")!.statements.length;
    expect(count(again)).toBe(count(agg));
  });

  // When a gate runs is not to be read off a status without a caller for each case; the
  // booted tier sends them (`test/system/rule-flow.test.ts`).
  it("the gate of a partial update waits for the field only where `patch(…)` alone writes it", async () => {
    const ifSent = async (rest: string, members = "") => {
      const { agg } = await enriched(`system S {
  roles { hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate P {
      name: string  total: int mask unless currentUser.role == hr
      create(name: string) { total := 1 }
      private operation settle() { total := 7 }
      operation update(name: string, total: int) { patch(name, total)  ${rest} }
      ${members}
    }
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080  auth: required  serves: none }
}
language Domain { term P { plural: Ps } }`);
      const update = agg.operations.find((o) => o.name === "update")!;
      return update.statements.flatMap((s) =>
        s.kind === "requires" && s.maskWriteOf === "total"
          ? [maskWritePresenceParam(update, s)]
          : [],
      );
    };
    expect(await ifSent("")).toEqual(["total"]);
    expect(await ifSent("name := name")).toEqual(["total"]);
    expect(await ifSent("total := 7")).toEqual([undefined]);
    expect(await ifSent('if name == "" { total := 7 }')).toEqual([undefined]);
    expect(await ifSent("settle()")).toEqual([undefined]);
    expect(await ifSent("", "stamp onUpdate { total := 7 }")).toEqual([undefined]);
    expect(await ifSent("", "stamp onCreate { total := 7 }")).toEqual(["total"]);
  });

  // Refused models: nothing is generated that a booted tier could ask.
  it("what a partial update leaves out is as hidden for the caller of a block for another principal", async () => {
    const HR = "currentUser.role == hr";
    const sys = (body: string, call: string) => `system S {
  roles { hr }
  user { id: string  role: string }
  user Bot { role: hr }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate P {
      name: int  total: int mask unless ${HR}
      create(name: int) { total := 1 }
      operation update(name: int, total: int) requires ${HR} { patch(name, total)  ${body} }
    }
    command Edit { p: P id  name: int  total: int }
    commandHandler Edit(c: Edit) { let p = P.get(c.p)  ${call} }
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080  auth: required  serves: none }
}
language Domain { term P { plural: Ps } }`;
    const rule = "precondition total > name";
    const block = "with currentUser = Bot { p.update(c) }";
    expect(await errorCodes(sys(rule, "p.update(c)"))).toEqual([]);
    expect(await errorCodes(sys("", block))).toEqual([]);
    expect(await errorCodes(sys(rule, block))).toEqual(["loom.mask-flow"]);
    // With no gate: refused where a caller asks, and where it is left for others.  The
    // `params` of a rule with a name are answered by the operation and by its own handler.
    const alone = (body: string) =>
      errorCodes(sys(body, "").replace(`requires ${HR} { patch`, "{ patch"));
    const flow = "loom.mask-flow";
    expect(await alone("")).toEqual([]);
    expect(await alone(rule)).toEqual([flow]);
    expect(await alone("precondition high: total > name")).toEqual([flow, flow, flow]);
    expect(await alone("name := total")).toEqual([flow]);
    // No gate stands for whoever reads the clear field later.
    expect(await errorCodes(sys("name := total", "p.update(c)"))).toEqual(["loom.mask-flow"]);
  });

  it("the write gate is the mask predicate alone — no comparison with the stored value", async () => {
    const { agg } = await enriched(sys(""));
    const update = agg.operations.find((o) => o.name === "update")!;
    const ssnGate = update.statements.find(
      (s) => s.kind === "requires" && s.maskWriteOf === "ssn",
    )!;
    // `currentUser.role == "hr"` — a value-dependent gate would read the param.
    let readsParam = false;
    walkExprDeep((ssnGate as { expr: ExprIR }).expr, (n) => {
      if (n.kind === "ref" && (n.refKind === "param" || n.refKind === "this-prop"))
        readsParam = true;
    });
    expect(readsParam).toBe(false);
  });

  it("a write through a body-local is gated on the mask too", async () => {
    const { agg } = await enriched(
      sys(`operation setSsn(s: string) {
          let v = s.trim()
          ssn := v
        }`),
    );
    const op = agg.operations.find((o) => o.name === "setSsn")!;
    expect(op.statements[0]).toMatchObject({ kind: "requires", maskWriteOf: "ssn" });
  });

  it("a write from a constant is the author's, not the caller's — no gate", async () => {
    const { agg } = await enriched(sys(`operation clearSsn() { ssn := "" }`));
    const op = agg.operations.find((o) => o.name === "clearSsn")!;
    expect(op.statements.some((s) => s.kind === "requires")).toBe(false);
  });

  it("a mask write gate is not the operation's exposure gate under denyByDefault", async () => {
    const src = sys(`operation setSsn(s: string) { ssn := s }`).replace(
      "enforcement: opt",
      "enforcement: denyByDefault",
    );
    const { ir } = await enriched(src);
    const diags = validateLoomModel(ir).filter(
      (d) => d.code === "loom.default-deny-ungated" && d.source?.includes("setSsn"),
    );
    expect(diags.length).toBeGreaterThan(0);
  });
});

const sinkSys = (aggBody: string, ctxExtra = "") => `system S {
  roles { hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate P has crud {
      name: string
      ssn: string mask unless currentUser.role == hr
      ${aggBody}
    }
    ${ctxExtra}
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080  auth: required  serves: none }
}
language Domain { term P { plural: Ps } }
`;

async function errorCodes(src: string): Promise<string[]> {
  const { ir } = await enriched(src);
  return validateLoomModel(ir)
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

async function codes(src: string): Promise<string[]> {
  const { ir } = await enriched(src);
  return validateLoomModel(ir).map((d) => d.code ?? "");
}

describe("visibility taint — log, event and uniqueness sinks", () => {
  it("the synthesized `inspect` (toString / log text) redacts a masked field", async () => {
    const { agg } = await enriched(sinkSys(""));
    const inspect = agg.derived.find((d) => d.name === "inspect")!;
    const reads = new Set<string>();
    walkExprDeep(inspect.expr, (n) => {
      if (n.kind === "ref" && n.refKind === "this-prop") reads.add(n.name);
    });
    expect(reads.has("name")).toBe(true);
    expect(reads.has("ssn")).toBe(false);
  });

  it("an event carrying a masked value on a channel is refused", async () => {
    const leak = await codes(
      sinkSys(
        "operation ping() { emit Pinged { p: id, ssn: ssn } }",
        "event Pinged { p: P id  ssn: string }\n    channel Out { carries: Pinged  retention: ephemeral }",
      ),
    );
    expect(leak).toContain("loom.mask-flow");
    const clean = await codes(
      sinkSys(
        "operation ping() { emit Pinged { p: id, ssn: name } }",
        "event Pinged { p: P id  ssn: string }\n    channel Out { carries: Pinged  retention: ephemeral }",
      ),
    );
    expect(clean).not.toContain("loom.mask-flow");
  });

  it("an event's own masked field on a broker-bound channel is refused; `exposed(…)` in its `emit` accepts it", async () => {
    const sys = (bound: boolean, value = "ssn") => `
system S {
  roles { hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate P has crud {
      name: string
      operation ping(ssn: string) { emit Pinged { p: id, ssn: ${value} } }
    }
    event Pinged { p: P id  ssn: string mask unless currentUser.role == hr }
    channel Out { carries: Pinged  delivery: queue  retention: work }
  } }
  api A has routes(of: M)
  storage pg { type: postgres }
  storage bus { type: kafka }
  resource st { for: C, kind: state, use: pg }
  ${bound ? "channelSource outBus { for: Out, use: bus }" : ""}
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A ${bound ? "channels: [outBus]" : ""} port: 8080 auth: required }
}
language Domain { term P { plural: Ps } }
`;
    expect(await errorCodes(sys(true))).toContain("loom.field-mask-event-broker");
    expect(await codes(sys(false))).not.toContain("loom.field-mask-event-broker");
    const opted = await codes(sys(true, "exposed(ssn)"));
    expect(opted).not.toContain("loom.field-mask-event-broker");
    expect(opted).toContain("loom.mask-exposed");
    // The same mark with no broker to accept it for waives nothing.
    expect(await codes(sys(false, "exposed(ssn)"))).toContain("loom.mask-exposed-nothing");
  });

  it("a unique key over a masked field is refused unless the create requires the mask", async () => {
    expect(await codes(sinkSys("unique (ssn)"))).toContain("loom.field-mask-unique-oracle");
    const gated = sinkSys("unique (ssn)").replace(
      "aggregate P has crud {",
      "aggregate P has crud(updateOnly: true) {\n      create(name: string, ssn: string) requires currentUser.role == hr { name := name  ssn := ssn }",
    );
    // The update writes the member too, and its gate comes with it.
    expect(await codes(gated)).not.toContain("loom.field-mask-unique-oracle");
    // One that leaves the masked member out still meets the key.
    expect(await codes(gated.replace("unique (ssn)", "unique (name, ssn)"))).toContain(
      "loom.field-mask-unique-oracle",
    );
  });

  it("an operation that brings a deleted row back meets the key again", async () => {
    const sys = (gate: string) =>
      sinkSys(`unique (ssn)\n      operation reopen() ${gate} { isDeleted := false }`).replace(
        "aggregate P has crud {",
        "aggregate P is softDeletable has crud(updateOnly: true) {\n      create(name: string, ssn: string) requires currentUser.role == hr { name := name  ssn := ssn }",
      );
    const code = "loom.field-mask-unique-oracle";
    expect(await codes(sys(""))).toContain(code);
    expect(await codes(sys("requires currentUser.role == hr"))).not.toContain(code);
  });

  // A `unique` rule refuses the model, so nothing is generated to send a request to.
  describe("whose right a write of a key's member counts for", () => {
    const code = "loom.field-mask-unique-oracle";
    const HR = "currentUser.role == hr";
    const sys = (move: string, handler = "") =>
      sinkSys(`unique (name, ssn)\n      operation move(v: string) ${move}`)
        .replace(
          "aggregate P has crud {",
          `${handler}\n    aggregate P {
      create(name: string, ssn: string) requires ${HR} { }`,
        )
        .replace("auth {", "user Bot { role: hr }\n  auth {");
    const gated = `requires ${HR} { name := v }`;
    const go = (body: string, gate = "") =>
      `command Go { p: P id  v: string }
    commandHandler Go(c: Go) ${gate} { ${body} }`;

    it.each([
      ["a branch on the mask", `{ if ${HR} { name := v } }`],
      ["a gate", gated],
      ["another member outside the key", "{ let k = v }"],
    ])("%s admits it", async (_, move) => {
      expect(await errorCodes(sys(move))).toEqual([]);
    });

    it.each([
      ["the other branch", `{ if ${HR} { name := v } else { name := "x" } }`],
      ["a branch on something else", '{ if v == "x" { name := v } }'],
      ["a write after the branch", `{ if ${HR} { name := v }  name := "x" }`],
    ])("%s does not", async (_, move) => {
      expect(await codes(sys(move))).toContain(code);
    });

    const block = (body: string) => `with currentUser = Bot { ${body} }`;
    it.each([
      ["a call", go(`let p = P.get(c.p)  ${block("p.move(c.v)")}`)],
      ["a create", go(block("let p = P.create(name: c.v, ssn: c.v)"))],
    ])("a block for another principal does not admit its caller: %s", async (_, handler) => {
      expect(await errorCodes(sys(gated, handler))).toEqual([code]);
      const own = handler.replace("(c: Go)", `(c: Go) requires ${HR}`);
      expect(await errorCodes(sys(gated, own))).toEqual([]);
    });

    it("nor a workflow's, where it sends the command that calls it", async () => {
      const inner = go("let p = P.get(c.p)  p.move(c.v)");
      const flow = (body: string) =>
        `${inner}\n    workflow Out { create(p: P id, v: string) { ${body} } }`;
      const send = "send Go { p: p, v: v }";
      expect(await errorCodes(sys(gated, flow(send)))).toEqual([]);
      expect(await errorCodes(sys(gated, flow(block(send))))).toEqual([code]);
    });
  });
});

// A contained part's `mask unless` field: the same taint, keyed `<Part>.<field>`
// on the aggregate it belongs to.
const partSys = (partBody: string, aggBody = "", ctxExtra = "") => `system S {
  roles { agent }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate T has crud {
      subject: string
      contains comments: Comment[]
      entity Comment {
        body: string
        internal: bool mask unless currentUser.role == agent
        ${partBody}
      }
      ${aggBody}
    }
    ${ctxExtra}
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080  auth: required  serves: none }
}
language Domain { term T { plural: Ts } term Comment { plural: Comments } }
`;

async function partEnriched(src: string) {
  const { ir, ctx } = await enriched(src);
  return { ir, ctx, agg: ctx.aggregates.find((a) => a.name === "T")! };
}

describe("visibility taint — a masked state field and its event log", () => {
  const sys = (value: string, body = `balance := ${value}`) => `
system S {
  user { id: string  permissions: string[] }
  subdomain M {
    permissions { audit }
    context C has handlers {
      event Deposited { account: Account id, amount: int }
      aggregate Account persistedAs: eventLog {
        balance: int mask unless currentUser.permissions.contains(permissions.audit)
        contains last: Entry?
        entity Entry { note: string  sum: int mask unless currentUser.permissions.contains(permissions.audit) }
        create open(amount: int) { emit Deposited { account: id, amount: amount } }
        apply(e: Deposited) { ${body} }
      }
    }
  }
  api A has routes(of: M)
  storage pg { type: postgres }
  resource log { for: C, kind: eventLog, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [log], serves: A, port: 4000 }
}`;

  it("a masked state field folded from a clear event field is refused unless `exposed(…)`", async () => {
    expect(await errorCodes(sys("e.amount"))).toContain("loom.mask-flow");
    const opted = await codes(sys("exposed(e.amount)"));
    expect(opted).not.toContain("loom.mask-flow");
    expect(opted).toContain("loom.mask-exposed");
  });

  it.each([
    ["built", (v: string) => `last := Entry { note: "n", sum: ${v} }`],
    ["changed in place", (v: string) => `if last != null { last.sum := ${v} }`],
  ])("so is a masked field of a part %s", async (_, body) => {
    expect(await errorCodes(sys("", body("e.amount")))).toContain("loom.mask-flow");
    expect(await errorCodes(sys("", body("exposed(e.amount)")))).not.toContain("loom.mask-flow");
    expect(await errorCodes(sys("", body("1")))).not.toContain("loom.mask-flow");
  });
});

describe("visibility taint — result sinks", () => {
  const leaks = async (members: string) => {
    const { ir } = await enriched(
      sys(
        `secret: int? mask unless currentUser.role == hr
        derived twice: int? = secret
        operation peek(): int? { return secret }`,
        members,
      ),
    );
    return validateLoomModel(ir)
      .filter((d) => d.code === "loom.mask-flow")
      .map((d) => d.source);
  };
  const handler = (returns: string, body: string, header = "") => `query Q { p: P id }
      queryHandler H(q: Q): ${returns} ${header} { let p = P.get(q.p)  ${body} }`;

  it("a copied value is refused: in a record, through a `let`, through a derived", async () => {
    for (const body of [
      "return View { v: p.secret }",
      "let v = p.secret  return View { v: v }",
      "return View { v: p.twice }",
    ]) {
      expect(await leaks(`payload View { v: int? }\n${handler("View", body)}`), body).toContain(
        "C/H",
      );
    }
    expect(await leaks(handler("int?", "return p.secret"))).toContain("C/H");
  });

  it("an operation that answers its own masked field is refused", async () => {
    expect(await leaks("")).toContain("C/P.peek");
  });

  it("allows the aggregate's response, an unmasked member, a gated caller and `exposed(…)`", async () => {
    expect(await leaks(handler("PResponse", "return p"))).not.toContain("C/H");
    expect(await leaks(handler("string", "return p.name"))).not.toContain("C/H");
    expect(
      await leaks(handler("int?", "return p.secret", "requires currentUser.role == hr")),
    ).not.toContain("C/H");
    expect(await leaks(handler("int?", "return exposed(p.secret)"))).not.toContain("C/H");
  });
});

describe("visibility taint — contained part fields", () => {
  it("the part's wire carries the mask, and a part derived reading it inherits it", async () => {
    const { ctx, agg } = await partEnriched(
      partSys(`derived label: string = body + string(internal)`),
    );
    const part = agg.parts.find((p) => p.name === "Comment")!;
    const wire = responseWireFor(ctx.payloads, part);
    expect(wireMask(wire.find((w) => w.name === "internal")!)).toBeDefined();
    expect(wireMask(wire.find((w) => w.name === "label")!)).toBeDefined();
    expect(wireMask(wire.find((w) => w.name === "body")!)).toBeUndefined();
    // The root's redaction plan reaches the part through its containment.
    const plan = responseMaskPlan(ctx.payloads, agg, agg.parts)!;
    expect(plan.fields).toEqual([]);
    expect(
      plan.nested.map((n) => [n.name, n.collection, n.plan.fields.map((f) => f.name)]),
    ).toEqual([["comments", true, ["internal", "label"]]]);
    expect(carriesFieldMask(agg)).toBe(true);
  });

  it("a root derived reading a part's masked member inherits its mask", async () => {
    const { agg } = await partEnriched(
      partSys("", `derived internalCount: int = comments.where(c => c.internal).count`),
    );
    expect(maskedReadPredicates(agg).get("internalCount")).toBeDefined();
  });

  it("a write into a part's masked field through a part-typed let is gated", async () => {
    const { agg } = await partEnriched(
      partSys(
        "",
        `operation flag(v: bool) {
          let c = comments.first()
          c.internal := v
        }`,
      ),
    );
    const op = agg.operations.find((o) => o.name === "flag")!;
    expect(op.statements[0]).toMatchObject({ kind: "requires", maskWriteOf: "Comment.internal" });
  });

  it("a criterion filtering on a part's masked member gates the read", async () => {
    const { ctx } = await partEnriched(
      partSys(
        "",
        "",
        `criterion HasInternal() of T = this.comments.any(c => c.internal)
      query Flagged { }
      queryHandler Flagged(q: Flagged): T {
        if let t = T.find(HasInternal()) { return t } else { notFound }
      }`,
      ),
    );
    const h = ctx.queryHandlers!.find((x) => x.name === "Flagged")!;
    expect(h.statements[0]).toMatchObject({ kind: "requires", readGateOf: "T" });
  });

  it("the containment's member in a snapshot carries the part's mask", async () => {
    const { ctx, agg } = await partEnriched(partSys(""));
    const reviews = snapshotFields(ctx.payloads, agg).find((w) => w.name === "comments")!;
    expect(wireMask(reviews)).toBeDefined();
  });

  it("a part mask must read only currentUser", async () => {
    const src = partSys("").replace(
      `internal: bool mask unless currentUser.role == agent`,
      `internal: bool mask unless body == "x"`,
    );
    expect(await codes(src)).toContain("loom.field-mask-not-current-user");
  });

  it("a part derived reading a NESTED part's masked member is refused", async () => {
    const src = partSys(`contains notes: Note[]
        derived anySecret: bool = notes.any(n => n.secret)`).replace(
      "entity Comment {",
      `entity Note { text: string  secret: bool mask unless currentUser.role == agent }
      entity Comment {`,
    );
    expect(await codes(src)).toContain("loom.field-mask-on-part");
    expect(await codes(partSys(`derived b: string = body`))).not.toContain(
      "loom.field-mask-on-part",
    );
  });

  it("a value-object field mask is refused at the AST layer", async () => {
    const src = partSys(
      "",
      "",
      `valueObject Addr { city: string mask unless currentUser.role == agent }`,
    );
    const { diagnostics } = await parseString(src);
    expect(diagnostics.map((d) => d.code)).toContain("loom.field-mask-on-value-object");
  });
});
