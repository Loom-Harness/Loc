// The built-in aggregate mechanism (`src/util/builtin-aggregates.ts`,
// `src/language/builtin-dead-letters.ts`): which contexts see `DeadLetter`,
// where it reaches the IR, and the three refusals.  Its runtime behaviour on
// node (reads, gates, tenant floor, retry, discard) is
// `test/behavioral/dead-letters.mjs`.

import { describe, expect, it } from "vitest";
import { DELIVERY_ENVELOPE } from "../../src/ir/plan/delivery.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { DEAD_LETTER_AGGREGATE } from "../../src/util/builtin-aggregates.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel, buildLoomModelUnchecked, enrichedContexts } from "../_helpers/ir.js";
import { nodeFile } from "../_helpers/node-layout.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (
  opts: { platform?: string; durable?: boolean; ctx?: string; top?: string } = {},
) => `
system S {
  subdomain M {
    context C with scaffoldHandlers {
      aggregate Order with crudish { n: string  operation place() { emit Placed { order: id } } }
      repository Orders for Order { }
      event Placed { order: Order id }
      channel L { carries: Placed  delivery: queue  retention: ${opts.durable === false ? "ephemeral" : "work"} }
      ${opts.ctx ?? ""}
    }
  }
  ${opts.top ?? ""}
  api A with scaffoldApi(of: M)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(opts.platform ?? "node")} contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;

const codes = async (src: string): Promise<string[]> =>
  (await parseString(src)).diagnostics.map((d) => String(d.code ?? ""));

describe("built-in aggregates", () => {
  it("a context with a durable channel served by node holds DeadLetter, marked built-in", async () => {
    const ctx = enrichedContexts(await buildLoomModel(system())).find((c) => c.name === "C")!;
    const agg = ctx.aggregates.find((a) => a.name === "DeadLetter");
    expect(agg?.builtin).toBe(true);
    expect(ctx.repositories.map((r) => r.name)).toContain("DeadLetters");
    expect(agg?.operations.map((o) => o.name)).toEqual(["retry", "discard"]);
  });

  it("a context without a durable channel sees none of it", async () => {
    const { diagnostics } = await parseString(
      system({ durable: false, ctx: "command K { letter: DeadLetter id }" }),
    );
    expect(diagnostics.map((d) => d.message).join("\n")).toMatch(/Unknown type 'DeadLetter'/);
  });

  it("a frozen backend keeps none of it, and its output does not name it", async () => {
    const loom = await buildLoomModel(system({ platform: "dotnet" }));
    const ctx = enrichedContexts(loom).find((c) => c.name === "C")!;
    expect(ctx.aggregates.some((a) => a.builtin)).toBe(false);
    expect(ctx.payloads.some((p) => p.name === "DeadLetterResponse")).toBe(false);
    const files = await generateSystemFiles(system({ platform: "dotnet" }));
    const named = [...files].filter(([, text]) => /DeadLetter/.test(text)).map(([p]) => p);
    expect(named).toEqual([]);
  });

  it("node serves it over the outbox, with no table of its own", async () => {
    const files = await generateSystemFiles(system());
    const schema = nodeFile(files, "d/db/schema.ts") ?? "";
    expect(schema).toMatch(/export const deadLetters = \w+Schema\.table\("__outbox"/);
    const sql = [...files]
      .filter(([p]) => p.endsWith(".sql"))
      .map(([, t]) => t)
      .join("\n");
    expect(sql).not.toMatch(/dead_letters/);
  });

  it("refuses a use on a frozen backend (loom.target-frozen-unsupported)", async () => {
    const loom = await buildLoomModelUnchecked(
      system({ platform: "dotnet", ctx: "policy { read DeadLetter requires true }" }),
      "a frozen backend refuses the built-in it names",
    );
    const refused = validateLoomModel(loom).filter(
      (d) => d.code === "loom.target-frozen-unsupported",
    );
    expect(refused.map((d) => d.message)).toEqual([
      expect.stringMatching(/naming 'DeadLetter'.*built-in aggregates/),
    ]);
  });

  it("a frozen deployable beside node's dead letters neither renders nor refuses its own", async () => {
    // Node hosts `C`; a frozen elixir deployable hosts `E`, which has a durable
    // channel of its own.  Only node's output names the built-in.
    const src = system({
      top: `subdomain N {
    context E with scaffoldHandlers {
      aggregate Ticket with crudish { n: string  operation open() { emit Opened { ticket: id } } }
      repository Tickets for Ticket { }
      event Opened { ticket: Ticket id }
      channel K { carries: Opened  delivery: queue  retention: work }
    }
  }
  api B with scaffoldApi(of: N)
  resource et { for: E, kind: state, use: pg }
  deployable e { platform: elixir design: coreComponents contexts: [E] dataSources: [et] serves: B port: 4001 }`,
    });
    const files = await generateSystemFiles(src);
    const elixir = [...files].filter(
      ([p, text]) => p.startsWith("e/") && /DeadLetter|dead_letter/.test(text),
    );
    expect(elixir.map(([p]) => p)).toEqual([]);
    expect(files.get("contracts/e.openapi.json") ?? "").not.toMatch(/dead_letters/);
    expect(files.get("contracts/d.openapi.json") ?? "").toMatch(/dead_letters/);
    expect(nodeFile(files, "d/db/schema.ts") ?? "").toMatch(
      /deadLetters = \w+Schema\.table\("__outbox"/,
    );
  });

  it("refuses a write from Loom code (loom.builtin-readonly)", async () => {
    const found = await codes(
      system({
        ctx: `command Kill { letter: DeadLetter id }
        commandHandler Kill(cmd: Kill) {
          let d = DeadLetters.get(cmd.letter)
          DeadLetters.remove(d)
        }`,
      }),
    );
    expect(found).toContain("loom.builtin-readonly");
  });

  it("refuses a DeadLetter id outside a request (loom.builtin-position)", async () => {
    expect(await codes(system({ ctx: "event Bad { letter: DeadLetter id }" }))).toContain(
      "loom.builtin-position",
    );
    expect(await codes(system({ ctx: "command Ok { letter: DeadLetter id }" }))).not.toContain(
      "loom.builtin-position",
    );
  });

  it("reserves the names everywhere", async () => {
    for (const name of ["DeadLetter", "DeadLetters", "DeadLetterResponse"]) {
      const { diagnostics } = await parseString(`context X { valueObject ${name} { v: int } }`);
      expect(diagnostics.map((d) => d.message).join("\n"), name).toMatch(
        /is a Loom keyword|reserved/,
      );
    }
  });

  it("hides the delivery row's origin key from the payload", () => {
    const payload = DEAD_LETTER_AGGREGATE.fields.find((f) => f.name === "payload");
    expect(payload?.hiddenKeys).toEqual([DELIVERY_ENVELOPE.originKey]);
  });
});
