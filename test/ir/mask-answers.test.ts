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
  `queryHandler Q(emp: Emp id): ${returns} ${header} { let e = Emp.get(emp)  ${body} }`;
const command = (returns: string, body: string) =>
  `commandHandler Q(emp: Emp id): ${returns} { let e = Emp.get(emp)  ${body} }`;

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
    ["an error's field", `operation grade(): int or TooLow { return TooLow { cost: pay } }`],
    [
      "an error's field, through a let",
      `operation grade(): int or TooLow { let c = pay  return TooLow { cost: c } }`,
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

describe("a refusal may depend on a masked value", () => {
  it.each([
    [
      "which error an `if` answers",
      `operation bid(to: int): int or TooLow { if to < pay { return TooLow { cost: to } } return to }`,
    ],
    [
      "which error a `match` answers",
      `operation bid(to: int): int or TooLow { return match { to < pay => TooLow { cost: to } else => to } }`,
    ],
    [
      "which of several errors",
      `operation bid(to: int): int or TooLow or FarTooLow {
        return match { to < pay / 2 => FarTooLow { asked: to }  to < pay => TooLow { cost: to }  else => to }
      }`,
    ],
    [
      "which error a `match` in an arm answers",
      `operation bid(to: int): int or TooLow or FarTooLow {
        return match {
          to < 5 => match { to < pay / 2 => FarTooLow { asked: to }  else => TooLow { cost: to } }
          else => to
        }
      }`,
    ],
    [
      "a refusal whose `match` answers only errors",
      `operation bid(to: int): int or TooLow or FarTooLow {
        return match {
          to < pay => match { to < 5 => FarTooLow { asked: to }  else => TooLow { cost: to } }
          else => to
        }
      }`,
    ],
    [
      "whether a `match` in an arm refuses",
      `operation bid(to: int): int or TooLow {
        return match { to < 5 => match { to < pay => TooLow { cost: to } else => to } else => 0 }
      }`,
    ],
    ["a precondition", `operation bid(to: int): int { precondition to >= pay  return to }`],
  ])("%s is admitted", async (_what, members) => {
    expect(await found("", members)).toEqual([]);
  });

  it("a value chosen between two after the refusal is still refused", async () => {
    const hits = await found(
      "",
      `operation bid(to: int): int or TooLow {
        return match { to < pay => TooLow { cost: to }  pay > 5 => 1  else => 2 }
      }`,
    );
    expect(hits.map((h) => h.source)).toContain("Work/Emp.bid");
  });

  it("a value a `match` in an arm chooses is still refused", async () => {
    const hits = await found(
      "",
      `operation bid(to: int): int or TooLow {
        return match { to < 5 => match { to < 0 => TooLow { cost: to } pay > 5 => 1 else => 2 } else => 0 }
      }`,
    );
    expect(hits.map((h) => h.source)).toContain("Work/Emp.bid");
  });

  it("an error a `match` in an arm fills from a masked field is still refused", async () => {
    const hits = await found(
      "",
      `operation bid(to: int): int or TooLow {
        return match { to < 5 => match { to < 0 => TooLow { cost: pay } else => to } else => 0 }
      }`,
    );
    expect(hits.map((h) => h.source)).toContain("Work/Emp.bid");
  });

  it("a handler passing the refusal on answers nothing of the masked value", async () => {
    expect(
      await found(
        command(
          "int or TooLow",
          "let r = e.bid(4)  return match r { int v => v  TooLow t => TooLow { cost: t.cost } }",
        ),
        `operation bid(to: int): int or TooLow { if to < pay { return TooLow { cost: to } } return to }`,
      ),
    ).toEqual([]);
  });
});

describe("an argument a rule names in its refusal", () => {
  const op = `operation raise(by: int) { precondition enough: by > 10  rate := by }`;

  it("is refused when it is computed from a masked field", async () => {
    const hits = await found(
      `commandHandler Q(emp: Emp id) { let e = Emp.get(emp)  e.raise(e.pay) }`,
      op,
    );
    expect(hits).toEqual([
      {
        source: "Work/Q",
        message: diagMessage("loom.mask-flow#echoed", { unit: "Q", via: "Emp.pay" }),
      },
    ]);
  });

  it("is refused behind a gate that judges another principal", async () => {
    const hits = await found(
      `commandHandler Q(emp: Emp id) {
        with currentUser = cause { let e = Emp.get(emp)  if ${HR} { e.raise(e.pay) } }
      }`,
      op,
    );
    expect(hits.map((h) => h.source)).toEqual(["Work/Q"]);
  });

  it("is admitted when it is not, or when the caller is held to the mask", async () => {
    expect(
      await found(`commandHandler Q(emp: Emp id) { let e = Emp.get(emp)  e.raise(e.rate) }`, op),
    ).toEqual([]);
    expect(
      await found(
        `commandHandler Q(emp: Emp id) requires ${HR} { let e = Emp.get(emp)  e.raise(e.pay) }`,
        op,
      ),
    ).toEqual([]);
  });
});

it("`exposed` on the field accepts every answer of it", async () => {
  expect(
    await found(query("bool", "return e.open > 1"), `open: int exposed mask unless ${HR}`),
  ).toEqual([]);
});
