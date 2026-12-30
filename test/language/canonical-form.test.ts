// The canonical form of a formula is what the id of a provenanced rule is hashed
// over, and rows store that id (`src/language/canonical-form.ts`).  Its words are
// final once an app stores one, so every shape a rule can take is pinned: an expected
// form that changes here moves the ids of every deployed app.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { CANONICAL_NODE_TYPES, canonicalForm } from "../../src/language/canonical-form.js";
import { isFunctionDecl, reflection } from "../../src/language/generated/ast.js";
import { parseErrorsOf, parseString } from "../_helpers/parse.js";
import { SYNTHETIC_NODES } from "../_helpers/synthetic-nodes.js";

const model = (decl: string): string => `
context C {
  enum Status { open closed }
  enum Door { open shut user }
  valueObject Money2 { amount: int  currency: string  function twice(): int = amount * 2 }
  error Failed { code: int }
  policy Cheap(n: int): bool = n > 3
  criterion Big of Order = price > 100
  domainService Rates { operation pick(q: int, r: int): int { return q - r } }
  abstract aggregate Party { rate: int }
  aggregate Order extends Party {
    price: int
    name: string
    status: Status
    door: Door
    maybe: Status?
    deal: Money2
    contains lines: Line[]
    entity Line { qty: int  derived cost: int = qty * 5 }
    function flat(): int = 1
    function two(a: int, b: int): int = a - b
    ${decl}
  }
}`;

/** The form of `function f(…): … = <body>`'s body, or of the whole declaration. */
async function formOf(decl: string, whole = false): Promise<string> {
  expect(parseErrorsOf(model(decl))).toEqual([]);
  const { model: root } = await parseString(model(decl), { validate: false });
  const fn = AstUtils.streamAllContents(root).find((n) => isFunctionDecl(n) && n.name === "f")!;
  if (!isFunctionDecl(fn)) throw new Error("no f");
  return canonicalForm(whole ? fn : fn.body!);
}
const bodyForm = (source: string) =>
  formOf(`function f(a: int, x: int?, r: int or Failed): int = ${source}`);

const FORMS: Record<string, string> = {
  "price + a - 1": "sub(add(member(this,Order.price),local(a)),int(1))",
  "price * (a + 2)": "mul(member(this,Order.price),add(local(a),int(2)))",
  "price / 2 % 3": "mod(div(member(this,Order.price),int(2)),int(3))",
  "not (a > 1) and a != 2 or a <= 3":
    "or(and(not(gt(local(a),int(1))),ne(local(a),int(2))),le(local(a),int(3)))",
  "a >= 1 == (a < 2)": "eq(ge(local(a),int(1)),lt(local(a),int(2)))",
  "x ?? a ?? 0": "else(local(x),else(local(a),int(0)))",
  "-a": "neg(local(a))",
  'a > 1 ? "many" : "one"': 'if(gt(local(a),int(1)),text("many"),text("one"))',
  "1.50": "dec(1.50)",
  true: "bool(true)",
  null: "null",
  id: "member(this,id)",
  rate: "member(this,Party.rate)",
  "flat()": "call(Order.flat,this)",
  "two(a, 2)": "call(Order.two,this,a=local(a),b=int(2))",
  "lines.sum(l => l.cost * l.qty)":
    "call(sum,member(this,Order.lines),fn(l,do(return(mul(member(local(l),Line.cost),member(local(l),Line.qty))))))",
  "name.length": "member(member(this,Order.name),length)",
  "name.trim()": "member(member(this,Order.name),trim)",
  "deal.twice() + deal.amount":
    "add(call(Money2.twice,member(this,Order.deal)),member(member(this,Order.deal),Money2.amount))",
  'Money2 { amount: a, currency: "EUR" }': 'new(Money2,amount=local(a),currency=text("EUR"))',
  "[a, 2]": "list(local(a),int(2))",
  "money(a)": "to(money,local(a))",
  "string(a)": "to(string,local(a))",
  "now()": "now",
  "days(3)": "call(days,int(3))",
  "match { a > 1 => 1, else => 0 }": "match(when(gt(local(a),int(1)),int(1)),otherwise(int(0)))",
  "match status { open => 1, Status.closed => 2 }":
    "match(member(this,Order.status),is(enum(Status.open),,int(1)),is(enum(Status.closed),,int(2)))",
  "match door { user => 1, else => 0 }":
    "match(member(this,Order.door),is(enum(Door.user),,int(1)),otherwise(int(0)))",
  "match maybe { open => 1, null => 2, else => 3 }":
    "match(member(this,Order.maybe),is(enum(Status.open),,int(1)),is(null,,int(2)),otherwise(int(3)))",
  "match r { Failed f => f.code, else => 0 }":
    "match(local(r),is(Failed,f,member(local(f),code)),otherwise(int(0)))",
  "`n {a} of {price}`": 'template("n ",hole(local(a))," of ",hole(member(this,Order.price)),"")',
  "currentUser.id": "member(name(currentUser),id)",
  "status == open": "eq(member(this,Order.status),enum(Status.open))",
  "door == open": "eq(member(this,Order.door),enum(Door.open))",
  "Cheap(a)": "call(Cheap,n=local(a))",
  "Big()": "call(Big)",
  "Rates.pick(a, 2)": "call(Rates.pick,q=local(a),r=int(2))",
  "exposed(price)": "member(this,Order.price)",
};

