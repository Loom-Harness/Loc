import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import {
  isInvariant,
  isPreconditionStmt,
  isProperty,
  type Model,
} from "../../../src/language/generated/ast.js";
import { buildLoomModel } from "../../_helpers/index.js";
import { parseString } from "../../_helpers/parse.js";

// Named rules (#4450): `invariant name: expr`, field `check name: expr`,
// `precondition name: expr`.  An expression never starts with `ID ':'`, so the
// name is told apart from the predicate by lookahead alone — the parse half of
// this file proves it on every position, including the predicates that DO
// start with a bare identifier.

const wrap = (body: string) => `
system S {
  subdomain Sales {
    context Cat {
      aggregate Product {
        ${body}
      }
    }
  }
}
`;

const codes = async (src: string, code: string): Promise<number> =>
  (await parseString(src)).diagnostics.filter((d) => d.code === code).length;

describe("rule names — parsing", () => {
  it("parses a name before the predicate on all three rule kinds", async () => {
    const { model, errors, diagnostics } = await parseString(
      wrap(`name: string check nameRequired: name.length > 0
        stock: int
        flag: bool
        invariant stockNonNegative: stock >= 0
        invariant flag
        invariant flagged: flag
        operation sell(qty: int) {
          precondition inStock: qty <= stock
          precondition qty > 0
          stock := stock - qty
        }`),
    );
    expect(diagnostics.filter((d) => d.severity === 1)).toEqual([]);
    expect(errors).toEqual([]);
    const all = [...AstUtils.streamAllContents(model as Model)];
    const prop = all.find((n) => isProperty(n) && n.name === "name");
    expect(prop && isProperty(prop) ? prop.checkName : "?").toBe("nameRequired");
    const invs = all.filter(isInvariant).map((i) => [i.name, i.expr.$cstNode?.text]);
    // `invariant flag` is a bare-identifier predicate with NO name; the
    // following member (`invariant flagged: flag`) is not swallowed into it.
    expect(invs).toEqual([
      ["stockNonNegative", "stock >= 0"],
      [undefined, "flag"],
      ["flagged", "flag"],
    ]);
    const pres = all.filter(isPreconditionStmt).map((p) => [p.name, p.expr.$cstNode?.text]);
    expect(pres).toEqual([
      ["inStock", "qty <= stock"],
      [undefined, "qty > 0"],
    ]);
  });

  it("a bare-identifier check followed by the next field stays unnamed", async () => {
    const { model, errors } = await parseString(
      wrap(`active: bool check active
        count: int`),
    );
    expect(errors).toEqual([]);
    const props = [...AstUtils.streamAllContents(model as Model)]
      .filter(isProperty)
      .filter((p) => p.name === "active" || p.name === "count");
    expect(props.map((p) => [p.name, p.checkName])).toEqual([
      ["active", undefined],
      ["count", undefined],
    ]);
  });
});

describe("loom.rule-name-duplicate", () => {
  it("fires when an invariant and a field check share a name", async () => {
    expect(
      await codes(
        wrap(`sku: string check skuOk: sku.length > 0
        invariant skuOk: sku.length < 64`),
        "loom.rule-name-duplicate",
      ),
    ).toBe(1);
  });

  it("fires when one action uses a name twice", async () => {
    expect(
      await codes(
        wrap(`qty: int
        operation take(n: int) {
          precondition positive: n > 0
          if n > 5 { precondition positive: qty > 5 }
          qty := qty - n
        }`),
        "loom.rule-name-duplicate",
      ),
    ).toBe(1);
  });

  it("gives each action a namespace apart from the others and the aggregate's own", async () => {
    expect(
      await codes(
        wrap(`qty: int
        invariant positive: qty >= 0
        create(qty: int) { precondition positive: qty > 0 }
        operation add(n: int) { precondition positive: n > 0  qty := qty + n }
        operation take(n: int) { precondition positive: n > 0  qty := qty - n }`),
        "loom.rule-name-duplicate",
      ),
    ).toBe(0);
  });

  it("does not fire across owners", async () => {
    const src = `
system S {
  subdomain Sales {
    context Cat {
      valueObject Sku { code: string  invariant ok: code.length > 0 }
      aggregate Product is optimisticallyConcurrent { qty: int  invariant ok: qty >= 0 }
    }
  }
}`;
    expect(await codes(src, "loom.rule-name-duplicate")).toBe(0);
  });
});

describe("rule keys — lowering", () => {
  it("keys a named rule by identity and leaves an unnamed one keyless", async () => {
    const ir = await buildLoomModel(
      wrap(`qty: int
        invariant positive: qty >= 0
        invariant qty < 1000
        operation take(n: int) {
          precondition enoughStock: n <= qty
          qty := qty - n
        }`),
    );
    const agg = ir.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    expect(agg.invariants.map((i) => i.message)).toEqual([
      { key: "Cat.Product.rule.positive", text: "Positive" },
      undefined,
    ]);
    const pre = agg.operations[0]!.statements[0]!;
    expect(pre.kind === "precondition" ? pre.message : "?").toEqual({
      key: "Cat.Product.take.rule.enoughStock",
      text: "Enough stock",
    });
  });

  it("keys a workflow's precondition under its named start only", async () => {
    const ir = await buildLoomModel(`system S { subdomain D { context Cat {
      aggregate Product { qty: int }
      event Low { p: Product id  n: int }
      workflow Refill {
        p: Product id
        create(p: Product id, n: int) { precondition some: n > 0 }
        create nightly(p: Product id, n: int) { precondition some: n > 1 }
        on(l: Low) by l.p { precondition some: l.n > 0 }
      }
    } } }`);
    const wf = ir.systems[0]!.subdomains[0]!.contexts[0]!.workflows[0]!;
    const keys = [...(wf.creates ?? []), ...(wf.subscriptions ?? [])].flatMap((b) =>
      b.statements.map((s) => (s.kind === "precondition" ? s.message?.key : undefined)),
    );
    expect(keys).toEqual([
      "Cat.Refill.rule.some",
      "Cat.Refill.nightly.rule.some",
      "Cat.Refill.rule.some",
    ]);
  });

  it("keys a create's precondition under its name, or `create` where it has none", async () => {
    const ir = await buildLoomModel(
      wrap(`qty: int
        create(qty: int) { precondition some: qty > 0 }
        create gift(qty: int) { precondition some: qty > 1 }`),
    );
    const agg = ir.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    expect(
      agg.creates.flatMap((c) =>
        c.statements.map((s) => (s.kind === "precondition" ? s.message?.key : undefined)),
      ),
    ).toEqual(["Cat.Product.create.rule.some", "Cat.Product.gift.rule.some"]);
  });
});
