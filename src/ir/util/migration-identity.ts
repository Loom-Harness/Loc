import { contentHash } from "../../util/content-hash.js";
import type {
  CheckShape,
  ColumnShape,
  ColumnType,
  FKShape,
  IndexShape,
  MigrationStep,
  TableShape,
} from "../types/migrations-ir.js";

// The identity of a chain entry, which the generated runner keeps in the user's
// database for every file it applied, and compares on the next start: the entry
// now at that place must be the one that ran.  It covers what the migration does
// to the database and nothing else the compiler notes on a step, so a later
// compiler that records more, or renders the same step to other SQL text, computes
// the same value for the same migration.
//
// `test/ir/migration-identity.test.ts` pins the values.  A value carries the version
// of the formula that made it.  A formula that has to change joins `FORMULAS` as a new
// version and the former stays: the runner compares a stored value with the identity
// its own formula gives, so every migrated database still starts.

/** Per key of a shape: part of the identity (as it is, or as the function says it),
 *  or `false` for a key that changes nothing in the database.
 *
 *  A key added to a shape fails to compile here until it is judged.  One that
 *  changes the database must be absent wherever it changes nothing, so the entries
 *  that do not use it keep their value. */
type Facts<T> = {
  [K in keyof Required<T>]: boolean | ((value: NonNullable<T[K]>) => unknown);
};

function project<T extends object>(facts: Facts<T>, value: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of (Object.keys(facts) as (keyof T & string)[]).sort()) {
    const fact = facts[key];
    const v = value[key];
    // An empty list says what an absent one says.
    if (fact === false || v === undefined || (Array.isArray(v) && v.length === 0)) continue;
    out[key] = typeof fact === "function" && v !== null ? fact(v as NonNullable<T[typeof key]>) : v;
  }
  return out;
}

/** One entry per kind, so a new kind is judged as well. */
function typeIdentity(t: ColumnType): unknown {
  switch (t.kind) {
    case "decimal":
      return t.precision === undefined || t.scale === undefined
        ? t.kind
        : [t.kind, t.precision, t.scale];
    case "array":
      return [t.kind, typeIdentity(t.inner)];
    case "uuid":
    case "int":
    case "bigint":
    case "bigserial":
    case "text":
    case "bool":
    case "date":
    case "datetime":
    case "json":
      return t.kind;
    default: {
      const unknown: never = t;
      return unknown;
    }
  }
}

const COLUMN: Facts<ColumnShape> = {
  name: true,
  type: typeIdentity,
  nullable: true,
  default: true,
  voGroup: false,
  valueArrayChildTable: false,
  addColumnDefault: false,
  requiredOfStored: false,
  capability: false,
  enumOf: false,
  enumMembers: false,
  lineageOf: false,
};
const column = (c: ColumnShape) => project(COLUMN, c);

const FOREIGN_KEY: Facts<FKShape> = {
  column: true,
  refTable: true,
  refSchema: true,
  onDelete: true,
  tenantColumn: true,
};
const foreignKey = (fk: FKShape) => project(FOREIGN_KEY, fk);

const INDEX: Facts<IndexShape> = {
  name: true,
  table: true,
  columns: true,
  unique: true,
  predicate: true,
  using: true,
  words: true,
  nullsNotDistinct: true,
};
const index = (i: IndexShape) => project(INDEX, i);

const CHECK: Facts<CheckShape> = { name: true, table: true, expression: true, kind: false };
const check = (c: CheckShape) => project(CHECK, c);

const TABLE: Facts<TableShape> = {
  name: true,
  declaration: false,
  schema: true,
  ownerModule: false,
  // The stand-in of a value-object list is no column of the table.
  columns: (cs) => cs.filter((c) => c.valueArrayChildTable === undefined).map(column),
  primaryKey: true,
  rekeyable: false,
  foreignKeys: (fks) => fks.map(foreignKey),
  indexes: (is) => is.map(index),
  valueCollection: false,
  checks: (cs) => cs.map(check),
  containedBy: false,
  savingShape: false,
  inheritance: false,
};

type Step<Op extends MigrationStep["op"]> = Extract<MigrationStep, { op: Op }>;

const STEPS: { [Op in MigrationStep["op"]]: Facts<Step<Op>> } = {
  createTable: { op: true, table: (t) => project(TABLE, t) },
  dropTable: { op: true, name: true, schema: true },
  renameTable: { op: true, from: true, to: true, schema: true, fromSchema: true },
  addColumn: {
    op: true,
    table: true,
    schema: true,
    column,
    fk: foreignKey,
    ifNotExists: true,
  },
  dropColumn: { op: true, table: true, schema: true, name: true },
  renameColumn: { op: true, table: true, schema: true, from: true, to: true, type: false },
  alterColumnNullable: {
    op: true,
    table: true,
    schema: true,
    name: true,
    type: false,
    nullable: true,
  },
  alterColumnType: {
    op: true,
    table: true,
    schema: true,
    name: true,
    from: false,
    to: typeIdentity,
    wrap: true,
  },
  alterColumnDefault: {
    op: true,
    table: true,
    schema: true,
    name: true,
    from: false,
    to: true,
  },
  addIndex: { op: true, index, schema: true, concurrently: true },
  dropIndex: { op: true, table: true, schema: true, name: true },
  renameIndex: { op: true, from: true, to: true, schema: true },
  sqlComment: { op: false, comment: false },
  backfillColumn: {
    op: true,
    table: true,
    schema: true,
    column: true,
    valueSql: true,
    onlyNull: true,
    outsideTransaction: true,
    setNotNull: true,
  },
  addCheck: { op: true, check, schema: true },
  dropCheck: { op: true, table: true, schema: true, name: true, kind: false },
  addForeignKey: {
    op: true,
    table: true,
    schema: true,
    fk: foreignKey,
    validate: true,
    outsideTransaction: true,
  },
  dropForeignKey: { op: true, table: true, schema: true, column: true },
  sqlExec: { op: true, sql: true },
};

interface Formula {
  /** What its values start with. */
  readonly prefix: string;
  readonly of: (steps: readonly MigrationStep[]) => unknown;
}

/** Every key of a step counts, in one order. */
const wholeSteps = (steps: readonly MigrationStep[]): unknown =>
  JSON.parse(JSON.stringify(steps), (_key, value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );

const whatTheyDo = (steps: readonly MigrationStep[]): unknown =>
  steps
    .filter((s) => s.op !== "sqlComment")
    .map((s) => project(STEPS[s.op] as Facts<MigrationStep>, s));

/** Every formula a ledger may hold values of, the one in use last. */
const FORMULAS: readonly Formula[] = [
  { prefix: "", of: wholeSteps },
  { prefix: "2:", of: whatTheyDo },
];

/** The identity of the entry `steps` belong to under each formula, the one a ledger
 *  takes last. */
export function entryIdentities(steps: readonly MigrationStep[]): string[] {
  return FORMULAS.map(({ prefix, of }) => prefix + contentHash(JSON.stringify(of(steps))));
}
