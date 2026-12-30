// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md) for every kind of body a request runs
// through, a shape of `test/support/rule-flow/request-shapes.mjs` each: a refused model emits
// nothing and a gated request is refused before it runs, so no booted tier can say which of
// the two an author gets.  `test/system/rule-flow.test.ts` sends what is let through.

import { describe, expect, it } from "vitest";
import { loadMigratableSource } from "../../src/api/evolve.js";
import type { StmtIR, WorkflowStmtIR } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { requestShapes } from "../support/rule-flow/request-shapes.mjs";
import { requestModel } from "../support/rule-flow/requests.mjs";

const gatesIn = (unit: string, statements: readonly (StmtIR | WorkflowStmtIR)[]): string[] =>
  statements.flatMap((s) =>
    s.kind === "requires" && s.maskWriteOf
      ? [`${unit}<${s.maskWriteOf}${"maskWriteIfSent" in s ? "?" : ""}`]
      : [],
  );

async function verdict(source: string): Promise<string | string[]> {
  const loaded = await loadMigratableSource(source);
  if ("error" in loaded) {
    const codes = new Set(loaded.error.filter((d) => d.severity === "error").map((d) => d.code));
    const rules = ["loom.mask-flow", "loom.field-mask-unique-oracle"];
    return [...codes].every((c) => rules.includes(c)) ? "refused" : [...codes].join();
  }
  const ctx = loaded.loom.systems[0]!.subdomains[0]!.contexts[0]!;
  const gates = [
    // These write their parameter into the field, in every shape.
    ...ctx.aggregates.flatMap((a) =>
      a.operations
        .filter((o) => o.name !== "setPay" && o.name !== "setBoss" && o.name !== "tie")
        .flatMap((o) => gatesIn(`${a.name}.${o.name}`, o.statements)),
    ),
    ...ctx.commandHandlers.flatMap((h) => gatesIn(h.name, h.statements)),
    ...ctx.workflows.flatMap((w) => w.creates.flatMap((c) => gatesIn(w.name, c.statements))),
  ];
  return gates.length > 0 ? gates : "open";
}