/** The same thing, written in two ways. */
const PAIRS: readonly (readonly [string, string, string])[] = [
  ["a field", "price", "this.price"],
  ["a field of a base", "rate", "this.rate"],
  ["the identity", "id", "this.id"],
  ["a function of the record", "flat()", "this.flat()"],
  ["an argument by place or by name", "two(a, 2)", "two(b: 2, a: a)"],
  ["an argument of a service", "Rates.pick(a, 2)", "Rates.pick(r: 2, q: a)"],
  ["an enum's value", "status == open", "status == Status.open"],
  ["the same word in another enum", "door == open", "door == Door.open"],
  [
    "an enum's value in an arm",
    "match door { shut => 1, open => 2, else => 3 }",
    "match door { Door.shut => 1, Door.open => 2, else => 3 }",
  ],
  ["a criterion", "Big ? 1 : 2", "Big() ? 1 : 2"],
  ["a collection's builtin", "lines.count", "lines.count()"],
  [
    "the fields of a value object",
    'Money2 { amount: a, currency: "EUR" }',
    'Money2 { currency: "EUR", amount: a }',
  ],
];

describe("the canonical form", () => {
  it.each(Object.entries(FORMS))("of %s", async (source, form) => {
    expect(await bodyForm(source)).toBe(form);
  });

  it.each(PAIRS)("is one for %s", async (_what, one, other) => {
    expect(await bodyForm(one)).toBe(await bodyForm(other));
  });

  it("tells two enums' equal words apart", async () => {
    expect(await bodyForm("status == open")).not.toBe(await bodyForm("door == open"));
  });

  it("of a declaration with a block", async () => {
    expect(
      await formOf(
        "function f(q: int, l: Line[]?): Order id { let n = q + 1  if n > 2 { return n } else if n > 1 { return 1 } else { return q } }",
        true,
      ),
    ).toBe(
      "def(params(q=int,l=Line[]?),Order id,do(let(n,add(local(q),int(1))),if(gt(local(n),int(2)),do(return(local(n))),do(if(gt(local(n),int(1)),do(return(int(1))),do(return(local(q))))))))",
    );
  });

  it("is one for `= e` and a block that returns `e`", async () => {
    expect(await formOf("function f(q: int): int = q + 1", true)).toBe(
      await formOf("function f(q: int): int { return q + 1 }", true),
    );
  });

  // A new expression or statement needs a tag and an order of its parts here, before
  // a model can use it in a rule.
  it("has a row for every expression and statement of the grammar", () => {
    const leaves = ["Expression", "Statement"].flatMap((union) =>
      reflection
        .getAllSubTypes(union)
        .filter((t) => reflection.getAllSubTypes(t).length === 1 && !SYNTHETIC_NODES.has(t)),
    );
    expect(leaves.length).toBeGreaterThan(35);
    expect(leaves.filter((t) => !CANONICAL_NODE_TYPES.has(t))).toEqual([]);
  });
});
