// A declaration at the model root gets the checks the same declaration gets
// inside a context.  Each row is one defect, written in both places.

import { describe, expect, it } from "vitest";
import { validate } from "../../_helpers/versioned.js";

const model = (root: string, inContext: string) => `${root}
system M {
  subdomain D { context C {
    aggregate Item has crud { n: int }
    ${inContext}
  } }
}`;

const errors = async (source: string) =>
  (await validate(source)).diagnostics.filter((d) => d.severity === "error").map((d) => d.code);

/** A defective declaration that may stand in either place, and its code. */
const EITHER_PLACE: Record<string, [string, string]> = {
  "a repeated rule name": [
    "valueObject V { n: int  invariant dup: n >= 0  invariant dup: n <= 9 }",
    "loom.rule-name-duplicate",
  ],
  "a non-bool invariant": ["valueObject V { n: int  invariant n + 1 }", "loom.invariant-not-bool"],
  "a non-bool field check": [
    "valueObject V { n: int check n + 1 }",
    "loom.property-check-not-bool",
  ],
  "a derived of the wrong type": [
    "valueObject V { n: int  derived s: string = n }",
    "loom.derived-type-mismatch",
  ],
  "a read mask on a value object": [
    "valueObject V { n: int mask unless true }",
    "loom.field-mask-on-value-object",
  ],
  "a reserved derived name": [
    'valueObject V { n: int  derived display: string = "v" }',
    "loom.reserved-derived-on-vo",
  ],
  "a repeated payload field": ["payload P { a: int, a: string }", "loom.payload-duplicate-field"],
  "a repeated command field": ["command P { a: int, a: string }", "loom.payload-duplicate-field"],
  "a repeated error field": ["error P { a: int, a: string }", "loom.payload-duplicate-field"],
  "a repeated payload": ["payload P { a: int } payload P { b: int }", "loom.payload-name-conflict"],
  "a payload named like a value object": [
    "valueObject V { n: int }  payload V { a: int }",
    "loom.payload-name-conflict",
  ],
};

describe("a root-level declaration is checked like one in a context", () => {
  for (const [what, [decl, code]] of Object.entries(EITHER_PLACE)) {
    it(what, async () => {
      expect(await errors(model(decl, ""))).toContain(code);
      expect(await errors(model("", decl))).toContain(code);
    });
  }

  it("a value object and an enum of one name", async () => {
    const decl = "valueObject V { n: int }  enum V { a }";
    expect(await errors(model(decl, ""))).toContain("loom.duplicate-enum");
    expect(await errors(model("", decl))).toContain("loom.duplicate-context-type");
  });

  it("a payload named like an enum", async () => {
    const decl = "enum V { a }  payload V { a: int }";
    expect(await errors(model(decl, ""))).toContain("loom.payload-name-conflict");
  });

  it("says nothing about sound root declarations", async () => {
    const sound = `valueObject V { n: int  invariant low: n >= 0  invariant high: n <= 9 }
      enum E { a, b }
      payload P { a: int, b: V }`;
    expect(await errors(model(sound, ""))).toEqual([]);
  });
});
