// `x with { field: value }` (docs/language-reference/05-expressions.md): a value object or
// a payload record with some fields replaced.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import type { ExprIR } from "../../../src/ir/types/loom-ir.js";
import { walkExprDeep } from "../../../src/ir/util/walk.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";

const model = (op: string, platform = "node") => `
system S {
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context C has handlers {
      valueObject Geo { lat: int  lng: int }
      valueObject Addr { street: string  zip: string?  tags: string[]  geo: Geo  price: money }
      payload Quote { label: string, at: Addr, price: money }
      payload Either = Quote or Bare
      payload Bare { at: Addr }
      aggregate Order has crud {
        addr: Addr
        other: Addr?
        quotes: string[]
        contains bill: Bill?
        entity Bill { city: string }
        function base(): Addr = addr
        operation go(t: string, n: int, a: Addr) { ${op} }
      }
    }
  }
  api A has routes(of: D) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: A, port: 4000, auth: required }
}
language Domain { term Order { plural: Orders } }`;

const errors = async (op: string) =>
  (await parseString(model(op), { validate: true })).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => ({ code: d.code, message: d.message }));

const lowered = async (op: string, platform?: string) => {
  const { model: ast } = await parseString(model(op, platform), { validate: false });
  return enrichLoomModel(lowerModel(ast));
};

/** The value of the last assignment of `go`. */
const assigned = async (op: string): Promise<ExprIR> => {
  const ctx = (await lowered(op)).systems[0]!.subdomains[0]!.contexts[0]!;
  const go = ctx.aggregates
    .find((a) => a.name === "Order")!
    .operations.find((o) => o.name === "go")!;
  const last = go.statements.at(-1)!;
  if (last.kind !== "assign") throw new Error(last.kind);
  return last.value;
};

describe("x with { … }", () => {
  it.each([
    "addr := addr with { street: t }",
    "addr := this.addr with { street: t, zip: null, }",
    "addr := addr with { geo: addr.geo with { lat: 5 } }",
    "addr := addr with { price: 5 }",
    "addr := addr with { tags: addr.tags + t }",
    "addr := (a) with { street: t }",
    "addr := addr with { street: t } with { zip: t }",
    'addr := Addr { street: t, tags: [], geo: Geo { lat: 1, lng: 2 }, price: 1 } with { zip: "1" }',
    "let q = Quote { label: t, at: a, price: a.price }  addr := (q with { label: t }).at",
    "precondition other != null  other := other with { street: t }",
    "if other != null { other := other with { street: t } }",
    "addr := base() with { street: t }",
    "addr := (n > 0 ? a : addr) with { street: t }",
    "addr := (other ?? a) with { street: t } with { zip: t }",
    // `==` takes the copy, not the comparison.
    "precondition a == addr with { street: t }  addr := a",
    "if addr with { street: t } == a { addr := a }",
    "if a == addr with { street: t } { addr := a }",
  ])("is a value of the same type: %s", async (op) => {
    expect(await errors(op)).toEqual([]);
  });

  it("does not swallow a `with currentTenant` block after a statement ending in a value", async () => {
    const { model: ast, errors: parse } = await parseString(`context C { workflow W {
      create(a: string, o: string) { let b = a
        with currentTenant = o { let c = a } }
    } }`);
    expect(parse.filter((e) => /Expect|Unexpected/.test(e))).toEqual([]);
    expect(
      JSON.stringify(ast, (k, v) => (k.startsWith("$") && k !== "$type" ? undefined : v)),
    ).toContain("WithStmt");
  });

  it.each([
    [
      "a name it does not have",
      "addr := addr with { stret: t }",
      "loom.unknown-construction-field",
      "street",
    ],
    [
      "a value of another type",
      "addr := addr with { street: n }",
      "loom.construction-field-type",
      "string",
    ],
    [
      "null for a field that is never absent",
      "addr := addr with { street: null }",
      "loom.construction-field-type",
      "string",
    ],
    ["a field twice", "addr := addr with { zip: t, zip: t }", "loom.copy-duplicate-field", "zip"],
    [
      "a value that may be absent",
      "other := other with { street: t }",
      "loom.nullable-receiver",
      "other with",
    ],
    [
      "a part",
      "precondition bill != null  bill := bill with { city: t }",
      "loom.copy-not-a-value",
      "a new id",
    ],
    ["an aggregate", "let z = this with { addr: a }", "loom.copy-not-a-value", "operations"],
    ["text", "quotes += t with { length: 1 }", "loom.copy-not-a-value", "string"],
  ])("refuses %s", async (_what, op, code, says) => {
    const found = await errors(op);
    expect(found.map((e) => e.code)).toEqual([code]);
    expect(found[0]!.message).toContain(says);
  });

  it.each([
    "expect((r.addr with { street: s }).street).toBe(s)",
    "A.goOrder(id: o, t: s, n: 1, a: r.addr with { street: s })",
  ])("refuses it in a `test e2e` body, which holds no value of the model: %s", async (use) => {
    const test = `test e2e "t" against d { let o = "1"  let s = "b"  let r = A.getOrderById(id: o)  ${use} }`;
    const source = model("").replace("\n}\nlanguage", `\n  ${test}\n}\nlanguage`);
    expect(source).toContain(test);
    const { diagnostics } = await parseString(source, { validate: true });
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.code)).toEqual([
      "loom.copy-e2e-test-unsupported",
    ]);
  });

  it("is the construction with every field given, each once", async () => {
    const e = await assigned("addr := a with { street: t } with { zip: null }");
    if (e.kind !== "call") throw new Error(e.kind);
    expect(e.callKind).toBe("value-object-ctor");
    expect(e.argNames).toEqual(["street", "zip", "tags", "geo", "price"]);
    expect(e.args.map((x) => (x.kind === "member" ? `a.${x.member}` : x.kind))).toEqual([
      "ref",
      "literal",
      "a.tags",
      "a.geo",
      "a.price",
    ]);
  });

  it("evaluates a computed value once, and builds the copy from it", async () => {
    const e = await assigned("addr := base() with { street: t } with { zip: t }");
    if (e.kind !== "method-call") throw new Error(e.kind);
    const calls: string[] = [];
    walkExprDeep(e, (x) => {
      if (x.kind === "call") calls.push(x.name);
    });
    expect(calls).toEqual(["base", "Addr"]);
  });

  it.each([
    "dotnet",
    "java",
    "python",
    "elixir",
  ])("is refused on %s, which is frozen", async (p) => {
    const ir = await lowered("addr := base() with { street: t }", p);
    const found = validateLoomModel(ir).filter((d) => d.code === "loom.target-frozen-unsupported");
    expect(found.map((d) => d.message).join()).toContain("`x with { … }`");
  });
});
