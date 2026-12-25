// A value assertion on a domain call: the domain refuses by throwing, which
// happens while `expect`'s argument is evaluated, so the emitted test calls
// through `valueOfCall` and the failure names the assertion.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";

const SRC = `
context Banking {
  aggregate Account has crud {
    balance: int

    operation withdraw(amount: int): int {
      precondition amount <= balance
      return balance - amount
    }

    test "withdraws" {
      let acct = Account.create(balance: 100)
      expect(acct.withdraw(1000)).toBe(1)
      expect(acct.balance).toBe(100)
    }
  }
}
`;

async function testFile(): Promise<string> {
  const files = await generateBackendFiles(SRC, "node");
  const hit = [...files].find(([p]) => p.endsWith("account.test.ts"));
  return hit![1];
}

describe("node unit tests — a value assertion on a domain call", () => {
  it("calls through `valueOfCall`, and a plain read does not", async () => {
    const out = await testFile();
    expect(out).toContain(
      'expect(valueOfCall(() => acct.withdraw(1000), "expect(<call>).toBe(1)")).toBe(1);',
    );
    expect(out).toContain("expect(acct.balance).toBe(100);");
  });

  it("the emitted helper fails a refused call with the assertion and the refusal", async () => {
    const out = await testFile();
    const helper = /^function valueOfCall[\s\S]*?^\}/m.exec(out)![0];
    const js = ts.transpileModule(helper, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const valueOfCall = new Function(`${js}; return valueOfCall;`)() as (
      call: () => unknown,
      assertion: string,
    ) => unknown;

    expect(valueOfCall(() => 7, "expect(<call>).toBe(1)")).toBe(7);
    expect(() =>
      valueOfCall(() => {
        throw new RangeError("balance too low");
      }, "expect(<call>).toBe(1)"),
    ).toThrow("expect(<call>).toBe(1) was not reached: the call threw RangeError: balance too low");
  });
});