describe("field rules follow a request through every body it runs", () => {
  for (const shape of requestShapes()) {
    it(`${shape.name}: ${shape.verdict}`, async () => {
      expect(await verdict(requestModel([shape]))).toEqual(shape.verdict);
    });
  }

  it("a block for another principal: that principal passes the gate", async () => {
    const [shape] = requestShapes().filter((s) => s.name === "two commands of a workflow");
    const source = requestModel([shape!])
      .replace("auth { provider", "user Bot { role: hr }\n  auth { provider")
      .replace(
        /(send Go\d+x \{[^}]*\}\s*send Copy\d+x \{[^}]*\})/,
        "with currentUser = Bot { $1 }",
      );
    const loaded = await loadMigratableSource(source);
    if ("error" in loaded) throw new Error(JSON.stringify(loaded.error));
    const [flow] = loaded.loom.systems[0]!.subdomains[0]!.contexts[0]!.workflows;
    const statements = flow!.creates[0]!.statements;
    expect(gatesIn("", statements)).toEqual([]);
    const block = statements.find((s) => s.kind === "with-user")!;
    expect(gatesIn("", block.body)).toEqual([`<Row${shape!.i}x.paz`]);
  });

  /** The verdict on a handler with the body `go`, and the fields each `exposed(…)` in it is
   *  warned about. */
  const chosen = async (go: string) => {
    const [shape] = requestShapes().filter((s) => s.name === "a constant a handler writes");
    const at = `${shape!.i}x`;
    const source = requestModel([shape!]).replace(
      `let e = Row${at}.get(cmd.row)\ne.hi()`,
      `let e = Row${at}.get(cmd.row)\n${go.replaceAll("@", at)}`,
    );
    const loaded = await loadMigratableSource(source);
    const found = "error" in loaded ? loaded.error : validateLoomModel(loaded.loom);
    const said = found.filter((d) => d.code?.startsWith("loom.mask-exposed"));
    return { verdict: await verdict(source), said: said.map((d) => `${d.code} ${d.message}`) };
  };

  it.each([
    ["a choice between constants", "if exposed(cmd.q > 4) { e.hi() } else { e.lo() }", "pay"],
    [
      "a choice copied later",
      "if exposed(cmd.q > 4) { e.setN(1) } else { e.setN(2) }  e.copyN()",
      "paz",
    ],
  ])("`exposed(…)` accepts %s", async (_, go, field) => {
    const { verdict: got, said } = await chosen(go);
    expect(got).toBe("open");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(new RegExp(`^loom.mask-exposed \\S.*'Row\\d+x\\.${field}'`));
  });

  it.each([
    ["a value", "e.setN(exposed(cmd.q))  e.copyN()"],
    ["a value in a branch it accepts", "if exposed(cmd.q > 4) { e.setN(cmd.s) }  e.copyN()"],
    ["another choice", "if exposed(cmd.q > 4) and cmd.s > 4 { e.hi() }"],
    ["a choice that writes nothing hidden", "if exposed(cmd.q > 4) { e.setN(1) }"],
    ["a choice by a `let`", "let k = cmd.q > 4  if exposed(k) { e.hi() }"],
    ["a choice by the row's own field", "if exposed(e.n > cmd.q) { e.hi() }"],
  ])("`exposed(…)` does not accept %s", async (_, go) => {
    expect((await chosen(go)).verdict).toBe("loom.mask-exposed-nothing");
  });

  it("a comparison with the hidden value accepts the comparison, not the choice", async () => {
    const { verdict: got } = await chosen("if exposed(e.pay > cmd.q) { e.hi() }");
    expect(got).toEqual([expect.stringMatching(/^Go\d+x<Row\d+x\.pay$/)]);
  });

  // A query answers what the request wrote before it, whichever way the read is written.
  const HR = "currentUser.role == hr";
  const readsBack = (around: string, read: { query: string } | { command: string }) => `system X {
    roles { hr staff }  user { id: guid  role: string }  auth { provider: keycloak  enforcement: opt }
    subdomain D { context C has handlers {
      event Told { emp: Emp id  k: int }
      aggregate Emp is optimisticallyConcurrent {
        name: string  n: int  m: int  pay: int mask unless ${HR}
        create(name: string, n: int, m: int, pay: int) requires ${HR} { }
        operation setN(k: int) { n := k  emit Told { emp: id, k: k } }
        operation hi() { pay := 9 }
      }
      criterion Named(s: string) of Emp = name == s
      criterion Big() of Emp = n > 5
      ${around}
      command SetN { emp: Emp id  k: int }
      commandHandler SetN(c: SetN) { let e = Emp.get(c.emp)  e.setN(c.k) }
      command Hi { emp: Emp id }
      commandHandler Hi(c: Hi) { let e = Emp.get(c.emp)  e.hi() }
      ${
        "query" in read
          ? `query Ask { t: int }  queryHandler Ask(q: Ask): int { ${read.query} }`
          : `command Do { t: int }  commandHandler Do(c: Do) { ${read.command} }`
      }
      workflow Flow { create(emp: Emp id, k: int) {
        send SetN { emp: emp, k: k }
        ${"query" in read ? "let a = send Ask { t: 1 }  if a > 5 { send Hi { emp: emp } }" : "send Do { t: 1 }"}
      } }
    } }
    storage pg { type: postgres }
    resource st { for: C, kind: state, use: pg }
    deployable d {
      platform: node  contexts: [C]  dataSources: [st]  serves: none  port: 4000  auth: required
    }
  }`;
  const first = (sort: string) =>
    `for w in Emp.all(Named("a"), sort: [${sort} desc], page: { offset: 0, limit: 1 }) { w.hi() }`;
  const counted = (where: string) => `projection Rich { c: int  from ${where} select c = count() }`;
  const fold = "projection F key: emp { emp: Emp id  k: int  on(e: Told) { k := e.k } }";
  const rich = { query: "let p = Rich.get()  return p.c" };

  it.each([
    [
      "a sum of the field",
      "",
      { query: 'let es = Emp.all(Named("a"))  return es.sum(x => x.n)' },
      true,
    ],
    [
      "a sum of another field",
      "",
      { query: 'let es = Emp.all(Named("a"))  return es.sum(x => x.m)' },
      false,
    ],
    ["a count", "", { query: "let es = Emp.all(Big())  return es.count" }, true],
    ["a projection's `where`", counted("Emp as r where r.n > 5"), rich, true],
    ["a projection's `where` on another field", counted("Emp as r where r.m > 5"), rich, false],
    [
      "a projection's sum",
      "projection Rich { c: int  from Emp as r select c = sum(r.n) }",
      rich,
      true,
    ],
    ["a projection over a fold", `${fold} ${counted("F as r where r.k > 5")}`, rich, true],
    [
      "a retrieval",
      "retrieval Top() of Emp { where n > 5  sort: [m desc] }",
      { command: "for w in Emp.all(Top()) { w.hi() }" },
      true,
    ],
    ["a sort", "", { command: first("n") }, true],
    ["a sort by another field", "", { command: first("m") }, false],
    [
      "a service that reads",
      "domainService Svc { operation many(): int { let es = Emp.all(Big())  return es.count } }",
      { command: 'for w in Emp.all(Named("a")) { if Svc.many() > 1 { w.hi() } }' },
      true,
    ],
  ])("what %s answers after the request wrote", async (_, around, read, gated) => {
    const loaded = await loadMigratableSource(readsBack(around, read));
    if ("error" in loaded) throw new Error(JSON.stringify(loaded.error));
    const [flow] = loaded.loom.systems[0]!.subdomains[0]!.contexts[0]!.workflows;
    expect(gatesIn("Flow", flow!.creates[0]!.statements)).toEqual(gated ? ["Flow<Emp.pay"] : []);
  });

  // The handler a workflow sends to may stand in another context, under that context's names.
  const acrossContexts = (sends: string) => `system X {
    roles { hr staff }  user { id: guid  role: string }  auth { provider: keycloak  enforcement: opt }
    subdomain D {
      context C has handlers {
        aggregate Emp is optimisticallyConcurrent {
          n: int  pay: int mask unless currentUser.role == hr
          create(n: int, pay: int) { }
          operation setN(k: int) { n := k }
          operation copy() { pay := n }
        }
        published command SetN { emp: Emp id  k: int }
        published command Copy { emp: Emp id }
        commandHandler SetN(c: SetN) { let e = Emp.get(c.emp)  e.setN(c.k) }
        commandHandler Copy(c: Copy) { let e = Emp.get(c.emp)  e.copy() }
      }
      context F has handlers { workflow Flow { create(emp: C.Emp id, k: int) { ${sends} } } }
    }
    storage pg { type: postgres }
    resource st { for: C, kind: state, use: pg }
    resource sf { for: F, kind: state, use: pg }
    deployable d {
      platform: node  contexts: [C, F]  dataSources: [st, sf]  serves: none  port: 4000
      auth: required
    }
  }`;

  it.each([
    ["one command", "send C.SetN { emp: emp, k: k }", []],
    ["two commands", "send C.SetN { emp: emp, k: k }  send C.Copy { emp: emp }", ["Flow<Emp.pay"]],
  ])("a workflow that sends %s to another context", async (_, sends, gates) => {
    const loaded = await loadMigratableSource(acrossContexts(sends));
    if ("error" in loaded) throw new Error(JSON.stringify(loaded.error));
    const flow = loaded.loom.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === "F")!
      .workflows[0]!;
    expect(gatesIn("Flow", flow.creates[0]!.statements)).toEqual(gates);
  });
});
