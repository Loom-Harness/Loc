// An OUTER binding changed inside a `for-each` body persists.
//
// `computeSaves` (`src/ir/lower/lower-members.ts`) collects the rows a body
// changes from its nested bodies too: a handler that loads `main` and charges it
// inside a loop over other accounts saves the loop's own row per iteration and
// `main` at the exit.

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";

const SRC = `
  context Billing {
    aggregate Account has crud {
      balance: decimal
      operation charge(amount: decimal) { balance := balance - amount }
    }
    criterion Owing of Account = balance > 0

    command ChargeAll { main: Account id }
    commandHandler ChargeAll(cmd: ChargeAll) {
      let main = Account.get(cmd.main)
      for a in Account.all(Owing) {
        a.charge(1)
        main.charge(1)
      }
    }
  }
`;

describe("typescript generator — outer binding changed inside a for-each persists", () => {
  it("saves the loop's own row per iteration and the outer one at the exit", async () => {
    const src = (await generateBackendFiles(SRC, "node")).get("billing/dispatch.ts")!;
    expect(src).toBeDefined();
    const inLoop = src.indexOf(".save(changedA);");
    expect(inLoop).toBeGreaterThan(src.indexOf("await chargeAccount(work, main"));
    expect(src.indexOf(".save(changedMain);")).toBeGreaterThan(inLoop);
  });
});
