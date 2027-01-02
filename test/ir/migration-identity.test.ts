// The identity the generated runner stores per applied migration
// (`src/ir/util/migration-identity.ts`): what the migration does to the database.

import { describe, expect, it } from "vitest";
import type { MigrationStep, TableShape } from "../../src/ir/types/migrations-ir.js";
import { entryIdentities } from "../../src/ir/util/migration-identity.js";

const entryIdentity = (steps: MigrationStep[]): string => entryIdentities(steps).at(-1)!;

const table: TableShape = {
  name: "lines",
  schema: "sales",
  ownerModule: "Sales",
  columns: [
    { name: "id", type: { kind: "uuid" }, nullable: false },
    { name: "order_id", type: { kind: "uuid" }, nullable: false },
    { name: "price", type: { kind: "decimal", precision: 19, scale: 4 }, nullable: true },
    { name: "tags", type: { kind: "array", inner: { kind: "text" } }, nullable: false },
  ],
  primaryKey: ["id"],
  foreignKeys: [{ column: "order_id", refTable: "orders", onDelete: "cascade" }],
  indexes: [{ name: "lines_order_idx", table: "lines", columns: ["order_id"], unique: false }],
};
const create = (over: Partial<TableShape> = {}): MigrationStep[] => [
  { op: "createTable", table: { ...table, ...over } },
];

const ALTERS: MigrationStep[] = [
  { op: "dropTable", name: "a", schema: "s" },
  { op: "renameTable", from: "a", to: "b", schema: "s", fromSchema: null },
  {
    op: "addColumn",
    table: "a",
    schema: "s",
    column: { name: "n", type: { kind: "int" }, nullable: false, default: "0" },
  },
  { op: "dropColumn", table: "a", schema: "s", name: "n" },
  { op: "renameColumn", table: "a", schema: "s", from: "n", to: "m", type: { kind: "int" } },
  { op: "alterColumnNullable", table: "a", name: "n", type: { kind: "int" }, nullable: true },
  {
    op: "alterColumnType",
    table: "a",
    name: "n",
    from: { kind: "text" },
    to: { kind: "array", inner: { kind: "text" } },
    wrap: true,
  },
  { op: "alterColumnDefault", table: "a", name: "n", from: "0", to: undefined },
  {
    op: "addIndex",
    index: { name: "i", table: "a", columns: ["n"], unique: true, predicate: "n > 0" },
    concurrently: true,
  },
  { op: "dropIndex", table: "a", name: "i" },
  { op: "renameIndex", from: "i", to: "j" },
  {
    op: "backfillColumn",
    table: "a",
    column: "n",
    valueSql: "1",
    onlyNull: true,
    outsideTransaction: true,
    setNotNull: true,
  },
  { op: "addCheck", check: { name: "c", table: "a", expression: "n > 0", kind: "enumValues" } },
  { op: "dropCheck", table: "a", name: "c" },
  {
    op: "addForeignKey",
    table: "a",
    fk: { column: "n", refTable: "b", onDelete: "restrict", tenantColumn: "tenant_id" },
    validate: false,
  },
  { op: "dropForeignKey", table: "a", column: "n" },
  { op: "sqlExec", sql: "UPDATE a SET n = 1" },
];

describe("the identity of an applied migration", () => {
  // Stored in users' databases: a value here changes only for a migration that
  // does something else than before.
  it("keeps the values already stored", () => {
    expect(entryIdentity(create())).toBe("2:9ru45i");
    expect(entryIdentity(ALTERS)).toBe("2:5jvyda");
  });

  it("keeps the values of the former formula", () => {
    expect(entryIdentities(create())[0]).toBe("vfk3r3");
  });

  it("ignores what the compiler notes beside the change", () => {
    const noted = create({
      declaration: "Line",
      ownerModule: "Other",
      rekeyable: true,
      savingShape: "relational",
      containedBy: [{ column: "order_id", clauses: ["lines"] }],
      inheritance: { strategy: "ownTable", base: "Line" },
      checks: [],
      columns: table.columns.map((c) => ({ ...c, voGroup: "x", enumMembers: ["A"] })),
    });
    expect(entryIdentity(noted)).toBe(entryIdentity(create()));
  });

  it("ignores a key no compiler of today knows", () => {
    const [step] = create();
    const later = [{ ...step, table: { ...table, laterKey: 1 }, laterKey: 1 }];
    expect(entryIdentity(later as unknown as MigrationStep[])).toBe(entryIdentity(create()));
  });

  it("ignores a comment and the order of keys", () => {
    const reversed = Object.fromEntries(Object.entries(table).reverse()) as unknown as TableShape;
    expect(
      entryIdentity([
        { op: "sqlComment", comment: "note" },
        { table: reversed, op: "createTable" },
      ]),
    ).toBe(entryIdentity(create()));
  });

  it("differs when the migration does something else", () => {
    const values = [
      create(),
      create({ schema: "other" }),
      create({ primaryKey: ["id", "order_id"] }),
      create({ foreignKeys: [{ ...table.foreignKeys[0]!, onDelete: "restrict" }] }),
      create({ indexes: [{ ...table.indexes[0]!, unique: true }] }),
      create({ checks: [{ name: "c", table: "lines", expression: "true" }] }),
      create({ columns: table.columns.slice(1) }),
      create({ columns: table.columns.map((c) => ({ ...c, nullable: true })) }),
      create({
        columns: table.columns.map((c) =>
          c.name === "price" ? { ...c, type: { kind: "decimal" } } : c,
        ),
      }),
      ...ALTERS.map((s) => [s]),
    ].map(entryIdentity);
    expect(new Set(values).size).toBe(values.length);
  });
});
