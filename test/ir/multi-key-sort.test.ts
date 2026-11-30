// `xs.sortBy(sort: [a, b desc])` — a multi-key in-memory sort reuses the
// query's `sort:` items and lowers to chained single-key sorts, last key first.
// Its behaviour on every backend is the `sort-order` corpus fixture; this pins
// that the source keeps its `sort:` form (no AST rewrite), the lowered chain,
// that a key path is a checked member read, and that `sort:` stays refused on
// any other member call.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import type { ExprIR } from "../../src/ir/types/loom-ir.js";
import { isMemberSuffix } from "../../src/language/generated/ast.js";
import { buildLoomModel, enrichedAggregates } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const wrap = (derived: string): string => `
  context C {
    enum Status { Open, Closed }
    aggregate Rack {
      contains items: Item[]
      entity Item { name: string  rank: int?  status: Status }
      ${derived}
    }
    repository Racks for Rack { }
  }
`;

const ORDERED = `derived names: string = items.sortBy(sort: [status, rank desc]).map(i => i.name).join("|")`;

/** The `sortBy` calls of `e`, outermost first, as `member desc?`. */
function sortKeys(e: ExprIR): string[] {
  const out: string[] = [];
  for (let cur: ExprIR | undefined = e; cur; ) {
    if (cur.kind !== "method-call") break;
    if (cur.member === "sortBy") {
      const lam = cur.args[0];
      const key = lam?.kind === "lambda" && lam.body?.kind === "member" ? lam.body.member : "?";
      out.push(cur.args.length > 1 ? `${key} desc` : key);
    }
    cur = cur.receiver;
  }
  return out;
}

describe("multi-key sortBy(sort: [...])", () => {
  it("keeps the source form: no rewrite of the author's AST", async () => {
    const { model, errors } = await parseString(wrap(ORDERED));
    expect(errors).toEqual([]);
    const sorts = [...AstUtils.streamAllContents(model!)]
      .filter(isMemberSuffix)
      .filter((s) => s.member === "sortBy");
    expect(sorts).toHaveLength(1);
    expect(sorts[0]!.sorted).toBe(true);
  });

  it("lowers to chained single-key sorts, last key first", async () => {
    const loom = await buildLoomModel(wrap(ORDERED));
    const rack = enrichedAggregates(loom).find((a) => a.name === "Rack")!;
    const derived = rack.derived.find((d) => d.name === "names")!;
    // `.join(…)` ← `.map(…)` ← sortBy(status) ← sortBy(rank, desc) ← items
    expect(sortKeys(derived.expr)).toEqual(["status", "rank desc"]);
  });

  it("refuses a key that is not a member of the element", async () => {
    const { diagnostics } = await parseString(
      wrap(`derived names: string = items.sortBy(sort: [nope]).map(i => i.name).join("|")`),
    );
    expect(diagnostics.filter((d) => d.code === "loom.unknown-member")).toHaveLength(1);
  });

  it("keeps refusing a sort: slot on any other member call", async () => {
    const { diagnostics } = await parseString(
      wrap(`derived names: string = items.map(sort: [name]).join("|")`),
    );
    expect(diagnostics.some((d) => d.code === "loom.repo-sort-placement")).toBe(true);
  });
});
