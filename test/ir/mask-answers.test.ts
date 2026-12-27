// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md).
// What a routed body may answer of a `mask unless` field
// (`src/ir/plan/mask-answers.ts`): every way a masked value reaches a result
// is refused, and every way that keeps it from the caller is admitted.  A
// refused model emits nothing, so no booted tier can carry these.

import { describe, expect, it } from "vitest";
import { diagMessage } from "../../src/diagnostics/messages.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const HR = "currentUser.role == hr";

const model = (context: string, members = "") => `system S {
  roles { hr staff }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Work has handlers {
    aggregate Emp has crud {
      name: string
      rate: int
      pay: int mask unless ${HR}
      badge: string mask unless ${HR}
      function high(): bool = pay > 100
      derived rich: bool = high()
      contains slips: Slip[]
      entity Slip { net: int mask unless ${HR}  no: int }
      ${members}
    }
    payload Card { pay: int?  name: string }
    error TooLow { cost: int }
    error FarTooLow { asked: int }
    criterion ByName(n: string) of Emp = this.name == n
    ${context}
  } }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  deployable d { platform: node contexts: [Work] dataSources: [state] serves: WorkApi port: 4000 auth: required }
}`;

async function found(
  context: string,
  members?: string,
): Promise<{ source: string; message: string }[]> {
  const { model: ast, errors } = await parseString(model(context, members));
  expect(errors).toEqual([]);
  const loom = toLoomModel(ast);
  return validateLoomModel(loom)
    .filter((d) => d.code === "loom.mask-flow")
    .map((d) => ({ source: d.source ?? "", message: d.message }));
}

const query = (returns: string, body: string, header = "") =>
  `query Q { emp: Emp id }  queryHandler Q(q: Q): ${returns} ${header} { let e = Emp.get(q.emp)  ${body} }`;
const command = (returns: string, body: string) =>
  `command Q { emp: Emp id }  commandHandler Q(cmd: Q): ${returns} { let e = Emp.get(cmd.emp)  ${body} }`;

describe("a declared error raised with `fail`", () => {
  const raise = (cost: string) =>
    command("int or TooLow", `if e.rate < 0 { fail TooLow { cost: ${cost} } }  return e.rate`);

  it("is refused where a field carries the masked value", async () => {
    expect(await found(raise("e.pay"))).toHaveLength(1);
    expect(await found(raise("e.rate"))).toEqual([]);
  });

  it("is accepted where that field is written `exposed(…)`", async () => {
    const { model: ast, errors } = await parseString(model(raise("exposed(e.pay)")));
    expect(errors).toEqual([]);
    const codes = validateLoomModel(toLoomModel(ast)).map((d) => d.code);
    expect(codes.filter((c) => c?.startsWith("loom.mask-"))).toEqual(["loom.mask-exposed"]);
  });
});

describe("a result computed from a masked field is refused", () => {
  it.each([
    ["the value", query("int", "return e.pay")],
    ["a comparison", query("bool", "return e.pay > 100")],
    ["a null test", query("bool", "return e.badge != null")],
    ["a text built from it", query("string", "return `Pay {e.pay}`")],
    ["a function's result", query("bool", "return e.high()")],
    ["a derived over a function", query("bool", "return e.rich")],
    ["a sum over a part", query("int", "return e.slips.sum(s => s.net)")],
    ["a count of rows it selects", query("int", "return e.slips.where(s => s.net > 1).count")],
    [
      "the masked field of a record",
      query("int?", "let c = Card { pay: e.pay, name: e.name }  return c.pay"),
    ],
    [
      "a record that one branch builds from it",
      query("Card?", "return e.rate > 1 ? Card { pay: e.pay, name: e.name } : null"),
    ],
    [
      "a value chosen by it",
      query("string", `return match { e.pay > 100 => "high" else => "low" }`),
    ],
    [
      "a row found by it",
      query("string", 'let o = Emp.all(ByName(e.badge))  return o.map(x => x.name).join(",")'),
    ],
    [
      "a service's result",
      `domainService Pay { operation payOf(x: Emp): int { return x.pay } } ${query("int", "return Pay.payOf(e)")}`,
    ],
    [
      "a service's argument",
      `domainService Pay { operation same(v: int): int { return v } } ${query("int", "return Pay.same(e.pay)")}`,
    ],
    [
      "an early failure's field",
      command("int or TooLow", "if e.rate < 0 { fail TooLow { cost: e.pay } } return e.rate"),
    ],
    [
      "a gate judged as somebody else",
      command("int", `with currentUser = cause { requires ${HR} } return e.pay`),
    ],
  ])("%s", async (_what, context) => {
    const hits = await found(context);
    expect(hits.map((h) => h.source)).toEqual(["Work/Q"]);
  });

  it.each([
    [
      "an operation's branch",
      `operation grade(): string { if pay > 100 { return "high" } return "low" }`,
    ],
    [
      "a private operation's result",
      `private operation plain(): int { return pay }  operation grade(): int { return plain() }`,
    ],
    [
      "a block-bodied function",
      `function plain(): int { let p = pay  return p }  operation grade(): int { return plain() }`,
    ],
    ["an error's field", `operation grade(): int or TooLow { fail TooLow { cost: pay } }`],
    [
      "an error's field, through a let",
      `operation grade(): int or TooLow { let c = pay  fail TooLow { cost: c } }`,
    ],
  ])("%s", async (_what, members) => {
    const hits = await found("", members);
    expect(hits.map((h) => h.source)).toContain("Work/Emp.grade");
  });
});

