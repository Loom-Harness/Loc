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

describe("a reserved name in any declaration position", () => {
  const inContext = (decl: string) => `system S { subdomain D { context C { ${decl} } } }`;
  const refused: Record<string, string> = {
    "an aggregate named like a planned primitive": inContext("aggregate Calendar { n: int }"),
    "an enum named like a planned primitive": inContext("enum Step { One }"),
    "an entity named like a planned primitive": inContext(
      "aggregate A { steps: Step[]  entity Step { n: int } }",
    ),
    "an aggregate named like a planned macro": inContext("aggregate tree { n: int }"),
    "a criterion named like a planned type": inContext(
      "aggregate A { n: int }  criterion map() of A = n > 1",
    ),
    "a value object named like the planned weekday": inContext("valueObject Weekday { n: int }"),
    "an enum named like the planned time of day": inContext("enum TimeOfDay { Morning }"),
    "an aggregate named like the planned time zone": inContext("aggregate TimeZone { n: int }"),
    "a component named like a planned type":
      'system S { ui Web { framework: react  component Recurrence() { body: Text { "c" } } } }',
    "a capability named like a planned primitive":
      "system S { capability Calendar { n: int } subdomain D { context C { aggregate A { n: int } } } }",
  };
  for (const [what, src] of Object.entries(refused)) {
    it(`refuses ${what}`, async () => {
      expect(await codes(src)).toEqual(["loom.reserved-type-name"]);
    });
  }

  it.each([
    ["auditable", "timestamped"],
    ["audited", "changeAudited"],
    ["crudish", "crud"],
  ])("refuses the retired word `%s`, naming `%s`", async (word, replacement) => {
    for (const src of [
      inContext(`aggregate ${word} { n: int }`),
      `system S { capability ${word} { n: int } subdomain D { context C { aggregate A { n: int } } } }`,
    ]) {
      const { diagnostics } = await parseString(src);
      const errors = diagnostics.filter((d) => d.severity === 1);
      expect(errors).toHaveLength(1);
      expect(errors[0]!.message).toContain(replacement);
    }
  });

  it("leaves a planned macro's domain noun, a page and a member alone", async () => {
    const src = `system S {
      subdomain D { context Invoicing { aggregate Booking { map: int  text: string } } }
      ui Web { framework: react  page Board { route: "/" body: Text { "b" } } }
    }`;
    expect((await codes(src)).filter((c) => c === "loom.reserved-type-name")).toEqual([]);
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
