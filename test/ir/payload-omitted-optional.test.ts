import { describe, expect, it } from "vitest";
import { buildLoomModel } from "../_helpers/ir.js";

// What a construction holds for a field it leaves out: the declared default,
// else `null` for an optional one.  A `command` keeps such a field absent, where
// absence means "keep" to a partial update.  The values on the wire are the
// `record-defaults` corpus fixture's.

const source = `
system S { subdomain M { context C has handlers {
  aggregate Item is optimisticallyConcurrent, has crud { name: string }
  payload Plain { a: int  note: string? }
  command Change { a: int  note: string? }
  query P { }
  queryHandler P(q: P): Plain { return Plain { a: 1 } }
  query Q { }
  queryHandler Q(q: Q): Change { return Change { a: 1 } }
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

describe("an omitted field with a default", () => {
  const values = async (): Promise<Record<string, unknown>> => {
    const loom = await buildLoomModel(`
system S { subdomain M { context C has handlers {
  enum Kind { a, b }
  valueObject V { x: int  k: Kind = b  o: int? = 9 }
  payload Plain { n: int = 7  o: int? = 8 }
  command Change { n: int = 7  note: string? }
  aggregate Item {
    v: V
    contains lines: Line[]
    entity Line { sku: string  q: int = 2 }
    operation go(b: string) { v := V { x: 1 }  lines += Line { sku: b } }
  }
  query P { }
  queryHandler P(q: P): Plain { return Plain { } }
  query Q { }
  queryHandler Q(q: Q): Change { return Change { } }
} } }`);
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const answer = (name: string) => ctx.queryHandlers!.find((h) => h.name === name)!.returnValue!;
    const lit = (e: { kind: string; value?: unknown; name?: string; member?: string }): unknown =>
      e.value ?? e.member ?? e.name ?? e.kind;
    const out: Record<string, unknown> = {};
    for (const name of ["P", "Q"]) {
      const value = answer(name);
      if (value.kind !== "object") throw new Error(value.kind);
      out[name] = value.fields.map((f) => [f.name, lit(f.value as never)]);
      out[`${name} absent`] = value.absent?.map((f) => f.name);
    }
    const [setV, addLine] = ctx.aggregates[0]!.operations[0]!.statements as never as [
      { value: { args: never[] } },
      { value: { fields: { name: string; value: never }[] } },
    ];
    out.V = setV.value.args.map(lit);
    out.Line = addLine.value.fields.map((f) => f.name);
    return out;
  };

  it("holds it in every kind of record, and a local never captures a name in it", async () => {
    expect(await values()).toEqual({
      P: [
        ["n", "7"],
        ["o", "8"],
      ],
      "P absent": undefined,
      Q: [["n", "7"]],
      "Q absent": ["note"],
      V: ["1", "b", "9"],
      Line: ["sku", "q"],
    });
  });
});
