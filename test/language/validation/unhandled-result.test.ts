// Gate for D-FAILURE-MODEL (docs/decisions).
// `loom.unhandled-result`: an `A or E` result whose `E` is an `error` must be
// matched, or bound and read.  Returning it unmatched is `loom.return-error`.

import { describe, expect, it } from "vitest";
import { lspCodes } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

const ctx = (members: string, extra = "") => `
context C {
  error InsufficientCredit { available: money }
  payload Receipt { amount: money }
  aggregate Account has crud {
    balance: money
    operation withdraw(amt: money): Account or InsufficientCredit {
      if amt > balance { fail InsufficientCredit { available: balance } }
      balance := balance - amt
      return this
    }
    operation receipt(amt: money): Account or Receipt { return this }
    ${members}
  }
  ${extra}
}`;

async function codes(members: string, extra = ""): Promise<string[]> {
  const { diagnostics } = await parseString(ctx(members, extra), { validate: true });
  return lspCodes(diagnostics);
}

const CODE = "loom.unhandled-result";

describe("loom.unhandled-result", () => {
  it.each([
    ["a call statement in an operation", "operation drain(amt: money) { withdraw(amt) }"],
    ["a `this.` call statement", "operation drain(amt: money) { this.withdraw(amt) }"],
    ["an unread `let`", "operation drop(amt: money) { let r = withdraw(amt) }"],
  ])("refuses %s", async (_what, op) => {
    expect(await codes(op)).toEqual([CODE]);
  });

  it("refuses a call statement in a workflow body", async () => {
    const wf = `workflow Pay { create(id: Account id, amt: money) {
      let a = Account.get(id)
      a.withdraw(amt)
    } }`;
    expect(await codes("", wf)).toEqual([CODE]);
  });

  it("refuses a domain-service call statement", async () => {
    const svc = `domainService Pricing { operation probe(x: int): int or InsufficientCredit { return x } }
    workflow Pay { create(x: int) { Pricing.probe(x) } }`;
    expect(await codes("", svc)).toEqual([CODE]);
  });

  it.each([
    [
      "a result matched into an answer",
      `operation pass(amt: money): Account or InsufficientCredit {
        let r = withdraw(amt)
        match r { Account a => { return this }  InsufficientCredit e => { fail e } }
      }`,
    ],
    ["a union with no `error` variant", "operation note(amt: money) { receipt(amt) }"],
    [
      "a `let` handled by a statement `match`",
      `operation settle(amt: money) {
        let r = withdraw(amt)
        match r {
          Account a => { balance := a.balance }
          InsufficientCredit e => { balance := e.available }
        }
      }`,
    ],
  ])("admits %s", async (_what, op) => {
    expect(await codes(op)).toEqual([]);
  });

  it("leaves a statement a macro synthesized to the macro", async () => {
    // `handlers` mints `o.withdraw(…)` for the operation's handler.
    const { diagnostics } = await parseString(
      ctx("").replace("context C {", "context C has handlers {"),
      { validate: true },
    );
    expect(lspCodes(diagnostics)).not.toContain(CODE);
  });
});
