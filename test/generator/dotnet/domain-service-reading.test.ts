// Reading-tier domain services on the .NET / EF Core backend
// (domain-services.md rev. 4, Slice 1).
//
// A `reading` domainService op runs a read-only repository query (lowered to a
// `repo-read` Call).  On .NET / EF it cannot stay a static class — the read
// needs the scoped repository — so the service becomes a DI'd `sealed class`
// with one constructor-injected `I<Aggregate>Repository` per read-port, and the
// orchestrating workflow handler INJECTS the service (the container threads the
// repo) and calls `await _<svc>.<Op>Async(...)`.  A PURE service stays a
// `public static class` and its call site stays the static `Service.Op(...)` —
// byte-identical to pre-rev.4.
//
// The read-port set is DERIVED (not stamped) by `readPortsForOperation`
// (src/ir/util/domain-service-read-ports.ts), shared with the TS trailblazer.

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateBackendFiles, generateSystemFiles } from "../../_helpers/generate.js";

// A reading service (`Registration.isEmailAvailable` reads
// `Accounts.find(AccountsByHolder(…))`),
// a PURE service (`FeeQuote.forAmount`), and a workflow that calls the reading
// service in a precondition.  Avoids the reserved params `from`/`to`.
const SRC = `
  context Banking {
    valueobject Money { amount: decimal currency: string invariant amount >= 0 }
    aggregate Account with crudish { holder: string balance: Money }
    repository Accounts for Account { }
    criterion AccountsByHolder(holder: string) of Account = this.holder == holder
    domainService Registration {
      operation isEmailAvailable(holder: string): bool {
        return Accounts.find(AccountsByHolder(holder)) == null
      }
    }
    domainService FeeQuote {
      operation forAmount(amount: Money): Money {
        return Money { amount: amount.amount, currency: amount.currency }
      }
    }
    workflow RegisterAccount transactional {
      create(holder: string, balance: Money) {
        precondition Registration.isEmailAvailable(holder)
        let acct = Account.create(holder: holder, balance: balance)
      }
    }
  }
`;

// A PURE-ONLY system (no reading service) used to pin the byte-identical guard:
// the pure service is a static class, the workflow calls it statically, and
// Program.cs registers no domain service.
const PURE_SRC = `
  context Sales {
    valueobject Money { amount: decimal currency: string invariant amount >= 0 }
    aggregate Cart with crudish { total: Money }
    domainService FeeQuote {
      operation forAmount(amount: Money): Money {
        return Money { amount: amount.amount, currency: amount.currency }
      }
    }
    workflow Recompute transactional {
      create(amount: Money) {
        let q = FeeQuote.forAmount(amount)
        let c = Cart.create(total: q)
      }
    }
  }
`;

// A reading service that binds the BUILT-IN `getById` and dereferences the
// binding.  `getById` is contractually NON-NULL — it throws rather than
// returning absent, which is the remedy
// `loom.handler-load-nullable-unsupported#domain-service` prescribes ("Use
// getById (throws → 404)") and what `repoReadResultType` types it as (a bare
// entity, not `T?`).  .NET's read port has no `findById` sibling, so its single
// `Task<T?> GetByIdAsync` member doubles as the load-or-null primitive that
// CQRS query handlers depend on; the contract is therefore upheld at the
// DEREFERENCE, with the same `?? throw` guard the workflow tier already emits.
// Without it `one.Holder` is a CS8602 under `/warnaserror` — the flag the
// repo's own .NET recipe uses (docs/tools.md).
const GETBYID_SRC = `
system Banking {
  subdomain Banking {
    context Banking {
      valueobject Money { amount: decimal currency: string invariant amount >= 0 }
      aggregate Account with crudish { holder: string balance: Money }
      repository Accounts for Account { }
      criterion AccountsByHolder(holder: string) of Account = this.holder == holder
      domainService Lookup {
        operation holderOf(a: Account id): string {
          let one = Accounts.get(a)
          return one.holder
        }
      }
    }
  }
  api BankingApi from Banking
  storage primary { type: postgres }
  resource bankingState { for: Banking, kind: state, use: primary }
  deployable api {
    platform: dotnet
    contexts: [Banking]
    dataSources: [bankingState]
    serves: BankingApi
    port: 4000
  }
}
`;

/** The one generated file ending in `suffix` (system mode prefixes each path
 *  with its deployable directory). */
function bySuffix(f: Map<string, string>, suffix: string): string {
  const text = dotnetFile(f, suffix);
  if (text === undefined) throw new Error(`no generated file ending in ${suffix}`);
  return text!;
}

async function files(): Promise<Map<string, string>> {
  return generateBackendFiles(SRC, "dotnet");
}

