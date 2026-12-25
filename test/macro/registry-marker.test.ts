// Gate for D-TENANCY-REGISTRY (docs/decisions): the `tenancy using <Registry>`
// block writes `is tenantRegistry` on its registry.  An author does not write
// the marker — a hand-written one is refused, on the registry and anywhere
// else — and `unfold` leaves it to the block.
// Spelling with no wire effect: the marker provides no field, so no booted tier
// observes whether it was applied — the IR's capability list, the refusal and
// the printed unfold text are the only places it shows.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isAggregate } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { diagText } from "../_helpers/diagnostics.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString, parseValid } from "../_helpers/parse.js";

const model = (registryHeader: string, tagHeader = "") => `
  system S {
    user { id: string  tenantId: string }
    subdomain Core {
      tenancy using Org
      context Dir {
        aggregate Org${registryHeader} is optimisticallyConcurrent { name: string }
        aggregate Tag${tagHeader} is optimisticallyConcurrent { label: string }
      }
      context Sales has multitenancy {
        aggregate Note is optimisticallyConcurrent { text: string }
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

async function refusals(source: string): Promise<string[]> {
  const { diagnostics } = await parseString(source);
  return diagnostics
    .filter((d) => String(d.code ?? "") === "loom.tenant-registry-authored")
    .map(diagText);
}

describe("the tenancy block writes `is tenantRegistry` on its registry", () => {
  it("marks the registry, and only the registry", async () => {
    expect(await capsOf(model(""))).toEqual({ Org: ["tenantRegistry"], Tag: [], Note: [] });
    expect(await refusals(model(""))).toEqual([]);
  });

  it("refuses `is tenantRegistry` written on the registry itself", async () => {
    expect(await refusals(model(" is tenantRegistry"))).toEqual([
      "aggregate 'Org' applies `tenantRegistry` by hand.  The registry is named by the tenancy: " +
        "write `tenancy using Org { … }` in its subdomain, and drop `is tenantRegistry` — the " +
        "block writes the marker on its registry.",
    ]);
  });

  it("refuses `is tenantRegistry` written on another aggregate", async () => {
    expect(await refusals(model("", " is tenantRegistry"))).toHaveLength(1);
  });

  it("unfold leaves the marker to the block, and its text re-parses clean", async () => {
    const parsed = await parseValid(model(""));
    const org = AstUtils.streamAllContents(parsed).find((n) => isAggregate(n) && n.name === "Org");
    const printed = printStructural(org!);
    expect(printed).toMatch(/^aggregate Org is optimisticallyConcurrent\b[^{]*\{/);
    expect(printed).not.toContain("tenantRegistry");
    const reparsed = model("").replace("aggregate Org { name: string }", printed);
    expect(await capsOf(reparsed)).toEqual({ Org: ["tenantRegistry"], Tag: [], Note: [] });
  });
});
