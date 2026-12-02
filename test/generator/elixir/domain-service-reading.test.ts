// Generator coverage for the `reading`-tier `domainService` on the Phoenix /
// Elixir (vanilla Ecto) backend — domain-services.md rev. 4, Slice 1.
//
// Elixir is the structural OUTLIER (sim §2.5, decision B — ambient `Repo`):
//   - a PURE service op stays a standalone `<App>.Domain.Services.<Name>`
//     module fn (byte-identical to the pre-rev.4 shell), but
//   - a single-context READING service op lowers to a CONTEXT FUNCTION on its
//     aggregate's context module (`Api.Accounts.is_email_available/1`) so it
//     has the ambient `Repo` — there is NO read-port handle to thread.
//   - the body's repo read renders against the sibling context-facade
//     criterion retrieval (`run_find_all_by_accounts_by_holder_account/1`),
//     taking the first row of `{:ok, rows}`.
//   - the orchestrating workflow's call site has NO handle argument
//     (`Context.is_email_available(source)`).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

/** A Banking system with a `reading` service (`Registration.isEmailAvailable`,
 *  reads `Accounts.find(AccountsByHolder(..))`), a `pure` service (`FeeQuote`), and a
 *  workflow calling the reading service in a precondition.  Params are
 *  `source`/`dest` per the slice-1 convention (`from`/`to` are reserved). */
const SRC = `
system Banking {
  subdomain Accounts {
    context Accounts {
      valueobject Money {
        amount: decimal
        currency: string
        invariant amount >= 0
      }
      aggregate Account with crudish {
        holder: string
        balance: Money
      }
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
        create(source: string, dest: Money) {
          precondition Registration.isEmailAvailable(source)
          let acct = Account.create(holder: source, balance: dest)
        }
      }
    }
  }
  storage primary { type: postgres }
  resource accountsState { for: Accounts, kind: state, use: primary }
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Accounts]
    dataSources: [accountsState]
    port: 4000
  }
}
`;

/** The same system, with a reading service that binds the BUILT-IN `getById`
 *  and dereferences the binding.  `getById` is contractually NON-NULL — it
 *  throws rather than returning absent ("Use getById (throws → 404)", the remedy
 *  `loom.handler-load-nullable-unsupported#domain-service` prescribes), and
 *  `repoReadResultType` types it as a bare entity, not `T?`.
 *
 *  Elixir routes it to the context facade's `find_by_id`, which DOES signal
 *  absence (`{:error, :not_found}`), so flattening that to `nil` contradicted
 *  the contract and handed `one.holder` a nil to dereference — a KeyError at
 *  RUNTIME, with nothing catching it at compile time (the shape .NET at least
 *  fails on as CS8602).  It must raise instead. */
const GETBYID_SRC = SRC.replace(
  `      domainService FeeQuote {`,
  `      domainService Lookup {
        operation holderOf(a: Account id): string {
          let one = Accounts.get(a)
          return one.holder
        }
      }
      domainService FeeQuote {`,
);

function bySuffix(f: Map<string, string>, suffix: string): string {
  const key = [...f.keys()].find((k) => k.endsWith(suffix));
  if (!key) throw new Error(`no generated file ending in ${suffix}`);
  return f.get(key)!;
}

function maybeBySuffix(f: Map<string, string>, suffix: string): string | undefined {
  const key = [...f.keys()].find((k) => k.endsWith(suffix));
  return key ? f.get(key) : undefined;
}

