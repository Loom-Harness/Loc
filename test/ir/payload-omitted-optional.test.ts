import { describe, expect, it } from "vitest";
import { buildLoomModel } from "../_helpers/ir.js";

// Which record constructions fill an omitted optional field with `null`.  The
// wire value is the `record-bodies` corpus fixture's; a `command` is the
// one record left alone, where absence means "keep" to a partial update.

const source = `
system S { subdomain M { context C has handlers {
  aggregate Item is optimisticallyConcurrent, has crud { name: string }
  payload Plain { a: int  note: string? }
  command Change { a: int  note: string? }
  queryHandler P(): Plain { return Plain { a: 1 } }
  queryHandler Q(): Change { return Change { a: 1 } }
} } }`;

describe("an omitted optional field", () => {
  it("is filled in a payload and left out of a command", async () => {
    const loom = await buildLoomModel(source);
    const context = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const fields = (name: string): string[] => {
      const value = context.queryHandlers!.find((h) => h.name === name)!.returnValue!;
      return value.kind === "object" ? value.fields.map((f) => f.name) : [value.kind];
    };
    expect(fields("P")).toEqual(["a", "note"]);
    expect(fields("Q")).toEqual(["a"]);
  });
});
