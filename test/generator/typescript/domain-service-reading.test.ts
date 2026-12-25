// Generator coverage for the `reading` tier of `domainService` on the TS / Hono
// backend (domain-services.md rev. 4, Slice 1 — the trailblazer).
//
// A `reading`-tier operation runs read-only repository queries (lowered to
// `repo-read` Calls).  Its generated declaration gains a READ-PORT parameter per
// repository it reads (`accounts: AccountRepository`), the body renders the read
// against that handle (`await accounts.findByHolder(holder)`),
// and the orchestrating workflow supplies the handle at the call site.  A
// PURE-tier service stays byte-identical (no port, no `async`, no `await`).

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const READING_SRC = `
  context Banking {
    valueObject Cost { amount: decimal currency: string }
    aggregate Account has crud {
      holder: string
      balance: Cost
    }
    criterion AccountsByHolder(holder: string) of Account = this.holder == holder
    domainService Registration {
      operation isEmailAvailable(holder: string): bool {
        return Account.find(AccountsByHolder(holder)) == null
      }
    }
    domainService FeeQuote {
      operation forAmount(amount: Cost): Cost {
        return Cost { amount: amount.amount, currency: amount.currency }
      }
    }
    workflow RegisterAccount transactional {
      create(holder: string, balance: Cost) {
        precondition Registration.isEmailAvailable(holder)
        send CreateAccountCommand { holder: holder, balance: balance }
      }
    }
  }
`;

describe("typescript generator — domainService reading tier", () => {
  it("declares a read-repo parameter and renders the read against it", async () => {
    const files = await generateBackendFiles(withPlurals(READING_SRC), "node");
    const services = files.get("banking/services.ts")!;
    expect(services).toBeDefined();
    // Reading op: read-repo param ahead of the user param, `async`, `Promise<…>`.
    // The handle is typed against the domain-side PORT (audit S7), NOT the
    // concrete infra repository.
    expect(services).toContain(
      "async function registrationIsEmailAvailable(accounts: AccountRepositoryPort, holder: string): Promise<boolean>",
    );
    // The `repo-read` arm renders against the threaded handle, await-wrapped.
    expect(services).toContain(
      "return ((await accounts.findByHolder(holder))[0] ?? null) === null;",
    );
    // The PORT is imported from the domain layer — the concrete repository
    // module (`<agg>.repository`) is NOT (that backward edge is the S7 defect).
    expect(services).toContain('import type { AccountRepositoryPort } from "./repository-ports";');
    expect(services).not.toContain(".repository");
  });

  it("keeps the PURE-tier operation byte-identical (no port, no async, no await)", async () => {
    const services = (await generateBackendFiles(withPlurals(READING_SRC), "node")).get(
      "banking/services.ts",
    )!;
    // FeeQuote takes no read-repo, is a plain `function`, returns the
    // value directly — the pure-tier shell unchanged by the reading slice.
    expect(services).toContain("export const FeeQuote = {");
    // Plain `export function` (not `async`), value return (not `Promise<…>`),
    // and no read-repo repository in the signature — the pure-tier shell.
    expect(services).toContain("function feeQuoteForAmount(amount: Cost): Cost {");
    expect(services).not.toContain("async function feeQuoteForAmount");
    expect(services).not.toMatch(/feeQuoteForAmount\([^)]*Repository/);
  });

  it("wires the read-repo handle at the workflow call site", async () => {
    const wf = (await generateBackendFiles(withPlurals(READING_SRC), "node")).get(
      "host/workflows.ts",
    )!;
    expect(wf).toBeDefined();
    // The workflow constructs the read-repo repo even though its own body never
    // reads it directly, and supplies it ahead of the user args, await-wrapped.
    expect(wf).toContain(
      "const accounts = new AccountRepository(ambientWork(tx, deferredEvents));",
    );
    expect(wf).toContain("(await Registration.isEmailAvailable(accounts, holder))");
    // The service namespace is imported into the workflow file.
    expect(wf).toContain('import { Registration } from "./services";');
  });
});

// Byte-identical guard: a PURE-only service's emitted `services.ts` must be
// EXACTLY what the pre-reading-slice emitter produced (no port-import line, no
// async).  This pins the "only `reading` services get handles" constraint.
describe("typescript generator — pure domainService stays byte-identical", () => {
  const PURE_SRC = `
    context Sales {
      error CouponExpired { code: string }
      aggregate Customer { tier: string }
      aggregate Cart { subtotal: money }
      domainService Pricing {
        operation quote(cart: Cart, customer: Customer): money {
          return cart.subtotal
        }
        operation applyCoupon(price: money): money or CouponExpired {
          return price
        }
      }
    }
  `;

  it("emits no read-repo import and no async for a pure-only context", async () => {
    const services = (await generateBackendFiles(withPlurals(PURE_SRC), "node")).get(
      "sales/services.ts",
    )!;
    expect(services).toContain(
      "function pricingQuote(cart: ReadOnlyCart, customer: ReadOnlyCustomer): Decimal {",
    );
    expect(services).not.toContain("Repository");
    expect(services).not.toContain("async");
    expect(services).not.toContain("await");
  });
});
