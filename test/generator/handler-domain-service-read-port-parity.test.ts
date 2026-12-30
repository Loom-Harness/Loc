// A `reading`-tier domain service called from an EXPLICIT
// `commandHandler`/`queryHandler`, on all five backends — M-T5.14 (ledger
// `M-T5.14-reading-service-readport-not-threaded`, issue #2649).
//
// `domain-services.md` rev. 4 gives a `reading` operation a HANDLE to the
// repositories it reads, and makes the ORCHESTRATOR supply it.  The handle's
// shape is per-backend and that is the whole reason this stayed broken:
//
//   node / python  leading read-repo PARAMETERS (`isHolderFree(accounts, holder)`)
//   dotnet / java  the service is an injected OBJECT that holds its own repos
//                  (`_registration.IsHolderFreeAsync(...)` / `registration.isHolderFree(...)`)
//   elixir         no handle at all — the reading op is a CONTEXT FUNCTION, so
//                  it has the ambient `Repo` (`C.is_holder_free(holder)`)
//
// Every WORKFLOW emitter wired its own shape.  The explicit-handler emitters
// wired NONE of them, and each failed differently while looking the same in the
// `.ddd`: .NET emitted `Registration.IsHolderFree(...)` — a static member the
// DI'd `sealed class` does not have, with no `using` — java the same against a
// `@Service` bean, and elixir named `D.Domain.Services.Registration`, a module
// that is not emitted for a reading op (its fn lives on the context facade), so
// the handler compiled and then raised `UndefinedFunctionError` on first call.
//
// TWO THINGS THIS ASSERTS THAT A CALL-SITE CHECK WOULD NOT:
//
//  1. The PURE control.  A pure service has zero ports, so its call must stay
//     the static/module shape with no handle and no `await`.  A fix that routed
//     every service call through the injected bean would be a different silent
//     break, and it would pass a reading-only test.  The pure half also caught a
//     SECOND defect on java and .NET: the handler had no import/using for the
//     static class either, so `FeeQuote.forAmount(amount)` was "cannot find
//     symbol" / CS0103 in a handler while the identical call compiled in a
//     workflow.
//  2. The DECLARATION side, per backend — the premise.  If the service did not
//     actually declare the handle, the call-site assertions would be pinning
//     agreement between two wrong things.
//
// node is the CONTROL: it already threaded the ports, and its expectations are
// written from the emitted text before the fix, so a regression there fails here
// too.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string) => `
system RP {
  subdomain D {
    context C has handlers {
      aggregate Account has crud {
        holder: string
        balance: int = 0
        unique (holder)
      }
      aggregate Ledger has crud {
        code: string
        unique (code)
      }
      // PURE — params only, no repository read: zero ports (the control).
      domainService FeeQuote {
        operation forAmount(amount: int): int {
          return amount
        }
      }
      // READING — one port.
      domainService Registration {
        operation isHolderFree(holder: string): bool {
          return Account.findBy(holder: holder) == null
        }
      }
      // READING over TWO distinct repositories — two ports / one bean holding
      // two repos, depending on the backend's handle shape.
      domainService Audit {
        operation bothFree(holder: string, code: string): bool {
          return Account.findBy(holder: holder) == null and Ledger.findBy(code: code) == null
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
  deployable d { platform: ${platformSource(platform)}, contexts: [C], dataSources: [st], serves: A, port: 4000 }
}

language Domain { term Account { plural: Accounts } term Ledger { plural: Ledgers } }
`;

interface Expectation {
  /** Path suffix of the file carrying the `CheckHolder` handler body. */
  readonly oneHandler: string;
  /** Path suffix of the file carrying the `CheckBoth` handler body. */
  readonly twoHandler: string;
  /** Path suffix of the file carrying the `QuoteFee` (pure) handler body. */
  readonly pureHandler: string;
  /** The one-port READING call, as emitted at the handler call site. */
  readonly oneCall: string;
  /** The two-port READING call. */
  readonly twoCall: string;
  /** The PURE call — no handle, no await. */
  readonly pureCall: string;
  /** What makes the reading service reachable from the handler: an injected
   *  field + ctor, a module alias, or a repository handle constructed in scope. */
  readonly reach: readonly string[];
  /** The pure service's own reachability (an import / using / module path). */
  readonly pureReach: string;
  /** The DECLARATION of the one-port reading op — the premise. */
  readonly declaration: string;
  /** Path suffix of the file carrying that declaration. */
  readonly declaredIn: string;
}

const EXPECTED: Record<string, Expectation> = {
  node: {
    oneHandler: "d/c/dispatch.ts",
    twoHandler: "d/c/dispatch.ts",
    pureHandler: "d/c/dispatch.ts",
    oneCall: "await Registration.isHolderFree(accounts, q.holder)",
    twoCall: "await Audit.bothFree(accounts, ledgers, q.holder, q.code)",
    pureCall: "FeeQuote.forAmount(request.amount)",
    reach: ["Registration", "Audit"],
    pureReach: "FeeQuote",
    declaration:
      "async function registrationIsHolderFree(accounts: AccountRepositoryPort, holder: string): Promise<boolean> {",
    declaredIn: "d/c/services.ts",
  },
  dotnet: {
    oneHandler: "d/Application/Handlers/CheckHolderHandler.cs",
    twoHandler: "d/Application/Handlers/CheckBothHandler.cs",
    pureHandler: "d/Application/Handlers/QuoteFeeHandler.cs",
    oneCall: "await _registration.IsHolderFreeAsync(query.Holder, cancellationToken)",
    twoCall: "await _audit.BothFreeAsync(query.Holder, query.Code, cancellationToken)",
    pureCall: "FeeQuote.ForAmount(query.Amount)",
    reach: [
      "using D.C.Domain.Services;",
      "private readonly Registration _registration;",
      "public CheckHolderHandler(Registration registration)",
    ],
    pureReach: "using D.C.Domain.Services;",
    declaration: "public async Task<bool> IsHolderFreeAsync(string holder",
    declaredIn: "d/Domain/Services/Registration.cs",
  },
  java: {
    oneHandler: "/CheckHolderHandler.java",
    twoHandler: "/CheckBothHandler.java",
    pureHandler: "/QuoteFeeHandler.java",
    oneCall: "registration.isHolderFree(holder)",
    twoCall: "audit.bothFree(holder, code)",
    pureCall: "FeeQuote.forAmount(amount)",
    reach: [
      "import com.loom.d.c.domain.Registration;",
      "private final Registration registration;",
      "public CheckHolderHandler(Registration registration) {",
    ],
    pureReach: "import com.loom.d.c.domain.FeeQuote;",
    declaration: "public boolean isHolderFree(String holder) {",
    declaredIn: "/Registration.java",
  },
  elixir: {
    oneHandler: "d/lib/d/c/handlers/check_holder.ex",
    twoHandler: "d/lib/d/c/handlers/check_both.ex",
    pureHandler: "d/lib/d/c/handlers/quote_fee.ex",
    oneCall: "C.is_holder_free(holder)",
    twoCall: "C.both_free(holder, code)",
    // Elixir's PURE shape IS the fully-qualified module — no alias, because the
    // pure op really is emitted onto `Domain.Services`.
    pureCall: "D.Domain.Services.FeeQuote.for_amount(amount)",
    reach: ["alias D.C\n"],
    pureReach: "D.Domain.Services.FeeQuote",
    declaration: "def is_holder_free(holder) do",
    declaredIn: "d/lib/d/c.ex",
  },
};

async function filesFor(platform: string): Promise<Map<string, string>> {
  return await generateSystemFiles(src(platform));
}

function pick(all: Map<string, string>, suffix: string): string {
  const key = dotnetPaths(all, suffix)[0];
  expect(key, `${suffix} not emitted`).toBeDefined();
  return all.get(key as string) as string;
}

describe("a reading domain service called from an explicit handler — all five backends", () => {
  for (const [platform, e] of Object.entries(EXPECTED)) {
    describe(platform, () => {
      it("the service DECLARES its handle — the premise, not an assumption", async () => {
        expect(pick(await filesFor(platform), e.declaredIn)).toContain(e.declaration);
      });

      it("the one-port reading call is reachable and correctly shaped", async () => {
        const all = await filesFor(platform);
        const body = pick(all, e.oneHandler);
        expect(body, "the reading call is not in its backend's shape").toContain(e.oneCall);
        for (const r of e.reach) {
          expect(body, `the handler cannot reach the service: missing ${r}`).toContain(r);
        }
      });

      it("the two-port reading call carries both handles", async () => {
        expect(pick(await filesFor(platform), e.twoHandler)).toContain(e.twoCall);
      });

      it("a PURE service call takes no handle and no await", async () => {
        const body = pick(await filesFor(platform), e.pureHandler);
        expect(body).toContain(e.pureCall);
        expect(body, "a pure call must not be awaited").not.toMatch(
          /await\s+(FeeQuote\.|_feeQuote|feeQuote\.)/,
        );
        expect(body, "the pure class is named but unreachable").toContain(e.pureReach);
      });
    });
  }

  // The sweep, over the axis the bug travels on (a reachability obligation).
  // Per backend: every emitted file that NAMES a domain-service symbol must also
  // carry the thing that makes it resolvable in that language.  The defect was
  // invisible file-by-file precisely because the emitter supplied NOTHING — there
  // was no partially-right case to notice — so the sweep counts what it scanned.
  const REACH_RULE: Record<
    string,
    { population: RegExp; offender: (path: string, content: string) => string[] }
  > = {
    dotnet: {
      population: /\b(FeeQuote|Registration|Audit)\b/,
      offender: (path, content) =>
        ["FeeQuote", "Registration", "Audit"]
          .filter((svc) => new RegExp(`\\b${svc}\\b`).test(content))
          // Reachable three ways: the `using`, being IN the namespace, or a
          // fully-qualified reference (`Program.cs` registers the bean that way).
          .filter(
            (svc) =>
              !/using D\.C\.Domain\.Services;|namespace D\.C\.Domain\.Services;/.test(content) &&
              !new RegExp(`D\\.C\\.Domain\\.Services\\.${svc}\\b`).test(content),
          )
          .map((svc) => `${path}: ${svc}`),
    },
    java: {
      population: /\b(FeeQuote|Registration|Audit)\b/,
      offender: (path, content) =>
        ["FeeQuote", "Registration", "Audit"]
          .filter((svc) => new RegExp(`\\b${svc}\\b`).test(content))
          .filter(
            (svc) =>
              !new RegExp(`import com\\.loom\\.d\\.c\\.domain\\.${svc};`).test(content) &&
              !/package com\.loom\.d\.c\.domain;/.test(content),
          )
          .map((svc) => `${path}: ${svc}`),
    },
    elixir: {
      // Every file that names ANY of the three services' functions — the
      // population has to be the fn names, because the reading ops are
      // deliberately NOT reachable by module name at all.
      population: /is_holder_free|both_free|for_amount|Domain\.Services/,
      offender: (path, content) =>
        // A reading op named on `Domain.Services` is the original defect: that
        // module is emitted for PURE ops only, so the call raises
        // `UndefinedFunctionError` at runtime out of code that compiles.
        ["Registration", "Audit"]
          .filter((svc) => content.includes(`D.Domain.Services.${svc}`))
          .map((svc) => `${path}: D.Domain.Services.${svc} (reading op — no such module)`),
    },
  };

  for (const [platform, rule] of Object.entries(REACH_RULE)) {
    it(`${platform}: no emitted file names a domain service it cannot reach`, async () => {
      const all = await filesFor(platform);
      const offenders: string[] = [];
      let scanned = 0;
      for (const [path, content] of all) {
        if (path.startsWith(".loom/")) continue;
        if (!rule.population.test(content)) continue;
        scanned++;
        offenders.push(...rule.offender(path, content));
      }
      expect(
        scanned,
        "the sweep found no file naming a service — it would be vacuous",
      ).toBeGreaterThan(1);
      expect(offenders, "these files name a domain service they cannot resolve").toEqual([]);
    });
  }
});
