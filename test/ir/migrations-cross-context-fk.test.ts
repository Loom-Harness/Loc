// The foreign-key steps of a cross-context `X id` (`addForeignKey` /
// `dropForeignKey`): derived by the diff for a column that already exists,
// rendered NOT VALID then VALIDATE, and gated as destructive when added.

import { describe, expect, it } from "vitest";
import { renderEctoStep } from "../../src/generator/elixir/migrations-emit.js";
import { renderPgStep } from "../../src/generator/sql-pg.js";
import type { FKShape, SchemaSnapshot, TableShape } from "../../src/ir/types/migrations-ir.js";
import {
  applyDestructivePolicy,
  diffSchema,
  MigrationDestructiveError,
} from "../../src/system/migrations-builder.js";

const fk: FKShape = {
  column: "product",
  refTable: "products",
  refSchema: "catalog",
  onDelete: "restrict",
};
const lines = (foreignKeys: FKShape[]): TableShape => ({
  name: "order_lines",
  schema: "ordering",
  ownerModule: "Ordering",
  columns: [
    { name: "id", type: { kind: "uuid" }, nullable: false },
    { name: "product", type: { kind: "uuid" }, nullable: false },
  ],
  primaryKey: ["id"],
  foreignKeys,
  indexes: [],
});
const snap = (...tables: TableShape[]): SchemaSnapshot => ({ schemaVersion: 1, tables });

describe("cross-context foreign-key steps", () => {
  it("a constraint gained on an existing column is added, one lost is dropped", () => {
    const added = diffSchema(snap(lines([])), snap(lines([fk])));
    expect(added).toEqual([{ op: "addForeignKey", table: "order_lines", schema: "ordering", fk }]);
    expect(diffSchema(snap(lines([fk])), snap(lines([])))).toEqual([
      { op: "dropForeignKey", table: "order_lines", schema: "ordering", column: "product" },
    ]);
    expect(diffSchema(snap(lines([fk])), snap(lines([fk])))).toEqual([]);
  });

  it("renders NOT VALID then VALIDATE, schema-qualified", () => {
    const [step] = diffSchema(snap(lines([])), snap(lines([fk])));
    expect(renderPgStep(step!)).toBe(
      'ALTER TABLE "ordering"."order_lines" ADD CONSTRAINT "order_lines_product_fkey" ' +
        'FOREIGN KEY ("product") REFERENCES "catalog"."products" ON DELETE RESTRICT NOT VALID;\n' +
        'ALTER TABLE "ordering"."order_lines" VALIDATE CONSTRAINT "order_lines_product_fkey";',
    );
    expect(
      renderPgStep({
        op: "dropForeignKey",
        table: "order_lines",
        schema: "ordering",
        column: "product",
      }),
    ).toBe(
      'ALTER TABLE "ordering"."order_lines" DROP CONSTRAINT IF EXISTS "order_lines_product_fkey";',
    );
  });

  it("adding one is destructive (a stored row may dangle); dropping one is not", () => {
    const base = snap(lines([]));
    const add = diffSchema(base, snap(lines([fk])));
    const opts = { allowDestructive: false, module: "Ordering" };
    expect(() => applyDestructivePolicy(add, base, opts)).toThrow(MigrationDestructiveError);
    expect(applyDestructivePolicy(add, base, { ...opts, allowDestructive: true })).toEqual(add);
    const drop = diffSchema(snap(lines([fk])), snap(lines([])));
    expect(applyDestructivePolicy(drop, snap(lines([fk])), opts)).toEqual(drop);
  });

  it("the Ecto renderer refuses the steps (no frozen target holds one)", () => {
    const [step] = diffSchema(snap(lines([])), snap(lines([fk])));
    expect(() => renderEctoStep(step!)).toThrow(/addForeignKey/);
  });
});
