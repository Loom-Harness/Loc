// `.not` is the matcher negation on every subject type — a value object and an
// `X id` included, where the member-resolution backstop would otherwise read it
// as a member of the record.

import { describe, expect, it } from "vitest";
import { buildLoomModel } from "../_helpers/ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";

const source = `
context C {
  valueObject Price { amount: money  currency: string }
  aggregate Customer { name: string }
  aggregate Order { customer: Customer id
    test "negated" {
      let p = Price { amount: 1.50, currency: "USD" }
      expect(p).not.toBe(Price { amount: 1.51, currency: "USD" })
      let o = Order.create(customer: "00000000-0000-0000-0000-000000000001")
      expect(o.customer).not.toBe("00000000-0000-0000-0000-000000000002")
    }
  }
}`;

describe("a negated matcher over a record-typed subject", () => {
  it("validates", async () => {
    const diags = validateLoomModel(await buildLoomModel(source));
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});
