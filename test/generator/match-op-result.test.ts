// `let r = a.withdraw(x)` matched in a command handler, on the four backends
// that render it.  The call binds its result;
// the success arm saves the mutated aggregate at its end (publishing what it
// drained, as every save does) and the error arm saves nothing.  EF Core and
// JPA track the loaded entity, so their error arm detaches it through the
// repository's `Discard` / `discard`, which exists only for an aggregate some
// body drops; node and python write only on an explicit save.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOURCE = (platform: string) => `
system Bank {
  subdomain D {
    context Ledger has handlers {
      error Insufficient { needed: int }
      aggregate Account has crud {
        owner: string
        balance: int
        operation withdraw(amt: int): int or Insufficient {
          balance := balance - amt
          return balance
        }
      }
      command Charge { accountId: Account id  amt: int }
      commandHandler Charge(cmd: Charge) {
        let a = Account.get(cmd.accountId)
        let r = a.withdraw(cmd.amt)
        match r {
          Insufficient e => { notFound }
          else => { }
        }
      }
    }
  }
  api A has routes(of: D) {
    httpStatus Insufficient -> 409
    route POST "/accounts/{accountId}/charge" send Ledger.Charge
  }
  storage primary { type: postgres }
  resource st { for: Ledger, kind: state, use: primary }
  deployable d { platform: ${platformSource(platform)}, contexts: [Ledger], dataSources: [st], serves: A, port: 4000 }
}
`;

const cache = new Map<string, Promise<Map<string, string>>>();
function filesOf(platform: string): Promise<Map<string, string>> {
  let hit = cache.get(platform);
  if (!hit) {
    hit = generateSystemFiles(withPlurals(SOURCE(platform)));
    cache.set(platform, hit);
  }
  return hit;
}

async function fileOf(platform: string, suffix: string): Promise<string> {
  const files = await filesOf(platform);
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`${platform}: no file ending ${suffix}`);
  return hit[1];
}

/** `lines` appear in `src` consecutively, each trimmed of its indent. */
function expectBlock(src: string, lines: string[]): void {
  const trimmed = src.split("\n").map((l) => l.trim());
  const at = trimmed.findIndex((_, i) => lines.every((l, j) => trimmed[i + j] === l));
  expect(at, `block not found:\n${lines.join("\n")}`).toBeGreaterThan(-1);
}

describe("matched op result — node", () => {
  it("the command handler saves in the success-only `else`", async () => {
    const src = await fileOf("node", "d/ledger/dispatch.ts");
    expectBlock(src, ["default: {", "await accounts.save(changedA);", "break;", "}"]);
  });
});

describe("matched op result — dotnet", () => {
  it("the command handler detaches in the error arm and saves in the other", async () => {
    const src = await fileOf("dotnet", "/ChargeHandler.cs");
    expectBlock(src, ["var r = a.Withdraw(command.Amt);", "switch (r)", "{"]);
    expectBlock(src, ["case intOrInsufficient_Insufficient e:", "{", "_accounts.Discard(a);"]);
    expectBlock(src, ["await _accounts.SaveAsync(a, cancellationToken);", "break;"]);
  });
});

describe("matched op result — java", () => {
  it("the command handler detaches in the error arm and saves in the other", async () => {
    const src = await fileOf("java", "/ChargeHandler.java");
    expectBlock(src, ["var r = a.withdraw(amt);", "switch (r) {"]);
    expectBlock(src, [
      "case intOrInsufficient_Insufficient e -> {",
      "accountRepository.discard(a);",
    ]);
    expectBlock(src, ["default -> {", "accountRepository.save(a);"]);
    expect(src).toContain("import com.loom.d.ledger.domain.intOrInsufficient_Insufficient;");
  });
});

describe("matched op result — python", () => {
  it("the command handler saves in the other arm only", async () => {
    const src = await fileOf("python", "app/application/charge.py");
    expectBlock(src, ["r = a.withdraw(amt)", 'if r["type"] == "Insufficient":']);
    expectBlock(src, ["else:", "await accounts.save(a)"]);
  });
});
