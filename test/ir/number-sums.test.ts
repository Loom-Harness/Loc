// `n += v` / `n -= v` on a number is the assignment `n := n + (v)`, wherever an
// aggregate or a workflow writes it.  The IR of the two spellings is compared,
// so every reader of an assignment (a gate, a mask, a backend) sees one form.

import { describe, expect, it } from "vitest";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { sumOperand } from "../../src/ir/util/sum-operand.js";
import { diagText } from "../_helpers/diagnostics.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const source = (ops: string) => `
  context C {
    aggregate X {
      n: int  l: long  d: decimal  m: money  p: int provenanced
      o: int?  s: string  at: datetime
      ${ops}
    }
  }`;

/** The statements of `op`, without the paren an author wrote and the source text. */
async function statements(ops: string, op: string): Promise<unknown> {
  const loom = await buildLoomModel(source(ops));
  const agg = allContexts(loom)[0]!.aggregates[0]!;
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (!v || typeof v !== "object") return v;
    const o = v as Record<string, unknown>;
    if (o.kind === "paren") return strip(o.inner);
    return Object.fromEntries(
      Object.entries(o)
        .filter(([k, x]) => k !== "origin" && k !== "prov" && x !== undefined)
        .map(([k, x]) => [k, strip(x)]),
    );
  };
  return strip(agg.operations.find((x) => x.name === op)!.statements);
}

describe("+= and -= on a number in an operation", () => {
  for (const [field, value] of [
    ["n", "q"],
    ["n", "1"],
    ["n", "q - 1"],
    ["n", "q > 1 ? q : 0"],
    ["l", "q"],
    ["l", "2"],
    ["d", "q"],
    ["d", "0.5"],
    ["m", "m"],
    ["m", "1.5"],
  ] as const) {
    // An atom needs no paren; around a literal one would stop its promotion.
    const v = value.includes(" ") ? `(${value})` : value;
    it(`${field} += ${value} is the assignment written out`, async () => {
      const ops = `
        operation short(q: int) { ${field} += ${value}  if q > 0 { ${field} -= ${value} } }
        operation long1(q: int) { ${field} := ${field} + ${v}  if q > 0 { ${field} := ${field} - ${v} } }`;
      expect(await statements(ops, "short")).toEqual(await statements(ops, "long1"));
    });
  }

  it("records the operator and the operand as the rule of a provenanced field", async () => {
    const loom = await buildLoomModel(
      source("operation a(q: int) { p += q  p -= q  p := q  p -= q - 1 }"),
    );
    const sites = allContexts(loom)[0]!.aggregates[0]!.operations[0]!.statements.map((s) =>
      s.kind === "assign" ? s.prov : undefined,
    );
    expect(sites.map((s) => [s?.op, s?.exprText])).toEqual([
      ["+=", "q"],
      ["-=", "q"],
      [":=", "q"],
      ["-=", "q - 1"],
    ]);
    expect(new Set(sites.map((s) => s?.snapshotId)).size).toBe(4);
  });

  const errors = async (body: string): Promise<string[]> => {
    const text = source(`operation a(q: int, z: int?) { ${body} }`);
    const { diagnostics } = await parseString(text, { validate: true });
    return diagnostics.filter((d) => d.severity === 1).map(diagText);
  };

  it("refuses an optional number, naming what to write", async () => {
    expect((await errors("o += 1")).join()).toContain("o := (o ?? 0) + …");
    expect((await errors("o -= 1")).join()).toContain("o := (o ?? 0) - …");
    expect(await errors("o := (o ?? 0) + 1")).toEqual([]);
  });

  it("refuses text and dates, and a value that does not fit", async () => {
    expect((await errors('s += "x"')).join()).toContain("changes a number or a list");
    expect((await errors("at += at")).join()).toContain("changes a number or a list");
    expect((await errors("n += 1.5")).join()).toContain("incompatible operand types");
    expect((await errors("n += z")).join()).toContain("incompatible operand types");
  });
});

describe("the operand of a sum written as text", () => {
  const n = { kind: "literal", lit: "int", value: "1" } as const;
  const minus = { kind: "binary", op: "-", left: n, right: n } as const;
  // biome-ignore lint/suspicious/noThenProperty: the ternary IR node's branch field is named `then`
  const either = { kind: "ternary", cond: n, then: n, otherwise: n } as const;

  it("is grouped where the operator would take only a part of it", () => {
    expect(sumOperand(minus, "-").kind).toBe("paren");
    expect(sumOperand(minus, "+")).toBe(minus);
    expect(sumOperand(either, "+").kind).toBe("paren");
    expect(sumOperand(n, "-")).toBe(n);
  });
});
