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
import { withColumnNaming } from "../../../src/ir/util/column-name.js";

const text = (name: string): FieldIR =>
  ({ name, type: { kind: "primitive", name: "string" }, optional: false }) as FieldIR;

const letter: RowOwner = {
  name: "DeadLetter",
  builtin: true,
  fields: [text("error"), text("tenant")],
  capabilities: ["tenantOwned"],
};
const authored: RowOwner = {
  name: "Job",
  fields: [text("error"), text("tenant")],
  capabilities: ["tenantOwned"],
};
const columnName = (owner: RowOwner | undefined, field: FieldIR): string =>
  withColumnNaming("reference-id", () => rowColumnName(owner, field));

describe("a raw fragment names the column of the row's property", () => {
  it("takes a built-in's column from its descriptor", () => {
    expect(columnName(letter, text("error"))).toBe("last_error");
    expect(columnName(letter, text("tenant"))).toBe("tenant_id");
    expect(columnName(letter, text("occurredAt"))).toBe("occurred_at");
    expect(columnName(letter, text("id"))).toBe("id");
  });

  it("snake-cases the property of an authored aggregate and of a read-model row", () => {
    expect(columnName(authored, text("error"))).toBe("error");
    expect(columnName(authored, text("tenant"))).toBe("tenant");
    expect(columnName(undefined, text("tenant"))).toBe("tenant");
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
