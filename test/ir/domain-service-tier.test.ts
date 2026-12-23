// Unit coverage for `classifyDomainServiceTier` (domain-services.md).
// The tier is DERIVED from the lowered body — pure (no infra) / reading
// (a `repo-read` Call).

import { describe, expect, it } from "vitest";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { classifyDomainServiceTier } from "../../src/ir/util/domain-service-tier.js";
import { buildLoomModel } from "../_helpers/ir.js";

const SRC = `
  context Banking {
    valueObject Cost { amount: decimal currency: string invariant amount >= 0 }
    aggregate Account {
      holder: string
      balance: Cost
      derived label: string = holder
    }
    criterion AccountsByHolder(holder: string) of Account = this.holder == holder

    domainService FeeQuote {
      operation forAmount(amount: Cost): Cost {
        return Cost { amount: amount.amount, currency: amount.currency }
      }
    }
    domainService Registration {
      operation isTaken(holder: string): bool {
        return Account.find(AccountsByHolder(holder)) == null
      }
    }
    domainService Inspect {
      // reads a derived value of a param — stays pure
      operation describe(acct: Account): string {
        return acct.label
      }
    }
  }
`;

async function ctx() {
  const model = await buildLoomModel(SRC);
  return allContexts(model)[0]!;
}

function op(c: Awaited<ReturnType<typeof ctx>>, svc: string) {
  return c.domainServices.find((s) => s.name === svc)!.operations[0]!;
}

describe("classifyDomainServiceTier", () => {
  it("classifies a no-infra service as pure", async () => {
    const c = await ctx();
    expect(classifyDomainServiceTier(op(c, "FeeQuote"))).toBe("pure");
  });

  it("classifies a read-only repository query as reading", async () => {
    const c = await ctx();
    expect(classifyDomainServiceTier(op(c, "Registration"))).toBe("reading");
  });

  it("a derived read on an aggregate param is pure", async () => {
    const c = await ctx();
    expect(classifyDomainServiceTier(op(c, "Inspect"))).toBe("pure");
  });
});