describe("an answer that keeps the masked value from the caller is admitted", () => {
  it.each([
    ["an unmasked member", query("string", "return e.name")],
    ["the row's own response", query("Emp", "return e")],
    [
      "the unmasked field of a mixed record",
      query("string", "let c = Card { pay: e.pay, name: e.name }  return c.name"),
    ],
    ["a gate on the mask", query("int", "return e.pay", `requires ${HR}`)],
    ["a branch on the mask", query("int?", `return match { ${HR} => e.pay else => null }`)],
    ["a ternary on the mask", query("int", `return ${HR} ? e.pay : 0`)],
    ["a comparison behind the mask", query("bool", `return ${HR} && e.pay > 100`)],
    ["an unmasked member of a part", query("int", "return e.slips.sum(s => s.no)")],
    [
      "a service that ignores the argument",
      `domainService Pay { operation one(v: int): int { return 1 } } ${query("int", "return Pay.one(e.pay)")}`,
    ],
  ])("%s", async (_what, context) => {
    expect(await found(context)).toEqual([]);
  });
});

// The refusal itself is test/ir/mask-refusals.test.ts.
describe("a refusal whose condition is accepted answers nothing else", () => {
  it.each([
    [
      "which error an `if` answers",
      `operation bid(to: int): int or TooLow { if to < exposed(pay) { fail TooLow { cost: to } } return to }`,
    ],
    [
      "which of several errors",
      `operation bid(to: int): int or TooLow or FarTooLow {
        if to < exposed(pay) / 2 { fail FarTooLow { asked: to } }
        if to < exposed(pay) { fail TooLow { cost: to } }
        return to
      }`,
    ],
    [
      "a precondition",
      `operation bid(to: int): int { precondition to >= exposed(pay)  return to }`,
    ],
  ])("%s is admitted", async (_what, members) => {
    expect(await found("", members)).toEqual([]);
  });

  it("a value chosen between two after the refusal is still refused", async () => {
    const hits = await found(
      "",
      `operation bid(to: int): int or TooLow {
        if to < exposed(pay) { fail TooLow { cost: to } }
        return match { pay > 5 => 1  else => 2 }
      }`,
    );
    expect(hits.map((h) => h.source)).toContain("Work/Emp.bid");
  });

  it("a handler passing the refusal on answers nothing of the masked value", async () => {
    expect(
      await found(
        command(
          "int or TooLow",
          "let r = e.bid(4)  match r { int v => { return v }  TooLow t => { fail TooLow { cost: t.cost } } }",
        ),
        `operation bid(to: int): int or TooLow { if to < exposed(pay) { fail TooLow { cost: to } } return to }`,
      ),
    ).toEqual([]);
  });
});

describe("an argument a rule names in its refusal", () => {
  const op = `operation raise(by: int) { precondition enough: by > 10 }`;

  it("is refused when it is computed from a masked field", async () => {
    const hits = await found(
      `command Q { emp: Emp id }  commandHandler Q(cmd: Q) { let e = Emp.get(cmd.emp)  e.raise(e.pay) }`,
      op,
    );
    expect(hits).toEqual([
      {
        source: "Work/Q",
        message: diagMessage("loom.mask-flow#echoed", { unit: "Q", via: "Emp.pay" }),
      },
      {
        source: "Work/Q",
        message: diagMessage("loom.mask-flow#refused", { unit: "Q", via: "Emp.pay" }),
      },
    ]);
  });

  it("is refused behind a gate that judges another principal", async () => {
    const hits = await found(
      `command Q { emp: Emp id }  commandHandler Q(cmd: Q) {
        with currentUser = cause { let e = Emp.get(cmd.emp)  if ${HR} { e.raise(e.pay) } }
      }`,
      op,
    );
    expect(hits.map((h) => h.source)).toEqual(["Work/Q", "Work/Q"]);
  });

  it("is admitted when it is not, or when the caller is held to the mask", async () => {
    expect(
      await found(
        `command Q { emp: Emp id }  commandHandler Q(cmd: Q) { let e = Emp.get(cmd.emp)  e.raise(e.rate) }`,
        op,
      ),
    ).toEqual([]);
    expect(
      await found(
        `command Q { emp: Emp id }  commandHandler Q(cmd: Q) requires ${HR} { let e = Emp.get(cmd.emp)  e.raise(e.pay) }`,
        op,
      ),
    ).toEqual([]);
  });
});

