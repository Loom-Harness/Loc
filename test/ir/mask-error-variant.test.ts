// `loom.field-mask-error-variant`: a declared error answers its fields to the
// caller it refuses, so none may be built from a masked value.  The refusal is
// an absence claim, so no booted tier carries it.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

const model = (body: string) => `
system S {
  user { id: string  role: string }
  subdomain Sub {
    context C has handlers {
      error TooLow { cost: int }
      aggregate Product {
        price: int
        cost: int mask unless currentUser.role == "hr"
        derived margin: int = price - cost
      }
      ${body}
    }
  }
}`;

async function refused(body: string): Promise<number> {
  const loom = await buildLoomModelUnchecked(
    model(body),
    "the refused models are this test's subject",
  );
  return validateLoomModel(loom).filter((d) => d.code === "loom.field-mask-error-variant").length;
}

const op = (ret: string) => `aggregate Item {
        price: int
        cost: int mask unless currentUser.role == "hr"
        derived margin: int = price - cost
        operation attempt(to: int): int or TooLow {
          ${ret}
          return to
        }
      }`;

describe("loom.field-mask-error-variant", () => {
  it("refuses the field itself, a derived one, and a `let` that carries it", async () => {
    expect(await refused(op("if to < cost { return TooLow { cost: cost } }"))).toBe(1);
    expect(await refused(op("if to < 0 { return TooLow { cost: margin } }"))).toBe(1);
    expect(
      await refused(op("let c = cost\n          if to < c { return TooLow { cost: c } }")),
    ).toBe(1);
  });

  it("refuses a handler that reads it off a loaded row", async () => {
    const h = (value: string) => `commandHandler H(p: Product id): int or TooLow {
        let x = Products.get(p)
        return TooLow { cost: ${value} }
      }`;
    expect(await refused(h("x.cost"))).toBe(1);
    expect(await refused(h("x.price"))).toBe(0);
  });

  it("admits an error built from unmasked values", async () => {
    expect(await refused(op("if to < cost { return TooLow { cost: to } }"))).toBe(0);
  });
});
