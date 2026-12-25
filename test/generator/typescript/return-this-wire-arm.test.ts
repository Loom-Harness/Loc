// String tier (the defect is a tsc error on the emitted domain file, which no
// booted tier observes without a compile): `return this` into an operation's
// own union arm must build the arm from the aggregate's wire projection, so a
// provenanced field is the `{ value, lineage }` carrier the arm's type declares
// and not the raw domain value.
import { describe, expect, it } from "vitest";
import { generateBackendFromSource } from "../../_helpers/generate.js";

const SOURCE = `
system R {
  subdomain S {
    context C has handlers {
      error Gone { code: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        stock: int
        total: int provenanced
        operation ship(): Order or Gone {
          if stock == 0 { fail Gone { code: "x" } }
          stock := stock - 1
          return this
        }
      }
    }
  }
  storage primary { type: postgres }
  resource state { for: C, kind: state, use: primary }
  deployable d { platform: node  contexts: [C]  dataSources: [state]  port: 4000   serves: none
}
}`;

describe("return this into the aggregate's union arm", () => {
  it("folds the provenanced carrier", async () => {
    const files = await generateBackendFromSource(SOURCE, "node");
    const order = [...files].find(([k]) => k.endsWith("/order.ts") && k.includes("c/"))?.[1] ?? "";
    expect(order).toContain("total: { value: this.total, lineage: this.totalProvenance ?? null }");
    expect(order).not.toContain("total: this.total,");
  });
});
