// ---------------------------------------------------------------------------
// Java backend — `reading`-tier `domainService` (domain-services.md rev. 4,
// Slice 1).  A service whose body runs read-only repository queries
// (`Accounts.find(AccountsByHolder(holder))`, lowered to a `repo-read` Call) becomes a Spring
// `@Service` bean with one constructor-injected `<Aggregate>Repository` per
// read-repo; the read methods carry `@Transactional(readOnly = true)` and the
// `repo-read` arm renders against the injected field
// (`accountRepository.runFindAllByAccountsByHolder(holder)`).  The orchestrating workflow
// constructor-injects the service bean and calls it as an INSTANCE call
// (`registration.isEmailAvailable(source)`).  A PURE service (no read-repos)
// stays the static utility class — BYTE-IDENTICAL to the pre-rev.4 shell.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { javaFile } from "../../_helpers/java-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system Banking {
  subdomain Accounts {
    context Accounts {
      valueObject Cost {
        amount: decimal
        currency: string
        invariant amount >= 0
      }
      aggregate Account is optimisticallyConcurrent, has crud {
        holder: string
        balance: Cost
      }
      criterion AccountsByHolder(holder: string) of Account = this.holder == holder
      // reading tier — read-only repo query, orchestrated by a workflow.
      domainService Registration {
        operation isEmailAvailable(holder: string): bool {
          return Account.find(AccountsByHolder(holder)) == null
        }
      }
      // pure tier — no infrastructure; stays byte-identical.
      domainService FeeQuote {
        operation forAmount(amount: Cost): Cost {
          return Cost { amount: amount.amount, currency: amount.currency }
        }
      }
      command CreateAccount { holder: string  balance: Cost }
      commandHandler CreateAccount(cmd: CreateAccount): Account id {
        let o = Account.create(holder: cmd.holder, balance: cmd.balance)
        return o.id
      }

      workflow RegisterAccount transactional: default {
        create(source: string, dest: string, balance: Cost) {
          precondition Registration.isEmailAvailable(source)
          send CreateAccount { holder: dest, balance: balance }
        }
      }
      response AccountResponse { holder: string, balance: Cost, rowVersion: int }
    }
  }
  storage primary { type: postgres }
  resource accountsState { for: Accounts, kind: state, use: primary }
  deployable api {
    platform: java
    contexts: [Accounts]
    dataSources: [accountsState]
    port: 8080
    serves: none
}
}
`;

const ROOT = "api/src/main/java/com/loom/api";

async function files(): Promise<Map<string, string>> {
  return generateSystemFiles(withPlurals(SRC));
}

describe("java generator — reading-tier domainService", () => {
  it("emits the reading service as a @Service bean with an injected repository", async () => {
    const svc = javaFile(await files(), `${ROOT}/domain/services/Registration.java`);
    expect(svc).toBeDefined();
    expect(svc!).toContain("@Service");
    expect(svc!).toContain("public class Registration {");
    // Constructor-injected repository, one per read-repo.
    expect(svc!).toContain("private final AccountRepository accountRepository;");
    expect(svc!).toContain("public Registration(AccountRepository accountRepository) {");
    expect(svc!).toContain("this.accountRepository = accountRepository;");
    // The repository interface sits in the service's own package: no import.
    expect(svc!).toContain("package com.loom.api.accounts.domain;");
    expect(svc!).not.toContain("import com.loom.api.accounts.domain.AccountRepository;");
    // Read-only transaction on the read method.
    expect(svc!).toContain("@Transactional(readOnly = true)");
    // It is an INSTANCE method, not static.
    expect(svc!).toContain("public boolean isEmailAvailable(String holder) {");
    expect(svc!).not.toContain("public static boolean isEmailAvailable");
  });

  it("injects the reading service into the workflow and calls it as an instance call", async () => {
    const wf = javaFile(await files(), `${ROOT}/application/workflows/AccountsWorkflows.java`)!;
    // Constructor-injected bean (field name lowerFirst(service)).
    expect(wf).toContain("private final Registration registration;");
    expect(wf).toContain("AccountsWorkflows(Registration registration, AccountsBus accountsBus)");
    expect(wf).toContain("this.registration = registration;");
    expect(wf).toContain("import com.loom.api.accounts.domain.Registration;");
    // Instance call at the use site (inside the precondition guard) — the
    // rendered call is the instance form, not the static `Registration.…`.
    // (The DomainException message echoes the source text `Registration.is…`,
    // so assert on the rendered guard condition specifically.)
    expect(wf).toContain("if (!(registration.isEmailAvailable(source)))");
    expect(wf).not.toContain("if (!(Registration.isEmailAvailable(source)))");
  });
});
