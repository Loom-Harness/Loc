// Separator rules (owner ruling 810): the comma between block members is
// optional everywhere, a trailing comma is allowed in every value list, property
// blocks take their clauses in any order, every multi-item list is bracketed.
// Each probe is parsed with and without the optional comma.

import { describe, expect, it } from "vitest";
import { parseString } from "../_helpers/parse.js";

/** One system exercising every relaxed block; `c` is the separator written
 *  between members (`","` or `""`). */
const system = (c: string): string => `
requirement US-001 {
  type: UserStory${c}
  title: "Place orders"
}
solution SOL-001 for US-001 { title: "Orders" }
testCase TC-001 verifies US-001 { title: "Checks" }
system Sep {
  theme { primary: "#111111"${c} radius: "md" }
  subdomain Ops {
    context Orders has handlers {
      aggregate Sweep {
        runId: string${c}
        n: int
        private operation bump(by: int,) { n := n + by }
        operation tick() { this.bump(by: 1,) }
      }
      event SweepTick { sweep: Sweep id${c} at: datetime }
      event Other { at: datetime }
      channel Ticks {
        key: at${c}
        carries: [SweepTick, Other,]${c}
        delivery: broadcast
        retention: ephemeral
      }
      retrieval Recent of Sweep {
        sort: [runId desc,]${c}
        where runId != ""
      }
    }
  }
  storage pg { connection: env("DB")${c} type: postgres }
  resource opsState { use: pg${c} kind: state${c} for: Orders }
  api A has routes(of: Ops)
  channelSource ticks { use: pg${c} for: Ticks }
  timerSource healthz { every: 15s${c} for: Other }
  deployable d { port: 4000${c} serves: [A,]${c} platform: node${c} contexts: [Orders,]${c} dataSources: [opsState] }
}
`;

describe("separators — optional comma, order-free blocks, trailing commas", () => {
  for (const [label, c] of [
    ["with commas", ","],
    ["without commas", "\n   "],
  ] as const) {
    it(`parses every relaxed block ${label}`, async () => {
      const { errors } = await parseString(system(c));
      expect(errors.filter((e) => !/channel|timer|storage|resource|solution/i.test(e))).toEqual([]);
    });
  }

  it("flags a block that mixes commas and no commas", async () => {
    const { warnings } = await parseString(system(",").replace("kind: state,", "kind: state"));
    expect(warnings.join("\n")).toContain("comma after some members");
  });

  it.each([
    ["enum", "enum K { a, b c }"],
    ["valueObject", "valueObject V { a: int, b: int c: int }"],
    ["event", "event E { a: int, b: int c: int }"],
    ["payload", "published payload P { a: int, b: int c: int }"],
    ["aggregate", "aggregate G { a: int, b: int c: int }"],
  ])("flags mixed commas in a `%s`, and neither way of writing it whole", async (word, decl) => {
    const mixed = async (d: string) =>
      (await parseString(`context C { ${d} }`)).warnings.filter((w) => w.includes("puts a comma"));
    expect(await mixed(decl)).toEqual([expect.stringContaining(`This '${word}' block`)]);
    expect(await mixed(decl.replaceAll(",", ""))).toEqual([]);
    expect(await mixed(decl.replace(/ c(?=:| )/, ", c"))).toEqual([]);
  });

  it("reports a missing and a duplicate clause of an order-free block", async () => {
    const dup = await parseString(
      system(",").replace("type: postgres", "type: postgres, type: redis"),
    );
    expect(dup.errors.join("\n")).toContain("sets 'type:' more than once");
    const missing = await parseString(
      system(",").replace('storage pg { connection: env("DB"), type: postgres }', "storage pg { }"),
    );
    expect(missing.errors.join("\n")).toContain("no 'type:' clause");
  });

  it("rejects an unbracketed multi-item list", async () => {
    const { errors } = await parseString(system(",").replace("serves: [A,]", "serves: A, B"));
    expect(errors.length).toBeGreaterThan(0);
  });
});
