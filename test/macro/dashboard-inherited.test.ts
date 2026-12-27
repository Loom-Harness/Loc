// The dashboard scaffold sums the numeric fields a subtype inherits, not only
// the ones it declares.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";

const source = `
system S {
  subdomain D {
    context C has handlers, dashboard {
      abstract aggregate Unit is optimisticallyConcurrent { rent: money }
      aggregate Flat extends Unit is optimisticallyConcurrent, has crud { beds: int }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, inheritanceUsing: { Unit: sharedTable } }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;

describe("dashboard over an inheritance subtype", () => {
  it("sums the inherited columns beside its own", async () => {
    const files = await generateSystemFiles(withPlurals(source));
    const reads = [...files].find(([p]) => p.endsWith("/query-projections.store.ts"))![1];
    expect(reads).toContain("rentSum: sum(schema.units.rent)");
    expect(reads).toContain("bedsSum: sum(schema.units.beds)");
  });
});
