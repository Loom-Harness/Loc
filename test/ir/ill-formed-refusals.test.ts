// Two wrong-or-fine models that used to read as compiler defects: a criterion
// calling its candidate's function is a well-formed predicate, and a fold that
// reads an aggregate is impure.

import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

const codes = async (src: string): Promise<string[]> =>
  (await validate(src)).diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");

describe("a criterion calling its candidate's function", () => {
  it("is well formed", async () => {
    const src = `system S { subdomain D { context C { aggregate Thing { n: int  function big(): bool = n > 3 }
      criterion A of Thing = big() } } }`;
    expect(await codes(src)).toEqual([]);
  });
});

describe("a fold reading an aggregate", () => {
  it("is refused as impure, not as a defect", async () => {
    const src = `system S { subdomain D { context C {
      aggregate T has crud { n: int  operation go() { emit Went { t: id } } }
      event Went { t: T id }
      channel Ch { carries: Went  retention: ephemeral }
      projection P keyed by t { t: T id  n: int  on(e: Went) { let x = T.get(e.t)  n := x.n } } } } }`;
    expect(await codes(src)).toEqual(["loom.projection-fold-impure"]);
  });
});
