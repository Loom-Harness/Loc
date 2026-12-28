// Generator coverage for `domainService` on the TS / Hono backend
// (domain-services.md, v1 Shape A): a context's `services.ts` file emits an
// exported namespace of pure functions, and a member call from an aggregate
// operation renders as `Pricing.quote(...)`.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";

const SRC = `
  context Sales {
    error CouponExpired { code: string }
    aggregate Customer { tier: string }
    aggregate Cart {
      subtotal: money
      operation reprice() {
        let total = Pricing.quote(this, this)
      }
    }

    domainService Pricing {
      operation quote(cart: Cart, customer: Cart): money {
        return cart.subtotal
      }
      operation applyCoupon(price: money): money or CouponExpired {
        return price
      }
    }
  }
`;

describe("typescript generator — domainService", () => {
  it("emits erasable module-level functions behind an exported const in domain/services.ts", async () => {
    const files = await generateBackendFiles(SRC, "node");
    const services = nodeFile(files, "domain/services.ts");
    expect(services).toBeDefined();
    expect(services!).not.toContain("namespace");
    expect(services!).toContain("export const Pricing = {");
    expect(services!).toContain("  quote: pricingQuote,");
    expect(services!).toContain(
      "function pricingQuote(cart: ReadOnlyCart, customer: ReadOnlyCart)",
    );
    // The or-union return reuses the exception-less union shape.
    expect(services!).toMatch(/ApplyCoupon\(price: Decimal\):.*type: "CouponExpired"/s);
  });

  it("renders a domain-service member call as Pricing.quote(...)", async () => {
    const files = await generateBackendFiles(SRC, "node");
    // The aggregate file carries the lowered call site.
    const cart = nodeFile(files, "domain/cart.ts")!;
    expect(cart).toContain("Pricing.quote(");
  });

  it("names a function so that no other service and no let of its own hides it", async () => {
    const files = await generateBackendFiles(
      `context Rates {
        domainService Tax { operation rateAll(x: int): int { return x + 10 } }
        domainService TaxRate { operation all(x: int): int { return x + 20 } }
        domainService Rating {
          operation premium(x: int): int { return x + 1 }
          operation quote(x: int): int {
            let ratingPremium = premium(x)
            return ratingPremium
          }
        }
      }`,
      "node",
    );
    const services = nodeFile(files, "domain/services.ts")!;
    const load = new Function(
      "checkedInt",
      `${ts.transpile(services.replace(/^import .*$/gm, "").replaceAll("export const", "const"))}; return { Rating, Tax, TaxRate };`,
    ) as (
      checkedInt: (value: number) => number,
    ) => Record<string, Record<string, (x: number) => number>>;
    const { Rating, Tax, TaxRate } = load((value) => value);
    expect(Rating!.quote!(1)).toBe(2);
    expect([Tax!.rateAll!(1), TaxRate!.all!(1)]).toEqual([11, 21]);
  });
});