describe("phoenix vanilla — reading-tier domainService (domain-services.md rev. 4)", () => {
  it("places a single-context reading op as a CONTEXT FUNCTION, not a Domain.Services module", async () => {
    const files = await generateSystemFiles(SRC);

    // A reading-only service emits NO standalone Domain.Services module.
    expect(maybeBySuffix(files, "domain/services/registration.ex")).toBeUndefined();

    // It lands on the aggregate's context module instead.
    const context = bySuffix(files, "/accounts.ex");
    expect(context).toContain("def is_email_available(holder) do");
    // No Domain.Services prefix inside the context fn.
    expect(context).not.toContain("Domain.Services.Registration");
  });

  it("renders the repo read against the ambient context find fn, unwrapping {:ok, value}", async () => {
    const files = await generateSystemFiles(SRC);
    const context = bySuffix(files, "/accounts.ex");
    // `Accounts.find(AccountsByHolder(holder)) == null` → is_nil over the
    // first row of the sibling criterion retrieval's context fn (ambient Repo);
    // an empty list (or an error) is the absent `nil`.
    expect(context).toContain("run_find_all_by_accounts_by_holder_account(holder)");
    expect(context).toContain("{:ok, [value | _]} -> value");
    expect(context).toContain("_ -> nil");
    expect(context).toContain("is_nil(");
    // No read-port handle param — the ambient Repo is free (decision B).
    expect(context).toMatch(/def is_email_available\(holder\) do/);
  });

  it("keeps a PURE service op as a standalone Domain.Services module (byte-identical shell)", async () => {
    const files = await generateSystemFiles(SRC);
    const fee = bySuffix(files, "domain/services/fee_quote.ex");
    expect(fee).toContain("defmodule Api.Domain.Services.FeeQuote do");
    expect(fee).toContain("def for_amount(amount) do");
    // The pure shell is exactly the pre-rev.4 standalone-module shape — no
    // ambient-Repo / context-fn machinery leaks into a pure service.
    expect(fee).not.toContain("by_holder");
    expect(fee).not.toContain("Repo");
    // The `amount` read is `Decimal.cast`-wrapped and the `currency` read is
    // not: a `money`/`decimal` field inside a value object arrives as a
    // jsonb-decoded FLOAT, where the same type in its own column arrives as
    // `%Decimal{}` (sweep F-029).  The coercion sits at the READ, not at the
    // consumer, because the read is what lies about the type — narrowing it to
    // "reads that feed Decimal arithmetic" would leave `Decimal.compare`, a
    // `@spec`-narrowed helper and every future consumer broken the same way.
    expect(
      fee,
    ).toBe(`# Auto-generated — stateless pure-calculator domain service (domain-services.md).
defmodule Api.Domain.Services.FeeQuote do
  @moduledoc false

  @spec for_amount(map()) :: map()
  def for_amount(amount) do
    %{amount: (case Decimal.cast(Map.get(amount, :amount, Map.get(amount, "amount"))) do {:ok, dec} -> dec; _ -> Map.get(amount, :amount, Map.get(amount, "amount")) end), currency: Map.get(amount, :currency, Map.get(amount, "currency"))}
  end
end
`);
  });

  it("raises on an absent getById instead of flattening it to nil", async () => {
    const files = await generateSystemFiles(GETBYID_SRC);
    const context = bySuffix(files, "/accounts.ex");
    expect(context).toContain("def holder_of(a) do");
    // The absent arm RAISES — `Ecto.NoResultsError` is what the sibling
    // load-or-raise facade seams (`get_<agg>!`, `destroy_<agg>!`) already raise,
    // and the generated shell maps a `Plug.Exception` 4xx straight through
    // (`Ecto.NoResultsError` -> 404), so "throws → 404" holds here too.
    expect(context).toContain("_ -> raise Ecto.NoResultsError, queryable: Api.Accounts.Account");
    // The defect shape: the getById read must NOT flatten absence to nil.
    expect(context).not.toMatch(
      /case get_account\(a\) do\n\s*\{:ok, value\} -> value\n\s*_ -> nil/,
    );
  });

  it("leaves a T? read's nil-unwrap alone — only getById is contractually non-null", async () => {
    // `find(AccountsByHolder(..))` reads `Account?`, so it is legitimately nullable: the
    // `{:ok, [value | _]} -> value / _ -> nil` unwrap feeding `is_nil(...)` is correct
    // and must stay byte-identical.  Only the getById arm raises.
    const context = bySuffix(await generateSystemFiles(GETBYID_SRC), "/accounts.ex");
    const byHolder = context.slice(context.indexOf("def is_email_available"));
    expect(byHolder).toContain("by_holder_account(holder)");
    expect(byHolder.slice(0, byHolder.indexOf("end\n"))).not.toContain("raise Ecto.NoResultsError");
  });

  it("calls the reading service from the workflow with NO handle argument", async () => {
    const files = await generateSystemFiles(SRC);
    const wf = bySuffix(files, "workflows/register_account.ex");
    // The call site names the context fn directly (aliased `Context`), passing
    // only the user arg — no read-port handle, no Domain.Services prefix.
    expect(wf).toContain("Context.is_email_available(source)");
    expect(wf).not.toContain("Domain.Services.Registration");
    expect(wf).not.toContain("is_email_available(accounts");
  });
});
