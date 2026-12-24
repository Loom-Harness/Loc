// The built-in names planned after version 1 are reserved now (#7656): a user
// declaration that takes one is refused under the code that already refuses
// the shipped names.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

async function codes(src: string) {
  const { diagnostics } = await parseString(src);
  return diagnostics.filter((d) => d.severity === 1).map((d) => `${d.code ?? d.message}`);
}

describe("planned built-in names", () => {
  it("refuses a component named like a planned primitive", async () => {
    const src = `system S {
      ui Web {
        framework: react
        component Calendar() { body: Text { "c" } }
      }
    }`;
    expect(await codes(src)).toContain("loom.component-shadows-stdlib");
  });

  it("refuses a capability named like a planned stdlib macro", async () => {
    const src = `system S {
      capability retained { origin: string }
      subdomain D { context C { aggregate A { n: int } } }
    }`;
    expect(await codes(src)).toContain("loom.capability-shadowed-by-macro");
  });

  it("refuses a type named like a planned built-in type", async () => {
    const src = `system S { subdomain D { context C {
      valueObject Recurrence { every: int }
    } } }`;
    expect(await codes(src)).toContain("loom.reserved-type-name");
  });
});

describe("retired macro names", () => {
  for (const [old, replacement, src] of [
    [
      "shareable",
      "sharing",
      `system S { subdomain D { context C { aggregate A is tenantOwned has shareable { n: int } } } }`,
    ],
    [
      "scaffoldDisclosures",
      "disclosuresHandler",
      `system S { subdomain D { context C has scaffoldDisclosures(of: A) { aggregate A { n: int } } } }`,
    ],
    [
      "scaffoldDisclosuresApi",
      "disclosuresRoute",
      `system S { subdomain D { context C { aggregate A { n: int } } } api X has scaffoldDisclosuresApi(of: A) }`,
    ],
    [
      "softDeleteByDefault",
      "softDelete",
      `system S { subdomain D { context C has softDeleteByDefault { aggregate A { n: int } } } }`,
    ],
  ] as const) {
    it(`refuses \`${old}\`, naming \`${replacement}\``, async () => {
      const { diagnostics } = await parseString(src);
      const d = diagnostics.find((x) => x.code === "loom.removed-macro-name");
      expect(d?.message).toContain(replacement);
    });
  }
});
