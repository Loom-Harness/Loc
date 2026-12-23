// `loom.union-read-undiscriminated` (M-T5.1 A4) — an `or`-union value read
// straight through, without a variant `match`.
//
// An `or`-returning operation binds ONE of its variants (a repository read no
// longer returns a union — D-FINDDECL-REMOVED).  Reading `r.code` — or invoking
// `r.touch()` — without discriminating validated `0 error(s)` and emitted an
// unguarded dereference of a nullable on every backend (TS18047 on node,
// CS8602 on .NET, a 500 on java/python/elixir).  The negatives matter as much
// as the positives: a `match` arm's read of its own subject IS the
// discriminated read, and must stay legal.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/index.js";

const sys = (body: string) => `
system S {
  subdomain D { context Shop {
    error NotFound { resource: string }
    aggregate Order has crud {
      code: string
      operation touch() { code := code }
      operation locate(): Order or NotFound { return NotFound { resource: "Order" } }
    }
    aggregate Note has crud { text: string }
${body}
  } }
}`;

async function flagged(body: string): Promise<string[]> {
  const { model } = await parseString(sys(body), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.union-read-undiscriminated")
    .map((d) => d.message);
}

describe("loom.union-read-undiscriminated", () => {
  it("allows getById — absence there is the 404 policy, not a value", async () => {
    const msgs = await flagged(`
    workflow label {
      create(code: string, id: Order id) {
        let o = Order.get(id)
        o.touch()
        let n = Note.create(text: o.code)
      }
    }`);
    expect(msgs).toEqual([]);
  });
});

describe("loom.union-read-undiscriminated — handler bodies", () => {
  it.each(["commandHandler", "queryHandler"])("rejects a union op-call in a %s", async (kind) => {
    const msgs = await flagged(`
    ${kind} Label(id: Order id): string {
      let o = Order.get(id)
      let r = o.locate()
      r.touch()
      return o.code
    }`);
    expect(msgs.length).toBeGreaterThan(0);
  });
});