describe(".NET generator — reading-tier domainService (domain-services.md rev. 4)", () => {
  it("emits a DI'd sealed class with a constructor-injected repository per read-port", async () => {
    const svc = dotnetFile(await files(), "Domain/Services/Registration.cs");
    expect(svc).toBeDefined();
    // Sealed class, NOT static — EF read needs the scoped repository.
    expect(svc!).toMatch(/public sealed class Registration/);
    expect(svc!).not.toMatch(/public static class Registration/);
    // One injected I<Aggregate>Repository per read-port + a constructor.
    expect(svc!).toMatch(/private readonly IAccountRepository _accounts;/);
    expect(svc!).toMatch(/public Registration\(IAccountRepository accounts\)/);
    expect(svc!).toMatch(/_accounts = accounts;/);
    // The repository interface namespace is imported.
    expect(svc!).toMatch(/using \w+\.Banking\.Domain\.Accounts;/);
  });

  it("renders the repo-read against the injected handle in an async Task method", async () => {
    const svc = dotnetFile(await files(), "Domain/Services/Registration.cs")!;
    // Reading op → `public async Task<bool>` + a trailing CancellationToken,
    // method name carries the .NET `Async` suffix.
    expect(svc).toMatch(
      /public async Task<bool> IsEmailAvailableAsync\(string holder, CancellationToken cancellationToken = default\)/,
    );
    // The `repo-read` Call (`Accounts.find(AccountsByHolder(holder))`) renders
    // against the injected `_accounts` field — the criterion's retrieval, awaited,
    // its first row taken by list pattern.
    expect(svc).toContain(
      "return ((await _accounts.RunFindAllByAccountsByHolderAsync(holder, cancellationToken: cancellationToken)) switch { [var __first, ..] => __first, _ => null }) == null;",
    );
  });

  it("injects the reading SERVICE into the workflow handler and calls it via the instance", async () => {
    const handler = dotnetFile(await files(), "Application/Workflows/RegisterAccountHandler.cs");
    expect(handler).toBeDefined();
    // The handler injects the reading service (the container threads the repo) —
    // NOT a positionally-passed read-port handle.
    expect(handler!).toMatch(/private readonly Registration _registration;/);
    expect(handler!).toMatch(/Registration registration\)/);
    expect(handler!).toMatch(/_registration = registration;/);
    // Call site routes through the injected instance + async method, awaited,
    // with the handler's cancellationToken threaded through.
    expect(handler!).toMatch(
      /await _registration\.IsEmailAvailableAsync\(command\.Holder, cancellationToken\)/,
    );
    // It must NOT fall back to the static pure-service call shape.
    expect(handler!).not.toMatch(/Registration\.IsEmailAvailable\(/);
  });

  it("registers the reading service in Program.cs DI", async () => {
    const program = dotnetFile(await files(), "Program.cs");
    expect(program).toBeDefined();
    expect(program!).toMatch(
      /builder\.Services\.AddScoped<\w+\.Banking\.Domain\.Services\.Registration>\(\);/,
    );
  });

  it("guards a dereferenced getById read with `?? throw` so it upholds the non-null contract", async () => {
    const svc = bySuffix(await generateSystemFiles(GETBYID_SRC), "Domain/Services/Lookup.cs");
    // The binding is guarded at the read, so the local is genuinely non-null and
    // `one.Holder` is not a CS8602.  `AggregateNotFoundException` maps to 404 in
    // `Api/DomainExceptionFilter.cs`, so "throws → 404" holds literally.
    expect(svc).toMatch(
      /var one = \(await _accounts\.GetByIdAsync\(a, cancellationToken\) \?\? throw new AggregateNotFoundException\(\$"Account \{a\} not found"\)\);/,
    );
    // The un-guarded shape is exactly the defect — pin its absence.
    expect(svc).not.toMatch(/var one = \(await _accounts\.GetByIdAsync\(a, cancellationToken\)\);/);
  });

  it("leaves a find(C)'s nullability alone — only getById is contractually non-null", async () => {
    // `find(C)` is `Account?`, so it is legitimately nullable and must NOT
    // acquire a throw: the `== null` comparison is a valid use of a nullable
    // read.  This is the byte-identical half of the guard.
    const svc = dotnetFile(await files(), "Domain/Services/Registration.cs")!;
    expect(svc).toContain("_ => null }) == null;");
    expect(svc).not.toContain("?? throw");
  });

  it("keeps a PURE service a static class with a static, un-awaited call site (byte-identical)", async () => {
    const svc = dotnetFile(await files(), "Domain/Services/FeeQuote.cs")!;
    // The pure service in the SAME context is unchanged — static class, static method.
    expect(svc).toMatch(/public static class FeeQuote/);
    expect(svc).toMatch(/public static Money ForAmount\(Money amount\)/);
    expect(svc).not.toMatch(/private readonly/);
    expect(svc).not.toMatch(/public FeeQuote\(/);

    // A PURE-ONLY system: the pure call stays the static `Service.Op(...)` form,
    // no service is injected, and Program.cs registers no domain service.
    const pure = await generateBackendFiles(PURE_SRC, "dotnet");
    const pureSvc = dotnetFile(pure, "Domain/Services/FeeQuote.cs")!;
    expect(pureSvc).toMatch(/public static class FeeQuote/);
    const handler = dotnetFile(pure, "Application/Workflows/RecomputeHandler.cs")!;
    expect(handler).toMatch(/var q = FeeQuote\.ForAmount\(command\.Amount\);/);
    expect(handler).not.toMatch(/_feeQuote/);
    expect(handler).not.toMatch(/await FeeQuote/);
    const program = dotnetFile(pure, "Program.cs")!;
    expect(program).not.toMatch(/AddScoped<\w+\.\w+\.Domain\.Services\./);
  });
});
