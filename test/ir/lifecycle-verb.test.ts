// Gate for D-LIFECYCLE-VERB (docs/decisions): a named action is routed under its own
// name, also when the dictionary declares a plural for that name.

import { expect, it } from "vitest";
import { canonicalCreate, canonicalDestroy } from "../../src/ir/util/canonical-lifecycle.js";
import { deriveContextOperations } from "../../src/ir/util/derived-operations.js";
import { buildLoomModel } from "../_helpers/ir.js";

it("routes a named action under its name, and an unnamed one under none", async () => {
  const model = await buildLoomModel(`
system S {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order {
        subject: string
        create(subject: string) { subject := subject }
        operation cancel() { subject := "x" }
        destroy { }
      }
    }
  }
  api SalesApi has routes(of: Sales)
}
language Sales { term Order { plural: Orders } term cancel { plural: cancellations } }
`);
  const ctx = model.systems[0]!.subdomains[0]!.contexts[0]!;
  const paths = deriveContextOperations(ctx).map((o) => `${o.method.toUpperCase()} ${o.path}`);
  expect(paths).toContain("POST /api/orders/{id}/cancel");
  expect(paths.filter((p) => p.includes("cancellations"))).toEqual([]);
  expect(canonicalCreate(ctx.aggregates[0])?.canonical).toBe(true);
  expect(canonicalDestroy(ctx.aggregates[0])?.canonical).toBe(true);
});
