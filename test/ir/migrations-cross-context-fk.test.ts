// The foreign-key steps of an `X id` (`addForeignKey` / `dropForeignKey`),
// within a context and across two: derived by the diff for a column that
// already exists, rendered NOT VALID then VALIDATE, and gated as destructive
// when added.  What the SQL does on Postgres is `runFkToggleGate`'s.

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
    ).toMatch(/^DO .*to_regclass\('"ordering"."order_lines"'\) AND a.attname = 'product' .*;$/);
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

  it("the refusal names the column, lists the dangling rows and shows the repair", () => {
    const base = snap(lines([]));
    const add = diffSchema(base, snap(lines([fk])));
    expect(() =>
      applyDestructivePolicy(add, base, { allowDestructive: false, module: "Ordering" }),
    ).toThrow(
      /ordering\.order_lines\.product -> catalog\.products[\s\S]*SELECT \* FROM "ordering"\."order_lines" WHERE "product" NOT IN \(SELECT "id" FROM "catalog"\."products"\);[\s\S]*sql before "UPDATE ordering\.order_lines SET product = /,
    );
  });

  it("the Ecto renderer refuses the steps (no frozen target holds one)", () => {
    const [step] = diffSchema(snap(lines([])), snap(lines([fk])));
    expect(() => renderEctoStep(step!)).toThrow(/addForeignKey/);
  });
});

describe("foreign-key steps within one context", () => {
  const local: FKShape = { column: "product", refTable: "products", onDelete: "restrict" };
  const add = (key: FKShape) => ({
    op: "addForeignKey",
    table: "order_lines",
    schema: "ordering",
    fk: key,
  });
  const drop = {
    op: "dropForeignKey",
    table: "order_lines",
    schema: "ordering",
    column: "product",
  };

  it("a reference made checked gains its key, one made `unchecked` loses it", () => {
    expect(diffSchema(snap(lines([])), snap(lines([local])))).toEqual([add(local)]);
    expect(diffSchema(snap(lines([local])), snap(lines([])))).toEqual([drop]);
    expect(diffSchema(snap(lines([local])), snap(lines([local])))).toEqual([]);
  });

  it("a reference that names another aggregate has its key replaced", () => {
    const other = { ...local, refTable: "bundles" };
    expect(diffSchema(snap(lines([local])), snap(lines([other])))).toEqual([drop, add(other)]);
  });

  it("a key follows its renamed target table without a step", () => {
    const products = (name: string): TableShape => ({ ...lines([]), name });
    const steps = diffSchema(
      snap(lines([local]), products("products")),
      snap(lines([{ ...local, refTable: "goods" }]), products("goods")),
      [],
      [{ from: "products", to: "goods", schema: "ordering" }],
    );
    expect(steps.map((s) => s.op)).toEqual(["renameTable"]);
  });

  it("a column renamed in the same entry drops its key under the old name, and gains one under the new", () => {
    const renamed: TableShape = {
      ...lines([]),
      columns: lines([]).columns.map((c) => (c.name === "product" ? { ...c, name: "item" } : c)),
    };
    const rename = [{ table: "order_lines", schema: "ordering", from: "product", to: "item" }];
    expect(diffSchema(snap(lines([local])), snap(renamed), rename)[0]).toEqual(drop);
    const checked = { ...renamed, foreignKeys: [{ ...local, column: "item" }] };
    expect(diffSchema(snap(lines([])), snap(checked), rename).map((s) => s.op)).toEqual([
      "renameColumn",
      "addForeignKey",
    ]);
  });
});