describe("a value object whose rule names its values in its refusal", () => {
  const cash = `valueObject Cash {
    amount: int
    derived twice: int = amount * 2
    invariant RULE
  }`;
  const cut = (value: string, gate = "") =>
    `operation cut(by: int): int ${gate} { let c = Cash { amount: ${value} }  return 1 }`;
  const named = "notNegative: amount >= 0";

  it.each([
    ["read directly", named],
    ["read through its derived", "twicePositive: twice >= 0"],
  ])("is refused when it is built from a masked field, %s", async (_, rule) => {
    const hits = await found(cash.replace("RULE", rule), cut("pay - by"));
    // The operation, and the generated handler that calls it.
    const by = (slug: "echoed" | "refused", unit: string) => ({
      source: `Work/${unit}`,
      message: diagMessage(`loom.mask-flow#${slug}`, { unit, via: "Emp.pay" }),
    });
    expect(hits).toEqual([
      by("echoed", "Emp.cut"),
      by("echoed", "CutEmp"),
      by("refused", "Emp.cut"),
    ]);
  });

  it.each([
    ["the value is the caller's own", named, cut("by")],
    ["the caller is held to the mask", named, cut("pay - by", `requires ${HR}`)],
    ["the value is accepted", named, cut("exposed(pay - by)")],
  ])("is admitted when %s", async (_, rule, op) => {
    expect(await found(cash.replace("RULE", rule), op)).toEqual([]);
  });
});

it("`exposed(…)` accepts the one answer it is written in", async () => {
  expect(await found(query("bool", "return exposed(e.pay > 1)"))).toEqual([]);
  expect(
    await found(query("Card", "return Card { pay: exposed(e.pay), name: e.badge }")),
  ).toHaveLength(1);
});

describe("a masked column of a projection's row", () => {
  // No aggregate here carries a mask: the column's own is enough.
  const context = `aggregate Desk has crud { name: string  operation use() { emit Used { desk: id, n: 1 } } }
    event Used { desk: Desk id  n: int }
    projection Overview keyed by desk { desk: Desk id  uses: int  cost: int mask unless ${HR}
      on(u: Used) { uses := uses + 1  cost := cost + u.n } }`;
  const refusals = async (handler: string) => {
    const source = `system S {
      roles { hr staff }  user { id: guid  role: string }
      auth { provider: keycloak  enforcement: opt }
      subdomain Core { context Work has handlers { ${context} ${handler} } }
      api WorkApi has routes(of: Core)
      storage pg { type: postgres }  resource state { for: Work, kind: state, use: pg }
      deployable d { platform: node contexts: [Work] dataSources: [state] serves: WorkApi port: 4000 auth: required }
    }`;
    const { model: ast, errors } = await parseString(source);
    expect(errors).toEqual([]);
    return validateLoomModel(toLoomModel(ast)).flatMap((d) =>
      d.code === "loom.mask-flow" ? [d.message] : [],
    );
  };
  const one = (type: string, answer: string, gate = "") =>
    `query Q { desk: Desk id }  queryHandler Q(q: Q): ${type} ${gate} { let b = Overview.get(q.desk)  return ${answer} }`;

  it.each([
    ["taken off the row", one("int", "b.cost")],
    ["compared", one("bool", "b.cost > 5")],
    [
      "taken off a list",
      "query Q { }  queryHandler Q(q: Q): int { let rows = Overview.all()  return rows.sum(b => b.cost) }",
    ],
  ])("is refused %s", async (_, handler) => {
    expect(await refusals(handler)).toEqual([
      diagMessage("loom.mask-flow#result", { unit: "Q", via: "Overview.cost" }),
    ]);
  });

  it.each([
    ["the row itself, which its serializer redacts", one("Overview", "b")],
    ["another column", one("int", "b.uses")],
    ["a caller held to the mask", one("int", "b.cost", `requires ${HR}`)],
  ])("admits %s", async (_, handler) => {
    expect(await refusals(handler)).toEqual([]);
  });
});

describe("a copy of a computed value", () => {
  const made = "function made(p: int): V = V { n: p, m: 0 }";
  const copied = (changes: string, answer: string, returns: string) =>
    query(
      returns,
      `let c = Card { pay: e.pay, name: e.name }  let d = (e.rate > 0 ? c : Card { pay: e.pay, name: "x" }) with { ${changes} }  return ${answer}`,
    );
  it.each([
    ["a hidden field it keeps", copied('name: "y"', "d.pay", "int?"), 1],
    ["the whole of it", copied('name: "y"', "d", "Card"), 1],
    ["a hidden value put in", copied("name: e.badge", "d.name", "string"), 1],
    ["the field beside it", copied('name: "y"', "d.name", "string"), 0],
    ["the hidden field replaced", copied("pay: 0", "d", "Card"), 0],
    [
      "one of two clear ones a hidden value chose",
      query(
        "string",
        'let k = Card { pay: 1, name: "k" }  let j = Card { pay: 2, name: "j" }  let d = (e.pay > 5 ? k : j) with { pay: 3 }  return d.name',
      ),
      1,
    ],
    ["one a function built", query("int", "return (e.made(e.pay) with { m: 0 }).n"), 1],
    [
      "one a function built, without it",
      query("int", "return (e.made(e.rate) with { m: 0 }).n"),
      0,
    ],
  ])("%s", async (_what, context, hits) => {
    expect(await found(`valueObject V { n: int  m: int } ${context}`, made)).toHaveLength(hits);
  });
});
