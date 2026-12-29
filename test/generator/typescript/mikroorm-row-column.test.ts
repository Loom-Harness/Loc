// The column a MikroORM `raw()` fragment names for a Row property.  The
// criterion arms run on the booted server (corpus `hidden-dead-letter`); the
// sort keys and the tenant column of a built-in are pinned here, since no
// fixture's request orders by a renamed column.

import { describe, expect, it } from "vitest";
import {
  mikroClientSortEntry,
  mikroOrderBy,
  type RowOwner,
  rowColumnName,
} from "../../../src/generator/typescript/emit/mikroorm-shared.js";
import type { FieldIR } from "../../../src/ir/types/loom-ir.js";

const text = (name: string): FieldIR =>
  ({ name, type: { kind: "primitive", name: "string" }, optional: false }) as FieldIR;

const letter: RowOwner = {
  name: "DeadLetter",
  builtin: true,
  fields: [text("error"), text("tenantId")],
};
const authored: RowOwner = { name: "Job", fields: [text("error"), text("tenantId")] };

describe("a raw fragment names the column of the row's property", () => {
  it("takes a built-in's column from its descriptor", () => {
    expect(rowColumnName(letter, text("error"))).toBe("last_error");
    expect(rowColumnName(letter, text("tenantId"))).toBe("tenant");
    expect(rowColumnName(letter, text("occurredAt"))).toBe("occurred_at");
    expect(rowColumnName(letter, text("id"))).toBe("id");
  });

  it("snake-cases the property of an authored aggregate and of a read-model row", () => {
    expect(rowColumnName(authored, text("error"))).toBe("error");
    expect(rowColumnName(authored, text("tenantId"))).toBe("tenant_id");
    expect(rowColumnName(undefined, text("tenantId"))).toBe("tenant_id");
  });

  it("orders by the column in a collated sort", () => {
    const codePoint = new Set(["error"]);
    const order = mikroOrderBy(letter, [{ field: "error", direction: "asc" }], codePoint);
    expect(order).toMatch(/"last_error collate/);
    expect(mikroClientSortEntry(letter, "sortField", ["id", "error"], codePoint)).toMatch(
      /"error": "last_error"/,
    );
  });
});
