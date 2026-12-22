// A query sent from a command or query handler (and from a workflow): the
// cycle refusal, the command refusal, the delivery refusal, the frozen
// refusal, the result typing and the `contextReads` plan fact.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { contextReads, querySendCycles } from "../../src/ir/plan/context-reads.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** `contexts` in one subdomain, all on one storage and one deployable unless
 *  `split` puts context `B` on a second one. */
function model(contexts: string[], opts: { platform?: string; split?: boolean } = {}): string {
  const names = contexts.map((c) => /context (\w+)/.exec(c)![1]!);
  const hosted = opts.split ? names.filter((n) => n !== "B") : names;
  const node = platformSource(opts.platform ?? "node");
  return `
system S {
  subdomain M {
${contexts.join("\n")}
  }
  storage pg { type: postgres }
${names.map((n) => `  resource ${n}State { for: ${n}, kind: state, use: pg }`).join("\n")}
  deployable api { platform: ${node}, contexts: [${hosted.join(", ")}], dataSources: [${hosted.map((n) => `${n}State`).join(", ")}], port: 3000, serves: none }
${opts.split ? "  deployable other { platform: node, contexts: [B], dataSources: [BState], port: 3001, serves: none }" : ""}
}`;
}

/** A context whose query handler `<name>Q` sends `sends` (`""` sends nothing). */
const ctx = (name: string, sends: string, extra = "") => `
    context ${name} {
      published payload ${name}Out { n: int }
      published query ${name}Ask { n: int }
      queryHandler ${name}Q(q: ${name}Ask): ${name}Out {
        ${sends ? `let r = send ${sends}.${sends}Ask { n: q.n }\n        return ${name}Out { n: r.n }` : `return ${name}Out { n: q.n }`}
      }
${extra}
    }`;

async function check(src: string) {
  const parsed = await parseString(src);
  const loom = enrichLoomModel(lowerModel(parsed.model));
  const contexts = loom.systems[0]!.subdomains.flatMap((s) => s.contexts);
  const diags = validateLoomModel(loom);
  return { parsed, loom, contexts, diags, errors: diags.filter((d) => d.severity === "error") };
}

describe("a query sent from a handler", () => {
  it("is accepted, and its binding types from the producer's declared result", async () => {
    const { errors, parsed } = await check(model([ctx("A", "B"), ctx("B", "")]));
    expect(parsed.errors).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("is a read edge from its context", async () => {
    const { contexts } = await check(model([ctx("A", "B"), ctx("B", "")]));
    expect(contextReads(contexts[0]!, contexts).map((r) => [r.from, r.to, r.via, r.owner])).toEqual(
      [["A", "B", "query-send", "handler 'AQ'"]],
    );
  });

  it.each([
    ["two", [ctx("A", "B"), ctx("B", "A")], "A → B → A"],
    ["three", [ctx("A", "B"), ctx("B", "C"), ctx("C", "A")], "A → B → C → A"],
  ])("refuses a cycle of query sends between %s contexts", async (_n, contexts, path) => {
    const { errors } = await check(model(contexts));
    expect(errors.filter((d) => d.code === "loom.query-send-cycle").map((d) => d.message)).toEqual([
      expect.stringContaining(`between contexts: ${path}`),
    ]);
  });

  it("refuses handlers of one context that send each other's queries", async () => {
    const loop = `
      published query Again { n: int }
      queryHandler AgainQ(q: Again): AOut {
        let r = send AAsk { n: q.n }
        return r
      }`;
    const src = model([
      ctx("A", "", loop).replace(
        "return AOut { n: q.n }",
        "let r = send Again { n: q.n }\n        return r",
      ),
    ]);
    const { contexts } = await check(src);
    expect(querySendCycles(contexts).map((c) => [c.kind, c.path])).toEqual([
      ["handler", ["A.AQ", "A.AgainQ", "A.AQ"]],
    ]);
  });

  it("refuses a command sent from a handler", async () => {
    const write = `
      command Bump { n: int }
      commandHandler BumpH(c: Bump) { }`;
    const src = model([
      ctx("A", "", write).replace(
        "return AOut { n: q.n }",
        "send Bump { n: q.n }\n        return AOut { n: q.n }",
      ),
    ]);
    const { errors } = await check(src);
    expect(errors.map((d) => d.code)).toEqual(["loom.workflow-send-placement"]);
  });

  it("refuses a send to a context the deployable does not host", async () => {
    const { errors } = await check(model([ctx("A", "B"), ctx("B", "")], { split: true }));
    expect(errors.map((d) => d.code)).toEqual(["loom.workflow-send-outbox-unsupported"]);
    expect(errors[0]!.message).toContain("a sent query runs in this request");
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on frozen %s", async (platform) => {
    const { errors } = await check(model([ctx("A", "B"), ctx("B", "")], { platform }));
    expect(errors.map((d) => d.code)).toContain("loom.target-frozen-unsupported");
  });
});
