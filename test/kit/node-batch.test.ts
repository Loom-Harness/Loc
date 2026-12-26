// The node kit's multi-row write helpers (`kit/node/platform/batch`).

import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { batches, proposed } from "~/platform/batch";

describe("batches", () => {
  it("cuts the rows into slices and yields none for no rows", () => {
    expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(batches([])).toEqual([]);
  });
});

describe("proposed", () => {
  const lines = pgTable("lines", { id: uuid("id"), parentId: uuid("order_id"), sku: text("sku") });

  it("sets every column the row carries to the conflicting insert's value", () => {
    const set = proposed(lines, { id: "i", parentId: "p", sku: "s" });
    const spelled = (s: SQL): string => new PgDialect().sqlToQuery(s).sql;
    expect(getTableName(lines)).toBe("lines");
    expect(Object.fromEntries(Object.entries(set).map(([k, v]) => [k, spelled(v)]))).toEqual({
      id: 'excluded."id"',
      parentId: 'excluded."order_id"',
      sku: 'excluded."sku"',
    });
  });
});
