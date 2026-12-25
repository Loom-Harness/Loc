// An operation that returns its `error` variant leaves no trace
// (D-FAILURE-MODEL): the loaded aggregate is not saved and the events it
// raised are not published. Each backend tests the variant between the
// operation call and its save / publish, so the check must come FIRST in
// the route or handler — a save that runs before the check commits the
// `attempts` bump the failed withdrawal made.
//
// The op raises an event and mutates state BEFORE deciding to fail, so a
// backend that saved or broadcast first would persist both.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** The `if` early return is the shape node/dotnet/java/python accept; Elixir
 *  has no early exit, so its op fails at the tail instead. */
const SOURCE = (platform: string, body: string) => `
system Demo {
  subdomain S { context C has handlers {
    error InsufficientCredit { available: money }
    event Withdrawn { amt: money }
    aggregate Account has crud {
      balance: money
      attempts: int
      operation withdraw(amt: money): Account or InsufficientCredit {
${body}
      }
    }
  } }
  api A has routes(of: S) { httpStatus InsufficientCredit -> 409 }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: ${platformSource(platform)}  contexts: [C]  dataSources: [st]  serves: A }
}
`;

const EARLY = `
        attempts := attempts + 1
        emit Withdrawn { amt: amt }
        if amt > balance { fail InsufficientCredit { available: balance } }
        balance := balance - amt
        return this`;

async function fileOf(platform: string, body: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(SOURCE(platform, body)));
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  if (!hit) throw new Error(`${platform}: no file ending ${suffix}`);
  return hit[1];
}

/** The text between `start` and the next `end` after it. */
function slice(src: string, start: string, end: string): string {
  const from = src.indexOf(start);
  expect(from, `marker ${start}`).toBeGreaterThanOrEqual(0);
  const to = src.indexOf(end, from + start.length);
  return src.slice(from, to < 0 ? undefined : to);
}

function expectBefore(body: string, first: string, then: string): void {
  const a = body.indexOf(first);
  const b = body.indexOf(then);
  expect(a, `missing ${first}`).toBeGreaterThanOrEqual(0);
  expect(b, `missing ${then}`).toBeGreaterThanOrEqual(0);
  expect(a, `${first} must precede ${then}`).toBeLessThan(b);
}

describe("an error variant discards the operation's writes", () => {
  it("node answers the error before repo.save", async () => {
    const src = await fileOf("node", EARLY, "api/c/dispatch.ts");
    const handler = slice(src, "= await withdrawAccount(", "if (handlerResult.type ===");
    // The save sits in the success arm of the variant switch; the error arm
    // saves nothing and the handler then rolls the transaction back.
    const errorArm = slice(handler, 'case "InsufficientCredit": {', "break;");
    expect(errorArm).not.toContain(".save(");
    expect(slice(handler, 'case "Account": {', "break;")).toContain(
      "await accounts.save(changedAccount);",
    );
    const fn = slice(src, "export async function dispatchWithdrawAccountCommand(", "\n}\n");
    // Thrown inside the transaction, so neither the write nor its event stays.
    expectBefore(fn, "await work.transaction(async (work) => {", "throw rollback;");
    expectBefore(fn, "throw rollback;", "\n  })");
  });

  it("python answers the error before repo.save", async () => {
    const src = await fileOf("python", EARLY, "api/app/http/account_routes.py");
    const route = slice(src, "result = found.withdraw(", "\n\n");
    expectBefore(route, 'result["type"] == "InsufficientCredit"', "await repo.save(found");
  });

  it("dotnet's handler returns the error before SaveAsync", async () => {
    const handler = await fileOf("dotnet", EARLY, "Commands/WithdrawHandler.cs");
    expectBefore(
      handler,
      "if (result is global::Api.C.Domain.Accounts.AccountOrInsufficientCredit_InsufficientCredit) return result;",
      "await _repo.SaveAsync(aggregate",
    );
  });

  it("java returns the error, rollback-only, before save and publishEvents", async () => {
    const src = await fileOf("java", EARLY, "/AccountService.java");
    const method = slice(src, "var result = aggregate.withdraw(", "\n    }\n");
    expectBefore(
      method,
      "result instanceof com.loom.api.c.domain.AccountOrInsufficientCredit_InsufficientCredit",
      "repository.save(aggregate)",
    );
    expectBefore(method, "setRollbackOnly()", "return result;");
    expectBefore(method, "return result;", "publishEvents(aggregate)");
  });
});
