// `fail` answers a declared `error`, `return` a success
// (`src/language/validators/fail-statement.ts`).

import { describe, expect, it } from "vitest";
import { lspCodes } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

const ctx = (members: string, operations = "") => `
context C has handlers {
  error Short { needed: int }
  error Refused { reason: string }
  event Drained { acct: Account id }
  aggregate Account has crud {
    bal: int
    operation withdraw(n: int): int or Short {
      if n > bal { fail Short { needed: n - bal } }
      bal := bal - n
      return bal
    }
    ${operations}
  }
  command Take { acct: Account id, n: int }
  ${members}
}`;

async function codes(members: string, operations = ""): Promise<string[]> {
  const { diagnostics } = await parseString(ctx(members, operations), { validate: true });
  return lspCodes(diagnostics);
}

const take = (body: string, result = "int or Refused") =>
  `commandHandler Take(cmd: Take): ${result} { let a = Account.get(cmd.acct)  ${body} }`;

describe("return never answers an error", () => {
  it.each([
    ["a new error", 'return Refused { reason: "x" }'],
    [
      "a bound error",
      "let r = a.withdraw(cmd.n)  match r { int v => { return v }  Short e => { return e } }",
    ],
    [
      "an error leg of a value match",
      'return match { cmd.n > 3 => Refused { reason: "x" }, else => 1 }',
    ],
    ["an unmatched value-or-error result", "let r = a.withdraw(cmd.n)  return r"],
  ])("refuses %s", async (_what, body) => {
    expect(await codes(take(body, "int or Refused or Short"))).toEqual(["loom.return-error"]);
  });

  it("refuses it in an operation, a self-call's result included", async () => {
    expect(
      await codes("", "operation drain(): int or Short { let r = withdraw(bal)  return r }"),
    ).toEqual(["loom.return-error"]);
  });

  it("admits a value match of two successes", async () => {
    expect(
      await codes(
        "",
        'operation kind(): int or string { return match { bal > 1 => 1, else => "x" } }',
      ),
    ).toEqual([]);
  });
});

describe("fail", () => {
  it.each([
    ["ahead of other statements", 'if cmd.n > 3 { fail Refused { reason: "x" } }  return a.bal'],
    [
      "in a match arm other statements follow",
      'let r = a.withdraw(cmd.n)  match r { int v => { }  Short e => { fail Refused { reason: "x" } } }  return a.bal',
    ],
    ["as the body's last answer", 'fail Refused { reason: "x" }'],
  ])("may stand %s", async (_what, body) => {
    expect(await codes(take(body))).toEqual([]);
  });

  it("may end the else of the single-row guard", async () => {
    const h = `query Peek { acct: Account id }  queryHandler Peek(q: Peek): Account or Refused {
      if let a = Account.find(q.acct) { return a } else { fail Refused { reason: "none" } }
    }`;
    expect(await codes(h)).toEqual([]);
  });

  it("answers only a declared error", async () => {
    expect(await codes(take("fail a.bal"))).toEqual(["loom.fail-not-error"]);
    expect(await codes(take("let r = a.withdraw(cmd.n)  fail r"))).toEqual(["loom.fail-not-error"]);
  });

  it("answers only an error the body declares", async () => {
    expect(await codes("", 'operation close() { fail Refused { reason: "x" } }')).toEqual([
      "loom.fail-undeclared",
    ]);
    const reaction = `workflow W {
      acct: Account id
      create(e: Drained) by e.acct { fail Refused { reason: "x" } }
    }`;
    expect(await codes(reaction)).toEqual(["loom.fail-undeclared"]);
  });

  it("ends its block", async () => {
    expect(
      await codes(take('if cmd.n > 3 { fail Refused { reason: "x" }  a.withdraw(1) }  return 1')),
    ).toContain("loom.fail-unreachable");
  });
});
