// A `reading`-tier domain service called from an EXPLICIT handler — M-T5.14's
// python arm (ledger `M-T5.14-reading-service-readport-not-threaded`, issue
// #2649).
//
// `domain-services.md` rev. 4: a `reading` operation declares one read-repo
// repository PARAMETER per repository it reads, and the ORCHESTRATOR supplies
// the handle at the call site.  The workflow builder does; the explicit
// `commandHandler`/`queryHandler` emitter did not — it built its render context
// with no `readRepoArgs` resolver and had no `app.domain.services.*` import line
// at all.  So the emitted handler was wrong three ways at once:
//
//   free = is_holder_free(holder)          # no import  → ruff F821
//                                          # no port    → arity-short
//                                          # no await   → a coroutine, not bool
//
// against `async def is_holder_free(accounts: AccountRepositoryPort, holder: str)`.
//
// The fix reuses the workflow builder's three pieces rather than growing a
// second derivation — `pyReadRepoResolver`, `collectServiceReadRepos` and the
// shared `readReposForOperation` (`src/ir/util/domain-service-read-repos.ts`).
//
// The PURE tier is the control: zero ports, so its call must stay a bare
// synchronous `quote(...)` with no handle and no `await` — a fix that awaited
// every service call would be a different silent break.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const src = `
system RP {
  subdomain D {
    context C has handlers {
      aggregate Account is optimisticallyConcurrent, has crud {
        holder: string
        balance: int = 0
      }
      aggregate Ledger is optimisticallyConcurrent, has crud {
        code: string
      }
      criterion AccountsByHolder(holder: string) of Account = this.holder == holder
      criterion LedgersByCode(code: string) of Ledger = this.code == code
      // PURE — params only, no repository read: zero ports (the control).
      domainService FeeQuote {
        operation forAmount(amount: int): int {
          return amount
        }
      }
      // READING — one port.
      domainService Registration {
        operation isHolderFree(holder: string): bool {
          return Account.find(AccountsByHolder(holder)) == null
        }
      }
      // READING over TWO distinct repositories: two ports, in first-read order,
      // and the handler must construct BOTH — including the one its own body
      // never touches.
      domainService Audit {
        operation bothFree(holder: string, code: string): bool {
          return Account.find(AccountsByHolder(holder)) == null and Ledger.find(LedgersByCode(code)) == null
        }
      }
      query CheckHolder { holder: string }
      queryHandler CheckHolder(q: CheckHolder): bool {
        let free = Registration.isHolderFree(q.holder)
        return free
      }
      query CheckBoth { holder: string  code: string }
      queryHandler CheckBoth(q: CheckBoth): bool {
        let free = Audit.bothFree(q.holder, q.code)
        return free
      }
      query QuoteFee { amount: int }
      queryHandler QuoteFee(request: QuoteFee): int {
        let q = FeeQuote.forAmount(request.amount)
        return q
      }
    }
  }
  api A has routes(of: D) {
    route GET "/check" send C.CheckHolder
    route GET "/check_both" send C.CheckBoth
    route GET "/quote" send C.QuoteFee
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: python, contexts: [C], dataSources: [st], serves: A, port: 4000 }
}
`;

async function files(): Promise<Map<string, string>> {
  return await generateSystemFiles(src);
}

describe("a reading domain service called from an explicit handler (M-T5.14 python)", () => {
  it("no handler module names a function it never imported", async () => {
    // The sweep, over the axis the bug travels on (an import obligation): every
    // emitted handler module, every domain-service function this system
    // declares.  The defect was invisible per-file because the emitter had NO
    // service import line at all — there was no partially-right case to notice.
    const all = await files();
    const serviceFns = ["for_amount", "is_holder_free", "both_free"];
    const offenders: string[] = [];
    let scanned = 0;
    for (const [path, content] of all) {
      if (!/\/app\/\w+\/service\.py$/.test(path)) continue;
      scanned++;
      const body = content.slice(content.indexOf("async def "));
      for (const fn of serviceFns) {
        if (!new RegExp(`\\b${fn}\\(`).test(body)) continue;
        if (!new RegExp(`^from [\\w.]+ import .*\\b${fn}\\b`, "m").test(content)) {
          offenders.push(`${path}: ${fn}`);
        }
      }
    }
    // The three handlers share their context's `service.py`.
    expect(scanned, "no handler modules emitted — the sweep would be vacuous").toBe(1);
    expect(offenders, "these handlers call a service function they never imported").toEqual([]);
  });
});
