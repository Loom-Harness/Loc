// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md) for every kind of body a request runs
// through, a shape of `test/support/rule-flow/request-shapes.mjs` each: a refused model emits
// nothing and a gated request is refused before it runs, so no booted tier can say which of
// the two an author gets.  `test/system/rule-flow.test.ts` sends what is let through.

import { describe, expect, it } from "vitest";
import { loadMigratableSource } from "../../src/api/evolve.js";
import type { StmtIR, WorkflowStmtIR } from "../../src/ir/types/loom-ir.js";
import { requestShapes } from "../support/rule-flow/request-shapes.mjs";
import { requestModel } from "../support/rule-flow/requests.mjs";

const gatesIn = (unit: string, statements: readonly (StmtIR | WorkflowStmtIR)[]): string[] =>
  statements.flatMap((s) =>
    s.kind === "requires" && s.maskWriteOf ? [`${unit}<${s.maskWriteOf}`] : [],
  );

async function verdict(source: string): Promise<string | string[]> {
  const loaded = await loadMigratableSource(source);
  if ("error" in loaded) {
    const codes = new Set(loaded.error.filter((d) => d.severity === "error").map((d) => d.code));
    return codes.size === 1 && codes.has("loom.mask-flow") ? "refused" : [...codes].join();
  }
  const ctx = loaded.loom.systems[0]!.subdomains[0]!.contexts[0]!;
  const gates = [
    // `setPay` writes its parameter into the field, in every shape.
    ...ctx.aggregates.flatMap((a) =>
      a.operations
        .filter((o) => o.name !== "setPay")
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
