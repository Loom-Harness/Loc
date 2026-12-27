// The rule that names a field's column, per spelling and per owner.

import { describe, expect, it } from "vitest";
import type { TypeIR } from "../../src/ir/types/loom-ir.js";
import {
  type ColumnNaming,
  columnNamed,
  columnOf,
  leafColumn,
  withColumnNaming,
} from "../../src/ir/util/column-name.js";

const id: TypeIR = { kind: "id", targetName: "Customer" };
const optionalId: TypeIR = { kind: "optional", inner: id };
const text: TypeIR = { kind: "primitive", name: "string" };

const ROWS: readonly [name: string, type: TypeIR, live: string, frozen: string][] = [
  ["customer", id, "customer_id", "customer"],
  ["customerId", id, "customer_id", "customer_id"],
  ["customerID", id, "customer_id", "customer_id"],
  ["customer_id", id, "customer_id", "customer_id"],
  ["customer", optionalId, "customer_id", "customer"],
  ["customerId", optionalId, "customer_id", "customer_id"],
  ["billTo", id, "bill_to_id", "bill_to"],
  // Only a whole trailing `Id` goes, and never the entire name.
  ["paid", id, "paid_id", "paid"],
  ["Id", id, "id_id", "id"],
  // The name alone decides nothing: a text called `customerId` keeps it.
  ["customerId", text, "customer_id", "customer_id"],
  ["customer", text, "customer", "customer"],
];

const named = (as: ColumnNaming, name: string, type: TypeIR) =>
  withColumnNaming(as, () => columnOf({ name, type }));

describe("the column of a field", () => {
  it.each(ROWS)("%s", (name, type, live, frozen) => {
    expect(named("reference-id", name, type)).toBe(live);
    expect(named("field-name", name, type)).toBe(frozen);
  });

  it("a value object's member follows the rule behind its prefix", () => {
    expect(
      withColumnNaming("reference-id", () => leafColumn("terms", { name: "payerId", type: id })),
    ).toBe("terms_payer_id");
  });

  it("has no default naming, and refuses a field the declaration lacks", () => {
    expect(() => columnOf({ name: "customer", type: id })).toThrow(/outside withColumnNaming/);
    expect(() => withColumnNaming("reference-id", () => columnNamed([], "gone"))).toThrow(/'gone'/);
  });
});
