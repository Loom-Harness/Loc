// A construction that leaves fields out is lowered with every field: the default, or
// `null` for an optional one.  `V { }` leaves out all of them, wherever it is written; that
// each position compiles is the compile sweep's (`filledCells`).

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const loomOf = async (members: string) => {
  const { model, errors } = await parseString(
    `system S { subdomain D { context C has handlers { ${members} } } }`,
  );
  expect(errors).toEqual([]);
  return enrichLoomModel(lowerModel(model));
};

describe("a value object built with no fields", () => {
  it("is given each default, and null where a field is optional", async () => {
    const loom = await loomOf(`valueObject V { w: string = "a"  n: int?  }
      aggregate T is optimisticallyConcurrent { v: V = V { } }`);
    const field = loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!.fields[0]!;
    expect(field.default).toMatchObject({
      callKind: "value-object-ctor",
      argNames: ["w", "n"],
      args: [{ lit: "string", value: "a" }, { lit: "null" }],
    });
  });

  it("shows an applier the clock its inner default reads", async () => {
    const loom = await loomOf(`valueObject Stamp { at: datetime = now() }
      valueObject Outer { n: int  s: Stamp = Stamp { } }
      event Made { t: T id }
      aggregate T persistedAs: eventLog {
        o: Outer?
        create(n: int) { emit Made { t: id } }
        apply(e: Made) { o := Outer { n: 1 } }
      }`);
    expect(validateLoomModel(loom).map((d) => d.code)).toContain("loom.applier-impure-call");
  });
});
