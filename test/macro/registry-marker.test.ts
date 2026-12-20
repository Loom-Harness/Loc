// The `tenancy using <Registry>` block writes `is tenantRegistry` on its
// registry (#7190).  An author does not write the marker; `unfold` shows it.
// Spelling with no wire effect: the marker provides no field, so no booted tier
// observes whether it was applied — the IR's capability list and the printed
// unfold text are the only places it shows.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isAggregate } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseValid } from "../_helpers/parse.js";

const model = (registryHeader: string) => `
  system S {
    user { id: string  tenantId: string }
    subdomain Core {
      tenancy using Org
      context Dir {
        aggregate Org${registryHeader} { name: string }
        aggregate Tag { label: string }
      }
      context Sales has multitenancy {
        aggregate Note { text: string }
      }
    }
  }
`;

async function capsOf(source: string): Promise<Record<string, string[]>> {
  const ir = await buildLoomModel(source);
  const out: Record<string, string[]> = {};
  for (const sys of ir.systems)
    for (const sub of sys.subdomains)
      for (const ctx of sub.contexts)
        for (const agg of ctx.aggregates)
          out[agg.name] = agg.capabilities.filter((c) => c === "tenantRegistry");
  return out;
}

describe("the tenancy block writes `is tenantRegistry` on its registry", () => {
  it("marks the registry, and only the registry", async () => {
    expect(await capsOf(model(""))).toEqual({ Org: ["tenantRegistry"], Tag: [], Note: [] });
  });

  it("applies the marker once when the header already names it (unfold's output re-parses)", async () => {
    expect(await capsOf(model(" is tenantRegistry"))).toEqual({
      Org: ["tenantRegistry"],
      Tag: [],
      Note: [],
    });
  });

  it("unfold prints the written marker as an `is` item", async () => {
    const parsed = await parseValid(model(""));
    const org = AstUtils.streamAllContents(parsed).find((n) => isAggregate(n) && n.name === "Org");
    expect(printStructural(org!)).toMatch(/^aggregate Org is tenantRegistry \{/);
  });
});
