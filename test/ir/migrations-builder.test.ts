import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderEctoStep } from "../../src/generator/elixir/migrations-emit.js";
import { renderPgStep } from "../../src/generator/sql-pg.js";
import { systemTablesOf } from "../../src/ir/plan/system-tables.js";
import type {
  ColumnShape,
  ColumnType,
  MigrationStep,
  SchemaSnapshot,
  TableShape,
} from "../../src/ir/types/migrations-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import {
  applyDestructivePolicy,
  buildMigrations,
  diffSchema,
  MigrationAmbiguousRenameError,
  MigrationBackfillDiscardedError,
  MigrationBackfillRequiredError,
  MigrationDestructiveError,
  MigrationShapeChangeError,
  type MigrationWarning,
} from "../../src/system/migrations-builder.js";
import { canonicalSnapshot, memorySnapshotStore } from "../../src/system/snapshot.js";
import { snake } from "../../src/util/naming.js";
import { buildLoomModel } from "../_helpers/index.js";
import { schemaFromModule } from "../_helpers/live-schema.js";
import { chainStore, contextDeltas } from "../_helpers/migration-chains.js";
import { withPlurals } from "../_helpers/plurals.js";
import { theSystem } from "../_helpers/system-view.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// migrations-builder — schemaFromModule + diffSchema + buildMigrations.
//
// Tests pin three contracts:
//   1. Tables come out in alphabetical order, columns in declaration order.
//   2. Same snapshot in/out ⇒ no steps (regenerating a clean repo is a no-op).
//   3. Owner enrichment picks the explicit primary binding first, falls
//      back to the first needsDb deployable that includes the module.
// ---------------------------------------------------------------------------

const SHOP_SOURCE = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent {
        customer: Customer id
        total: int
        contains lines: OrderLine[]
        entity OrderLine { quantity: int }
      }
      aggregate Customer is optimisticallyConcurrent {
        name: string
      }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
}
`;

async function loadShop() {
  const loom = await buildLoomModel(withPlurals(SHOP_SOURCE));
  const sys = loom.systems[0]!;
  const module = sys.subdomains[0]!;
  return { loom, sys, module };
}

/** `schemaFromModule` with the schema a state binding without `schema:` gives its
 *  context (`snake(<context>)`) — what `buildMigrations` stamps on a bound
 *  context's tables, so a baseline built here matches the next generation. */
const schemaOfBound = (module: Parameters<typeof schemaFromModule>[0]): SchemaSnapshot =>
  schemaFromModule(module, undefined, (_agg, ctx) => snake(ctx.name));

describe("schemaFromModule", () => {
  it("emits one table per aggregate plus one per part, sorted by name", async () => {
    const { module } = await loadShop();
    const snap = schemaFromModule(module);
    expect(snap.tables.map((t) => t.name)).toEqual(["customers", "order_lines", "orders"]);
  });

  it("places id first, then declared fields in source order", async () => {
    const { module } = await loadShop();
    const orders = schemaFromModule(module).tables.find((t) => t.name === "orders")!;
    expect(orders.columns.map((c) => c.name)).toEqual([
      "id",
      "customer_id",
      "total",
      "row_version",
    ]);
    expect(orders.primaryKey).toEqual(["id"]);
  });

  it("emits a persisted state table for a correlation-bearing workflow", async () => {
    const loom = await buildLoomModel(
      withPlurals(`
      system Saga {
        subdomain S {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent { total: int }
            event OrderPlaced { order: Order id, at: datetime }
            channel L { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
            workflow Fulfillment {
              orderId: Order id
              attempts: int
              on(p: OrderPlaced) by p.order { }
            }
          }
        }
        deployable api { platform: node, contexts: [C], port: 3000, serves: none
}
      }`),
    );
    const snap = schemaFromModule(loom.systems[0]!.subdomains[0]!);
    const wf = snap.tables.find((t) => t.name === "fulfillments");
    expect(wf, "fulfillments workflow-state table").toBeDefined();
    // PK = the correlation field; saga state field follows.
    expect(wf?.primaryKey).toEqual(["order_id"]);
    expect(wf?.columns.map((c) => c.name)).toEqual(["order_id", "attempts"]);
    // Standalone routing record — no FK back to the orders table.
    expect(wf?.foreignKeys).toEqual([]);
  });

  it("emits no workflow-state table for a workflow without a correlation field", async () => {
    const { module } = await loadShop();
    // Shop has no workflows at all → no workflow-state tables.
    const snap = schemaFromModule(module);
    expect(snap.tables.every((t) => ["customers", "order_lines", "orders"].includes(t.name))).toBe(
      true,
    );
  });

  it("maps the `money` primitive to a decimal column (precise-decimal family)", async () => {
    // Regression: a system whose aggregate carries a `money` field used to
    // throw "unknown primitive type 'money'" out of the migrations builder
    // (the money-primitive fixture only exercised the legacy single-context
    // path, never system migration derivation).  money is a precise decimal,
    // so it rides the same column kind as `decimal`.
    const loom = await buildLoomModel(
      withPlurals(`
      system Billing {
        subdomain Cost {
          context Cost has handlers {
            aggregate Invoice is optimisticallyConcurrent { subtotal: money }
          }
        }
        deployable api { platform: node, contexts: [Cost], port: 3000, serves: none
}
      }
    `),
    );
    const snap = schemaFromModule(loom.systems[0]!.subdomains[0]!);
    const invoice = snap.tables.find((t) => t.name === "invoices")!;
    const subtotal = invoice.columns.find((c) => c.name === "subtotal")!;
    // money is the BOUNDED member of the decimal family — NUMERIC(19,4), the
    // scale every other layer already declares (#2549 storage half).
    expect(subtotal.type).toEqual({ kind: "decimal", precision: 19, scale: 4 });
  });

  it("emits a uuid FK column + per-column index for `Target id` references", async () => {
    const { module } = await loadShop();
    const orders = schemaFromModule(module).tables.find((t) => t.name === "orders")!;
    const customer = orders.columns.find((c) => c.name === "customer_id")!;
    expect(customer.type).toEqual({ kind: "uuid" });
    expect(customer.nullable).toBe(false);
    expect(orders.foreignKeys).toEqual([
      { column: "customer_id", refTable: "customers", onDelete: "restrict" },
    ]);
    expect(orders.indexes).toEqual([
      { name: "orders_customer_id_idx", table: "orders", columns: ["customer_id"], unique: false },
    ]);
  });

  it("drops the FK (keeps column + index) for a CROSS-context `Target id` reference", async () => {
    // M-T4.4: an FK is schema-qualified with the REFERENCING table's schema,
    // so a cross-context reference would point at a table that doesn't exist
    // there — and once contexts split across deployables the target lives in
    // another database entirely.  The id column and its index stay: linkage
    // is id-only, per the cross-aggregate contract.
    const src = `
      system Acme {
        subdomain Sales {
          context Orders has handlers {
            aggregate Order is optimisticallyConcurrent { customerId: string }
          }
          context Shipping has handlers {
            aggregate Shipment is optimisticallyConcurrent { orderRef: Orders.Order id }
          }
        }
        deployable api { platform: node, contexts: [Orders, Shipping], port: 3000, serves: none
}
      }
    `;
    const loom = await buildLoomModel(withPlurals(src));
    // The binding-aware resolver `buildMigrations` passes lands each context's
    // tables in its own schema — that per-context split is what makes the FK
    // cross-schema, so mirror it here.
    const shipments = schemaFromModule(loom.systems[0]!.subdomains[0]!, undefined, (_agg, ctx) =>
      ctx.name.toLowerCase(),
    ).tables.find((t) => t.name === "shipments")!;
    const orderRef = shipments.columns.find((c) => c.name === "order_ref_id")!;
    expect(orderRef.type).toEqual({ kind: "uuid" });
    expect(shipments.foreignKeys).toEqual([]);
    expect(shipments.indexes.map((i) => i.name)).toContain("shipments_order_ref_id_idx");
  });

  it("emits part tables with a parent FK and cascade delete", async () => {
    const { module } = await loadShop();
    const lines = schemaFromModule(module).tables.find((t) => t.name === "order_lines")!;
    expect(lines.columns.map((c) => c.name)).toEqual(["id", "order_id", "quantity"]);
    expect(lines.foreignKeys).toEqual([
      { column: "order_id", refTable: "orders", onDelete: "cascade" },
    ]);
    // Cascade FKs always get a covering index so the cascade probe is
    // index-driven, not seq-scan-driven.
    expect(lines.indexes.map((i) => i.name)).toContain("order_lines_order_id_idx");
  });

  it("is deterministic across invocations", async () => {
    const { module } = await loadShop();
    const a = JSON.stringify(schemaFromModule(module));
    const b = JSON.stringify(schemaFromModule(module));
    expect(a).toBe(b);
  });
});

describe("diffSchema", () => {
  it("emits createTable for every table when baseline is null", async () => {
    const { module } = await loadShop();
    const snap = schemaFromModule(module);
    const steps = diffSchema(null, snap);
    expect(steps).toHaveLength(snap.tables.length);
    expect(steps.every((s) => s.op === "createTable")).toBe(true);
  });

  it("is empty when next equals prev", async () => {
    const { module } = await loadShop();
    const snap = schemaFromModule(module);
    expect(diffSchema(snap, snap)).toEqual([]);
  });

  it("orders createTable so an FK target precedes the table referencing it", () => {
    // `pipelines` FK-references `projects` but sorts alphabetically
    // first; the inline `REFERENCES projects` would fail if pipelines
    // were created first.  diffSchema must emit projects before pipelines.
    const snap: SchemaSnapshot = {
      schemaVersion: 1,
      tables: [
        {
          name: "pipelines",
          ownerModule: "Catalog",
          columns: [
            { name: "id", type: { kind: "uuid" }, nullable: false },
            { name: "project_id", type: { kind: "uuid" }, nullable: false },
          ],
          primaryKey: ["id"],
          foreignKeys: [{ column: "project_id", refTable: "projects", onDelete: "cascade" }],
          indexes: [],
        },
        {
          name: "projects",
          ownerModule: "Catalog",
          columns: [{ name: "id", type: { kind: "uuid" }, nullable: false }],
          primaryKey: ["id"],
          foreignKeys: [],
          indexes: [],
        },
      ],
    };
    const created = diffSchema(null, snap)
      .filter((s) => s.op === "createTable")
      .map((s) => (s.op === "createTable" ? s.table.name : ""));
    expect(created).toEqual(["projects", "pipelines"]);
  });

  it("emits dropTable for tables only in prev", async () => {
    const { module } = await loadShop();
    const next = schemaFromModule(module);
    const prev: SchemaSnapshot = {
      ...next,
      tables: [
        ...next.tables,
        {
          name: "stale",
          ownerModule: "Sales",
          columns: [{ name: "id", type: { kind: "uuid" }, nullable: false }],
          primaryKey: ["id"],
          foreignKeys: [],
          indexes: [],
        },
      ],
    };
    const steps = diffSchema(prev, next);
    expect(steps).toEqual([{ op: "dropTable", name: "stale" }]);
  });

  it("emits addColumn for new columns on a matched table", async () => {
    const { module } = await loadShop();
    const next = schemaFromModule(module);
    const prev = withModifiedTable(next, "orders", (t) => ({
      ...t,
      columns: t.columns.filter((c) => c.name !== "total"),
    }));
    const steps = diffSchema(prev, next);
    expect(steps).toEqual([
      {
        op: "addColumn",
        table: "orders",
        column: { name: "total", type: { kind: "int" }, nullable: false },
      },
    ]);
  });

  it("emits dropColumn for columns only in prev", async () => {
    const { module } = await loadShop();
    const next = schemaFromModule(module);
    const prev = withModifiedTable(next, "orders", (t) => ({
      ...t,
      columns: [...t.columns, { name: "legacy_note", type: { kind: "text" }, nullable: true }],
    }));
    const steps = diffSchema(prev, next);
    expect(steps).toEqual([{ op: "dropColumn", table: "orders", name: "legacy_note" }]);
  });

  it("emits alterColumnNullable on a nullability flip", async () => {
    const { module } = await loadShop();
    const next = schemaFromModule(module);
    const prev = withModifiedTable(next, "orders", (t) => ({
      ...t,
      columns: t.columns.map((c) => (c.name === "total" ? { ...c, nullable: true } : c)),
    }));
    const steps = diffSchema(prev, next);
    expect(steps).toEqual([
      {
        op: "alterColumnNullable",
        table: "orders",
        name: "total",
        type: { kind: "int" },
        nullable: false,
      },
    ]);
  });

  it("emits alterColumnType on a type change", async () => {
    const { module } = await loadShop();
    const next = schemaFromModule(module);
    const prev = withModifiedTable(next, "orders", (t) => ({
      ...t,
      columns: t.columns.map((c) =>
        c.name === "total" ? { ...c, type: { kind: "bigint" as const } } : c,
      ),
    }));
    const steps = diffSchema(prev, next);
    expect(steps).toEqual([
      {
        op: "alterColumnType",
        table: "orders",
        name: "total",
        from: { kind: "bigint" },
        to: { kind: "int" },
      },
    ]);
  });

  // G2.5 (verification-waves-2026-09.md): `ColumnShape.default` used to be
  // compared nowhere in `diffTable`, so a `.ddd` default edit emitted no
  // migration and the database silently kept the old default. These four
  // pin `alterColumnDefault` — add, remove, and render on both SQL backends.
  const withDefault =
    (columnName: string, def: string | undefined) => (t: SchemaSnapshot["tables"][number]) => ({
      ...t,
      columns: t.columns.map((c) =>
        c.name === columnName ? ({ ...c, default: def } as ColumnShape) : c,
      ),
    });

  it("emits alterColumnDefault when a column's default is added", async () => {
    const { module } = await loadShop();
    const next = withModifiedTable(schemaFromModule(module), "orders", withDefault("total", "0"));
    const prev = withModifiedTable(next, "orders", withDefault("total", undefined));
    const steps = diffSchema(prev, next);
    expect(steps).toEqual([
      {
        op: "alterColumnDefault",
        table: "orders",
        schema: undefined,
        name: "total",
        from: undefined,
        to: "0",
      },
    ]);
  });

  it("emits alterColumnDefault (DROP DEFAULT) when a column's default is removed", async () => {
    const { module } = await loadShop();
    const next = schemaFromModule(module); // "total" carries no default
    const prev = withModifiedTable(next, "orders", withDefault("total", "0"));
    const steps = diffSchema(prev, next);
    expect(steps).toEqual([
      {
        op: "alterColumnDefault",
        table: "orders",
        schema: undefined,
        name: "total",
        from: "0",
        to: undefined,
      },
    ]);
  });

  it("renders alterColumnDefault to Postgres DDL (SET DEFAULT and DROP DEFAULT)", async () => {
    const { module } = await loadShop();
    const next = withModifiedTable(schemaFromModule(module), "orders", withDefault("total", "0"));
    const prev = withModifiedTable(next, "orders", withDefault("total", undefined));
    const [added] = diffSchema(prev, next);
    expect(renderPgStep(added!)).toBe('ALTER TABLE "orders" ALTER COLUMN "total" SET DEFAULT 0;');
    const [dropped] = diffSchema(next, prev);
    expect(renderPgStep(dropped!)).toBe('ALTER TABLE "orders" ALTER COLUMN "total" DROP DEFAULT;');
  });

  it("renders alterColumnDefault as a bit-identical Ecto execute/1", async () => {
    const { module } = await loadShop();
    const next = withModifiedTable(schemaFromModule(module), "orders", withDefault("total", "0"));
    const prev = withModifiedTable(next, "orders", withDefault("total", undefined));
    const [step] = diffSchema(prev, next);
    expect(renderEctoStep(step!)).toEqual([
      'execute("ALTER TABLE \\"orders\\" ALTER COLUMN \\"total\\" SET DEFAULT 0")',
    ]);
  });

  it("does NOT gate alterColumnDefault behind --allow-destructive — a default change is never destructive", async () => {
    const { module } = await loadShop();
    const next = schemaFromModule(module);
    const prev = withModifiedTable(next, "orders", withDefault("total", "0"));
    const steps = diffSchema(prev, next);
    expect(() =>
      applyDestructivePolicy(steps, prev, { allowDestructive: false, module: "Sales" }),
    ).not.toThrow();
    expect(
      applyDestructivePolicy(steps, prev, { allowDestructive: false, module: "Sales" }),
    ).toEqual(steps);
  });

  it("detects index additions and removals by name", async () => {
    const { module } = await loadShop();
    const next = schemaFromModule(module);
    const prev = withModifiedTable(next, "orders", (t) => ({
      ...t,
      indexes: [],
    }));
    const stepsAdd = diffSchema(prev, next);
    expect(stepsAdd.some((s) => s.op === "addIndex")).toBe(true);

    const stepsDrop = diffSchema(next, prev);
    expect(stepsDrop.some((s) => s.op === "dropIndex")).toBe(true);
  });
});

describe("diffSchema — explicit renames (M-T2.1)", () => {
  // Minimal single-table snapshots (no FK/index noise) so the assertions
  // isolate the rename pass.  Renames are a flat list keyed by table name;
  // diffSchema indexes them internally (no schema here → public).
  const col = (name: string, kind = "int", nullable = false, def?: string): ColumnShape => ({
    name,
    type: { kind } as ColumnShape["type"],
    nullable,
    ...(def !== undefined ? { default: def } : {}),
  });
  const snap = (columns: ColumnShape[]): SchemaSnapshot => ({
    schemaVersion: 1,
    tables: [
      {
        name: "orders",
        ownerModule: "Sales",
        columns,
        primaryKey: ["id"],
        foreignKeys: [],
        indexes: [],
      },
    ],
  });

  it("collapses TWO simultaneous renames into two renameColumn + zero drops", () => {
    const prev = snap([col("id", "uuid"), col("qty"), col("shipped_at", "datetime")]);
    const next = snap([col("id", "uuid"), col("quantity"), col("fulfilled_at", "datetime")]);
    const steps = diffSchema(prev, next, [
      { table: "orders", from: "qty", to: "quantity" },
      { table: "orders", from: "shipped_at", to: "fulfilled_at" },
    ]);
    expect(steps.filter((s) => s.op === "renameColumn")).toEqual([
      {
        op: "renameColumn",
        table: "orders",
        schema: undefined,
        from: "qty",
        to: "quantity",
        type: { kind: "int" },
      },
      {
        op: "renameColumn",
        table: "orders",
        schema: undefined,
        from: "shipped_at",
        to: "fulfilled_at",
        type: { kind: "datetime" },
      },
    ]);
    expect(steps.some((s) => s.op === "dropColumn" || s.op === "addColumn")).toBe(false);
  });

  it("emits renameColumn + alterColumnType for a rename that also changes type", () => {
    const prev = snap([col("id", "uuid"), col("qty", "int")]);
    const next = snap([col("id", "uuid"), col("quantity", "bigint")]);
    const steps = diffSchema(prev, next, [{ table: "orders", from: "qty", to: "quantity" }]);
    expect(steps).toEqual([
      {
        op: "renameColumn",
        table: "orders",
        schema: undefined,
        from: "qty",
        to: "quantity",
        type: { kind: "bigint" },
      },
      {
        op: "alterColumnType",
        table: "orders",
        schema: undefined,
        name: "quantity",
        from: { kind: "int" },
        to: { kind: "bigint" },
      },
    ]);
  });

  it("emits renameColumn + alterColumnDefault for a rename that also changes the default (G2.5)", () => {
    const prev = snap([col("id", "uuid"), col("qty", "int", false, "0")]);
    const next = snap([col("id", "uuid"), col("quantity", "int", false, "1")]);
    const steps = diffSchema(prev, next, [{ table: "orders", from: "qty", to: "quantity" }]);
    expect(steps).toEqual([
      {
        op: "renameColumn",
        table: "orders",
        schema: undefined,
        from: "qty",
        to: "quantity",
        type: { kind: "int" },
      },
      {
        op: "alterColumnDefault",
        table: "orders",
        schema: undefined,
        name: "quantity",
        from: "0",
        to: "1",
      },
    ]);
  });

  it("resolves a chained rename (qty -> quantity -> amount) to one renameColumn", () => {
    const prev = snap([col("id", "uuid"), col("qty")]);
    const next = snap([col("id", "uuid"), col("amount")]);
    const steps = diffSchema(prev, next, [
      { table: "orders", from: "qty", to: "quantity" },
      { table: "orders", from: "quantity", to: "amount" },
    ]);
    expect(steps).toEqual([
      {
        op: "renameColumn",
        table: "orders",
        schema: undefined,
        from: "qty",
        to: "amount",
        type: { kind: "int" },
      },
    ]);
  });

  it("WITHOUT a rename intent, two-at-once degrades to drop+add (the gap M-T2.1 closes)", () => {
    const prev = snap([col("id", "uuid"), col("qty"), col("shipped_at", "datetime")]);
    const next = snap([col("id", "uuid"), col("quantity"), col("fulfilled_at", "datetime")]);
    const steps = diffSchema(prev, next); // no renames
    expect(steps.some((s) => s.op === "renameColumn")).toBe(false);
    expect(steps.filter((s) => s.op === "dropColumn")).toHaveLength(2);
    expect(steps.filter((s) => s.op === "addColumn")).toHaveLength(2);
  });

  it("renders the rename+retype path to Postgres DDL in the right order", () => {
    const prev = snap([col("id", "uuid"), col("qty", "int")]);
    const next = snap([col("id", "uuid"), col("quantity", "bigint")]);
    const sql = diffSchema(prev, next, [{ table: "orders", from: "qty", to: "quantity" }]).map(
      renderPgStep,
    );
    expect(sql[0]).toBe('ALTER TABLE "orders" RENAME COLUMN "qty" TO "quantity";');
    expect(sql[1]).toMatch(/ALTER TABLE "orders" ALTER COLUMN "quantity" TYPE BIGINT/);
  });
});

describe("diffSchema — table renames (M-T2.1 aggregate/table rename)", () => {
  const tbl = (name: string): TableShape => ({
    name,
    ownerModule: "Sales",
    columns: [{ name: "id", type: { kind: "uuid" }, nullable: false }],
    primaryKey: ["id"],
    foreignKeys: [],
    indexes: [],
  });
  const snap = (tables: TableShape[]): SchemaSnapshot => ({ schemaVersion: 1, tables });

  it("emits a single renameTable and NO drop/create when a table is renamed", () => {
    const prev = snap([tbl("orders")]);
    const next = snap([tbl("purchase_orders")]);
    const steps = diffSchema(prev, next, [], [{ from: "orders", to: "purchase_orders" }]);
    expect(steps).toEqual([
      { op: "renameTable", from: "orders", to: "purchase_orders", schema: undefined },
    ]);
    // Without the intent, the same delta is the data-losing drop+create.
    const naive = diffSchema(prev, next);
    expect(naive.some((s) => s.op === "dropTable")).toBe(true);
    expect(naive.some((s) => s.op === "createTable")).toBe(true);
  });

  it("is a no-op when the old table is absent from the baseline (ledger idempotency)", () => {
    // Baseline already carries the NEW name — the rename was baked in earlier.
    const baked = snap([tbl("purchase_orders")]);
    const steps = diffSchema(baked, baked, [], [{ from: "orders", to: "purchase_orders" }]);
    expect(steps).toEqual([]);
  });

  it("skips a rename whose target name already exists (collision guard)", () => {
    const prev = snap([tbl("orders"), tbl("purchase_orders")]);
    const next = snap([tbl("orders"), tbl("purchase_orders")]);
    const steps = diffSchema(prev, next, [], [{ from: "orders", to: "purchase_orders" }]);
    expect(steps.some((s) => s.op === "renameTable")).toBe(false);
  });

  it("renders renameTable to Postgres DDL (schema-qualified source, bare target)", () => {
    const withSchema = (name: string): TableShape => ({ ...tbl(name), schema: "sales" });
    const steps = diffSchema(
      snap([withSchema("orders")]),
      snap([withSchema("purchase_orders")]),
      [],
      [{ from: "orders", to: "purchase_orders", schema: "sales" }],
    );
    expect(steps.map(renderPgStep)).toEqual([
      'ALTER TABLE "sales"."orders" RENAME TO "purchase_orders";',
    ]);
  });
});

describe("diffSchema — renameIndex collapse (M-T2.1 a)", () => {
  // A single table carrying one FK index whose NAME embeds the table + column
  // stem — the derived-name shape a real FK / performance index has.
  const fkTable = (table: string, col: string): TableShape => ({
    name: table,
    ownerModule: "Sales",
    columns: [
      { name: "id", type: { kind: "uuid" }, nullable: false },
      { name: col, type: { kind: "uuid" }, nullable: false },
    ],
    primaryKey: ["id"],
    foreignKeys: [{ column: col, refTable: "customers", onDelete: "restrict" }],
    indexes: [{ name: `${table}_${col}_idx`, table, columns: [col], unique: false }],
  });
  const snap = (tables: TableShape[]): SchemaSnapshot => ({ schemaVersion: 1, tables });

  it("collapses the derived FK index to renameIndex on a TABLE rename — zero index drop/create", () => {
    const steps = diffSchema(
      snap([fkTable("orders", "customer")]),
      snap([fkTable("purchase_orders", "customer")]),
      [],
      [{ from: "orders", to: "purchase_orders" }],
    );
    expect(steps.filter((s) => s.op === "renameIndex")).toEqual([
      {
        op: "renameIndex",
        from: "orders_customer_idx",
        to: "purchase_orders_customer_idx",
        schema: undefined,
      },
    ]);
    expect(steps.some((s) => s.op === "dropIndex" || s.op === "addIndex")).toBe(false);
  });

  it("collapses the derived FK index to renameIndex on a COLUMN rename — zero index drop/create", () => {
    const steps = diffSchema(
      snap([fkTable("orders", "customer")]),
      snap([fkTable("orders", "buyer")]),
      [{ table: "orders", from: "customer", to: "buyer" }],
    );
    expect(steps.filter((s) => s.op === "renameIndex")).toEqual([
      {
        op: "renameIndex",
        from: "orders_customer_idx",
        to: "orders_buyer_idx",
        schema: undefined,
      },
    ]);
    expect(steps.some((s) => s.op === "dropIndex" || s.op === "addIndex")).toBe(false);
  });

  it("renders renameIndex to Postgres DDL (schema-qualified source, bare target) and Ecto execute", () => {
    const withSchema = (t: TableShape): TableShape => ({ ...t, schema: "sales" });
    const steps = diffSchema(
      snap([withSchema(fkTable("orders", "customer"))]),
      snap([withSchema(fkTable("purchase_orders", "customer"))]),
      [],
      [{ from: "orders", to: "purchase_orders", schema: "sales" }],
    );
    const rename = steps.find((s) => s.op === "renameIndex")!;
    expect(renderPgStep(rename)).toBe(
      'ALTER INDEX "sales"."orders_customer_idx" RENAME TO "purchase_orders_customer_idx";',
    );
    expect(renderEctoStep(rename)).toEqual([
      'execute("ALTER INDEX \\"sales\\".\\"orders_customer_idx\\" RENAME TO \\"purchase_orders_customer_idx\\"")',
    ]);
  });

  it("does NOT collapse when uniqueness differs (genuine drop + add)", () => {
    const plain = fkTable("orders", "customer");
    const uniq: TableShape = {
      ...plain,
      indexes: [
        { name: "orders_customer_uq", table: "orders", columns: ["customer"], unique: true },
      ],
    };
    const steps = diffSchema(snap([plain]), snap([uniq]));
    expect(steps.some((s) => s.op === "renameIndex")).toBe(false);
    expect(steps.some((s) => s.op === "dropIndex")).toBe(true);
    expect(steps.some((s) => s.op === "addIndex")).toBe(true);
  });
});

describe("buildMigrations — table/aggregate rename intent (M-T2.1)", () => {
  // Same aggregate under its OLD and NEW name; the OLD build supplies the
  // baseline snapshot (so the on-disk names are exactly what the schema emitter
  // produced), the NEW build carries the `migration` block.
  const SRC = (aggName: string) => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate ${aggName} is optimisticallyConcurrent {
        total: int
        tags: Tag id[]
        charges: Cost[]
        contains lines: Line[]
        entity Line { sku: string }
      }
      aggregate Tag is optimisticallyConcurrent { label: string }
      valueObject Cost {
        amount: int
        currency: string
      }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
}`;

  const buildBaselineAndNext = async () => {
    const oldLoom = await buildLoomModel(withPlurals(SRC("Order")));
    const baseline: SchemaSnapshot = {
      ...schemaFromModule(oldLoom.systems[0]!.subdomains[0]!),
    };
    const newLoom = await buildLoomModel(
      withPlurals(
        `${SRC("PurchaseOrder")}\nmigration "rename-order" { Order -> PurchaseOrder }`,
        SRC("Order"),
      ),
    );
    return { baseline, newLoom };
  };

  it("renames the root table + owned child tables and their FK columns — no data-losing drop", async () => {
    const { baseline, newLoom } = await buildBaselineAndNext();
    const out = contextDeltas(
      theSystem(newLoom),
      chainStore(theSystem(newLoom), { Sales: baseline }),
      {
        tableRenameIntents: newLoom.tableRenameIntents,
      },
    );
    const steps = out[0]!.steps;
    const renamedTables = steps
      .filter((s): s is Extract<MigrationStep, { op: "renameTable" }> => s.op === "renameTable")
      .map((s) => `${s.from}->${s.to}`)
      .sort();
    expect(renamedTables).toEqual([
      "order_charges->purchase_order_charges", // value-object collection child
      "order_tags->purchase_order_tags", // association join table
      "orders->purchase_orders", // aggregate root
    ]);
    // The owner FK column on every owned table moves `order_id -> purchase_order_id`.
    const fkRenames = steps
      .filter(
        (s): s is Extract<MigrationStep, { op: "renameColumn" }> =>
          s.op === "renameColumn" && s.from === "order_id" && s.to === "purchase_order_id",
      )
      .map((s) => s.table)
      .sort();
    expect(fkRenames).toEqual(["lines", "purchase_order_charges", "purchase_order_tags"]);
    // The whole point: the rename is NON-destructive — no dropped/created table
    // or dropped column smuggles data loss past the gate.
    expect(steps.some((s) => s.op === "dropTable" || s.op === "createTable")).toBe(false);
    expect(steps.some((s) => s.op === "dropColumn")).toBe(false);
    // …and the derived FK indexes on every owned child table rename in place
    // (M-T2.1 a) rather than churning through drop + recreate.
    const renamedIndexes = steps
      .filter((s): s is Extract<MigrationStep, { op: "renameIndex" }> => s.op === "renameIndex")
      .map((s) => `${s.from}->${s.to}`)
      .sort();
    expect(renamedIndexes).toEqual([
      "lines_order_id_idx->lines_purchase_order_id_idx",
      "order_charges_order_id_idx->purchase_order_charges_purchase_order_id_idx",
      "order_tags_tag_id_idx->purchase_order_tags_tag_id_idx",
    ]);
    expect(steps.some((s) => s.op === "dropIndex" || s.op === "addIndex")).toBe(false);
  });

  it("is inert once the rename is baked into the baseline (ledger idempotency)", async () => {
    const { newLoom } = await buildBaselineAndNext();
    // Baseline already reflects the NEW aggregate name.
    const baked: SchemaSnapshot = {
      ...schemaFromModule(newLoom.systems[0]!.subdomains[0]!),
    };
    const out = contextDeltas(
      theSystem(newLoom),
      chainStore(theSystem(newLoom), { Sales: baked }),
      {
        tableRenameIntents: newLoom.tableRenameIntents,
      },
    );
    expect(out[0]!.steps).toEqual([]);
  });
});

describe("buildMigrations — sibling reference-collection targetFk cascade (M-T2.1 b)", () => {
  // Module `Sales` owns the renamed aggregate; module `Fulfilment` owns a
  // SIBLING aggregate whose reference collection targets it — so the join
  // table's `targetFk` column lives in ANOTHER module than the rename intent.
  const SRC = (aggName: string) => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate ${aggName} is optimisticallyConcurrent { total: int }
    }
  }
  subdomain Fulfilment {
    context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent { parcels: Orders.${aggName} id[] }
    }
  }
  deployable sales { platform: node, contexts: [Orders], port: 3000, serves: none
}
  deployable ship { platform: node, contexts: [Shipping], port: 3001, serves: none
}
}`;

  const build = async () => {
    const oldLoom = await buildLoomModel(withPlurals(SRC("Order")));
    const oldSys = oldLoom.systems[0]!;
    const byModule = (sys: typeof oldSys, name: string) =>
      sys.subdomains.find((s) => s.name === name)!;
    const baseSales: SchemaSnapshot = {
      ...schemaFromModule(byModule(oldSys, "Sales")),
    };
    const baseFulfilment: SchemaSnapshot = {
      ...schemaFromModule(byModule(oldSys, "Fulfilment")),
    };
    const newLoom = await buildLoomModel(
      withPlurals(
        `${SRC("PurchaseOrder")}\nmigration "rename-order" { Order -> PurchaseOrder }`,
        SRC("Order"),
      ),
    );
    const out = contextDeltas(
      theSystem(newLoom),
      chainStore(theSystem(newLoom), { Sales: baseSales, Fulfilment: baseFulfilment }),
      { tableRenameIntents: newLoom.tableRenameIntents },
    );
    return out;
  };

  it("renames the sibling join table's targetFk column across modules — no destructive step anywhere", async () => {
    const out = await build();
    const fulfilment = out.find((m) => m.module === "Shipping")!;
    // The join table `shipment_parcels` lives in Fulfilment; its `order_id`
    // targetFk cascades to `purchase_order_id` even though the rename intent
    // belongs to Sales.
    expect(
      fulfilment.steps.some(
        (s) =>
          s.op === "renameColumn" &&
          s.table === "shipment_parcels" &&
          s.from === "order_id" &&
          s.to === "purchase_order_id",
      ),
    ).toBe(true);
    // The whole point: an aggregate rename emits ZERO destructive steps
    // anywhere in the system (both modules).
    const destructive = out.flatMap((m) =>
      m.steps.filter(
        (s) =>
          s.op === "dropTable" ||
          s.op === "dropColumn" ||
          (s.op === "addColumn" && !s.column.nullable && s.column.default === undefined),
      ),
    );
    expect(destructive).toEqual([]);
    // …and the join table's derived targetFk index rides along via renameIndex
    // (slice a), not a drop+recreate.
    expect(
      fulfilment.steps.some(
        (s) =>
          s.op === "renameIndex" &&
          s.from === "shipment_parcels_order_id_idx" &&
          s.to === "shipment_parcels_purchase_order_id_idx",
      ),
    ).toBe(true);
    expect(fulfilment.steps.some((s) => s.op === "dropIndex" || s.op === "addIndex")).toBe(false);
  });
});

describe("buildMigrations — migration-block rename intent (M-T2.1)", () => {
  const RENAME_SRC = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { quantity: int }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
}
migration "rename-qty" { Order.qty -> quantity }
`;

  it("emits an explicit renameColumn (no drop) when a migration block renames a field", async () => {
    const loom = await buildLoomModel(withPlurals(RENAME_SRC));
    const sys = theSystem(loom);
    // Baseline still carries the OLD column name `qty`.
    const next = schemaFromModule(sys.subdomains[0]!);
    const baseline = withModifiedTable(next, "orders", (t) => ({
      ...t,
      columns: t.columns.map((c) => (c.name === "quantity" ? { ...c, name: "qty" } : c)),
    }));
    const out = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      renameIntents: loom.renameIntents,
    });
    const steps = out[0]!.steps;
    expect(
      steps.some((s) => s.op === "renameColumn" && s.from === "qty" && s.to === "quantity"),
    ).toBe(true);
    expect(steps.some((s) => s.op === "dropColumn")).toBe(false);
    expect(steps.some((s) => s.op === "addColumn")).toBe(false);
  });

  it("is inert once the rename is baked into the baseline (ledger idempotency)", async () => {
    const loom = await buildLoomModel(withPlurals(RENAME_SRC));
    const sys = theSystem(loom);
    // Baseline already has the NEW name — the ledger block must be a no-op now.
    const baseline: SchemaSnapshot = {
      ...schemaFromModule(sys.subdomains[0]!),
    };
    const out = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      renameIntents: loom.renameIntents,
    });
    expect(out[0]!.steps).toEqual([]);
  });

  // Regression (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/repo-code-review-2026-07.md S1): a TPH concrete owns
  // NO table of its own — its columns live on the TPH root's shared table.  A
  // `rename Concrete.x -> y` must target the BASE table (`parties`), not a
  // nonexistent `<concrete>s` table; otherwise diffTable never sees the intent
  // and the declared rename silently degrades to a drop+add (data loss).
  const TPH_RENAME_SRC = `
system Reg {
  subdomain Registry {
    context Parties has handlers {
      abstract aggregate Party is optimisticallyConcurrent {
        name: string
      }
      aggregate Customer extends Party is optimisticallyConcurrent {
        creditCap: int
      }
    }
  }
  deployable api { platform: node, contexts: [Parties], port: 3000, serves: none
}
  storage pg { type: postgres }
  resource partiesState { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
}
migration "rename-credit" { Customer.creditLimit -> creditCap }
`;

  it("routes a TPH concrete rename onto the base's shared table", async () => {
    const loom = await buildLoomModel(withPlurals(TPH_RENAME_SRC));
    const sys = theSystem(loom);
    // Baseline carries the OLD column name `credit_limit` on the SHARED base
    // table `parties` (the concrete has no table).
    const next = schemaFromModule(sys.subdomains[0]!);
    const baseline = withModifiedTable(next, "parties", (t) => ({
      ...t,
      columns: t.columns.map((c) => (c.name === "credit_cap" ? { ...c, name: "credit_limit" } : c)),
    }));
    const out = contextDeltas(sys, chainStore(sys, { Registry: baseline }), {
      renameIntents: loom.renameIntents,
    });
    const steps = out[0]!.steps;
    expect(
      steps.some(
        (s) =>
          s.op === "renameColumn" &&
          s.table === "parties" &&
          s.from === "credit_limit" &&
          s.to === "credit_cap",
      ),
    ).toBe(true);
    // NOT degraded to a drop+add (which would lose the column's data).
    expect(steps.some((s) => s.op === "dropColumn")).toBe(false);
    expect(steps.some((s) => s.op === "addColumn")).toBe(false);
  });
});

describe("buildMigrations", () => {
  it("returns one context chain per hosted context, named Initial on its first run", async () => {
    const { sys } = await loadShop();
    const out = contextDeltas(sys, chainStore(sys));
    expect(out).toHaveLength(1);
    expect(out[0]!.module).toBe("Orders");
    expect(out[0]!.name).toBe("Initial");
    expect(out[0]!.steps.length).toBeGreaterThan(0);
  });

  it("returns empty steps when the snapshot already matches", async () => {
    const { sys, module } = await loadShop();
    const snap = schemaFromModule(module);
    const baseline: SchemaSnapshot = snap;
    const out = contextDeltas(sys, chainStore(sys, { Sales: baseline }));
    expect(out).toHaveLength(1);
    expect(out[0]!.steps).toEqual([]);
  });

  it("derives a non-Initial delta when the snapshot differs", async () => {
    const { sys, module } = await loadShop();
    const next = schemaFromModule(module);
    const stale = withModifiedTable(next, "orders", (t) => ({
      ...t,
      columns: t.columns.filter((c) => c.name !== "total"),
    }));
    const baseline: SchemaSnapshot = stale;
    // Re-adding the non-optional `total` column is a NOT-NULL add on a
    // pre-existing table with nothing to fill it → refused; classify it, so this
    // test exercises only the delta.
    const out = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      destructiveRefusals: [],
    });
    expect(out[0]!.steps.length).toBeGreaterThan(0);
    expect(out[0]!.name).not.toBe("Initial");
  });

  it("skips contexts no needsDb deployable hosts", async () => {
    // Two contexts, only one is hosted by a needsDb deployable.
    const loom = await buildLoomModel(
      withPlurals(`
system Twin {
  subdomain A { context Ca has handlers { aggregate X is optimisticallyConcurrent { n: int } } }
  subdomain B { context Cb { aggregate Y is optimisticallyConcurrent { n: int } } }
  deployable api { platform: node, contexts: [Ca], port: 3000, serves: none
}
}
`),
    );
    const out = buildMigrations(loom.systems[0]!, memorySnapshotStore());
    expect(out.map((m) => `${m.chain}:${m.module}`)).toEqual(["deployable:api", "context:Ca"]);
  });
});

describe("buildMigrations — workflow saga tables land in the context schema", () => {
  // A workflow is context-owned, so its saga tables (correlation-state row +
  // event-log stream) belong in the owning context's schema — beside its
  // aggregate tables — not `public`, where two contexts with a same-named
  // workflow would collide.  Regression for the `archival_tracker_events`
  // escape (generated-code-ddd-review-2026-07 P2).
  // End-to-end via `buildMigrations` so the real resolver wiring (aggregate
  // `schemaOf` + the new context `contextSchemaOf`) is exercised together.
  async function sagaSchemas(src: string) {
    const loom = await buildLoomModel(withPlurals(src));
    const out = contextDeltas(theSystem(loom), chainStore(theSystem(loom)));
    return out[0]!.next.tables;
  }

  // A context body with an event-sourced (`_events`) and a correlation-state
  // (`tallies`) saga workflow; `BIND` sets the state resource (or nothing).
  const src = (bind: string) => `system S { subdomain M { context Ord has handlers {
  aggregate Order is optimisticallyConcurrent { status: string  operation place() { status := "P"  emit OrderPlaced { order: id } } }
  event OrderPlaced { order: Order id }
  event PaymentRegistered { order: Order id, amount: int }
  workflow Tally persistedAs: eventLog {
    orderId: Order id
    total: int
    create(p: OrderPlaced) by p.order { emit PaymentRegistered { order: p.order, amount: 0 } }
    apply(pr: PaymentRegistered) { total := total + pr.amount }
  }
  workflow Ledger {
    orderId: Order id
    seen: int
    create(p: OrderPlaced) by p.order { }
  }
} } api A has routes(of: M) storage pg { type: postgres }
  ${bind}
  deployable api { platform: node contexts: [Ord] serves: A ${bind ? "dataSources: [ordState] " : ""}port: 3000 } }`;

  it("stamps the context schema on both saga tables (default snake(ctx))", async () => {
    const tables = await sagaSchemas(src("resource ordState { for: Ord, kind: state, use: pg }"));
    // The ES workflow's stream now lives in the single per-context event log
    // `<ctx>_events` (event-log-architecture.md), not a per-workflow table.
    const stream = tables.find((t) => t.name === "ord_events")!;
    const state = tables.find((t) => t.name === "ledgers")!;
    const orders = tables.find((t) => t.name === "orders")!;
    // Saga tables share the context's aggregate schema (default `snake(ctx)`).
    expect(orders.schema).toBe("ord");
    expect(stream.schema).toBe("ord");
    expect(state.schema).toBe("ord");
  });

  it("honours an explicit `schema:` override for the saga tables", async () => {
    const tables = await sagaSchemas(
      src('resource ordState { for: Ord, kind: state, use: pg, schema: "sales" }'),
    );
    expect(tables.find((t) => t.name === "ord_events")?.schema).toBe("sales");
    expect(tables.find((t) => t.name === "ledgers")?.schema).toBe("sales");
  });

  it("puts saga tables in the context's default schema when no resource binds one", async () => {
    const tables = await sagaSchemas(src(""));
    // Every table a context owns carries its schema, so it belongs to the
    // context's chain; an aggregate's table follows its (missing) binding.
    expect(tables.find((t) => t.name === "ord_events")?.schema).toBe("ord");
    expect(tables.find((t) => t.name === "ledgers")?.schema).toBe("ord");
    expect(tables.find((t) => t.name === "orders")?.schema).toBeUndefined();
  });
});

describe("migrationsOwner enrichment", () => {
  it("uses the first needsDb deployable for bare modules-list deployables", async () => {
    const { sys } = await loadShop();
    expect(sys.subdomains[0]!.migrationsOwner).toBe("api");
  });

  it("D-STORAGE-SPLIT: migrationsOwner picks the first needsDb deployable hosting the subdomain's contexts", async () => {
    const loom = await buildLoomModel(
      withPlurals(`
system S {
  subdomain M { context C has handlers { aggregate X is optimisticallyConcurrent { n: int } } }
  storage pg { type: postgres }
  deployable first { platform: node, contexts: [C], port: 3000, serves: none
}
  deployable second { platform: dotnet, contexts: [C], port: 3001, serves: none
}
}
`),
    );
    // Both deployables host C and both needsDb; declaration order wins.
    expect(loom.systems[0]!.subdomains[0]!.migrationsOwner).toBe("first");
  });
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function withModifiedTable(
  snap: SchemaSnapshot,
  tableName: string,
  fn: (t: SchemaSnapshot["tables"][number]) => SchemaSnapshot["tables"][number],
): SchemaSnapshot {
  return {
    ...snap,
    tables: snap.tables.map((t) => (t.name === tableName ? fn(t) : t)),
  };
}

// ---------------------------------------------------------------------------
// Document shape (D-DOCUMENT-AXIS, shape: document) — a document
// aggregate collapses to one `(id, data jsonb, version)` table; its parts
// fold into `data` (no part table) and reference collections become id
// arrays in `data` (no join table).
// ---------------------------------------------------------------------------

const DOC_SOURCE = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Cart is optimisticallyConcurrent {
        customer: Customer id
        total: int
        contains lines: CartLine[]
        entity CartLine { quantity: int }
      }
      aggregate Customer is optimisticallyConcurrent { name: string }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg, shape: { Cart: document } }
}
`;

describe("schemaFromModule — document shape", () => {
  async function loadDoc() {
    const loom = await buildLoomModel(withPlurals(DOC_SOURCE));
    return loom.systems[0]!.subdomains[0]!;
  }

  it("collapses a shape: document aggregate to (id, data, row_version) with no part table", async () => {
    const module = await loadDoc();
    const snap = schemaFromModule(module);
    // Cart is a document → one `carts` table, no `cart_lines` part table.
    // Customer stays relational.
    expect(snap.tables.map((t) => t.name)).toEqual(["carts", "customers"]);
    const carts = snap.tables.find((t) => t.name === "carts")!;
    expect(carts.columns.map((c) => c.name)).toEqual(["id", "data", "row_version"]);
    expect(carts.columns.find((c) => c.name === "data")!.type).toEqual({ kind: "json" });
    expect(carts.columns.find((c) => c.name === "row_version")!.type).toEqual({ kind: "int" });
    expect(carts.primaryKey).toEqual(["id"]);
    // No FK to customers — the `Customer id` reference rides inside `data`.
    expect(carts.foreignKeys).toEqual([]);
    expect(carts.indexes).toEqual([]);
  });

  it("leaves relational siblings untouched", async () => {
    const module = await loadDoc();
    const customers = schemaFromModule(module).tables.find((t) => t.name === "customers")!;
    expect(customers.columns.map((c) => c.name)).toEqual(["id", "name", "row_version"]);
  });
});

describe("schemaFromModule — embedded shape", () => {
  const EMBEDDED_SOURCE = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Cart is optimisticallyConcurrent {
        customer: Customer id
        total: int
        contains lines: CartLine[]
        entity CartLine { quantity: int }
      }
      aggregate Customer is optimisticallyConcurrent { name: string }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg, shape: { Cart: embedded } }
}
`;

  it("keeps the queryable root + one JSONB column per containment, no part table", async () => {
    const loom = await buildLoomModel(withPlurals(EMBEDDED_SOURCE));
    const snap = schemaFromModule(loom.systems[0]!.subdomains[0]!);
    // Cart embeds → one `carts` table, no `cart_lines` part table.
    expect(snap.tables.map((t) => t.name)).toEqual(["carts", "customers"]);
    const carts = snap.tables.find((t) => t.name === "carts")!;
    // Root stays columns; the containment folds into a JSONB `lines` column.
    expect(carts.columns.map((c) => c.name)).toEqual([
      "id",
      "customer_id",
      "total",
      "row_version",
      "lines",
    ]);
    expect(carts.columns.find((c) => c.name === "lines")!.type).toEqual({ kind: "json" });
    expect(carts.columns.find((c) => c.name === "total")!.type).toEqual({ kind: "int" });
    // The `Customer id` reference stays a queryable FK column (unlike document).
    expect(carts.foreignKeys.map((fk) => fk.column)).toEqual(["customer_id"]);
  });
});

describe("buildMigrations — binding layout", () => {
  it("honours a `resource shape: { Cart: document }` entry for an aggregate with no other layout", async () => {
    const loom = await buildLoomModel(
      withPlurals(`
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Cart is optimisticallyConcurrent { total: int }
    }
  }
  storage pg { type: postgres }
  resource cartsState { for: Orders, kind: state, use: pg,  shape: { Cart: document } }
  deployable api { platform: dotnet, contexts: [Orders], dataSources: [cartsState], port: 5000, serves: none
}
}
`),
    );
    const sys = theSystem(loom);
    const migs = contextDeltas(sys, chainStore(sys));
    const sales = migs.find((mi) => mi.module === "Orders")!;
    const carts = sales.next.tables.find((t) => t.name === "carts")!;
    // The binding's entry makes it a document; no other declaration carries a layout.
    expect(carts.columns.map((c) => c.name)).toEqual(["id", "data", "row_version"]);
  });
});

// ---------------------------------------------------------------------------
// A8 hardening repros (audit findings 16–19): duplicate-table guard,
// schema-qualified deltas, FK-ordered drops, destructive-change gate.
// ---------------------------------------------------------------------------

/** Minimal one-column TableShape helper for hand-built diff snapshots. */
function tbl(
  name: string,
  columns: TableShape["columns"],
  extra: Partial<TableShape> = {},
): TableShape {
  return {
    name,
    ownerModule: "M",
    columns,
    primaryKey: ["id"],
    foreignKeys: [],
    indexes: [],
    ...extra,
  };
}

describe("A8.4 — duplicate-table guard", () => {
  it("errors when two same-named aggregates in sibling contexts map to one table", async () => {
    const loom = await buildLoomModel(
      withPlurals(`
system Shop {
  subdomain Commerce {
    context Sales has handlers {
      aggregate Order is optimisticallyConcurrent { total: int }
    }
    context Billing has handlers {
      aggregate Order is optimisticallyConcurrent { amount: int }
    }
  }
  deployable api { platform: node, contexts: [Sales, Billing], port: 3000, serves: none
}
}
`),
    );
    const diags = validateLoomModel(loom);
    const dup = diags.filter((d) => d.code === "loom.duplicate-table");
    expect(dup.length).toBeGreaterThan(0);
    expect(dup[0]!.message).toContain("public.orders");
  });

  it("accepts the same shape once each context has its own dataSource schema", async () => {
    const loom = await buildLoomModel(
      withPlurals(`
system Shop {
  subdomain Commerce {
    context Sales has handlers {
      aggregate Order is optimisticallyConcurrent { total: int }
    }
    context Billing has handlers {
      aggregate Order is optimisticallyConcurrent { amount: int }
    }
  }
  storage pg { type: postgres }
  resource salesState { for: Sales, kind: state, use: pg, schema: "sales" }
  resource billingState { for: Billing, kind: state, use: pg, schema: "billing" }
  deployable api {
    platform: node, contexts: [Sales, Billing],
    dataSources: [salesState, billingState], port: 3000, serves: none
}
}
`),
    );
    const diags = validateLoomModel(loom);
    expect(diags.filter((d) => d.code === "loom.duplicate-table")).toEqual([]);
    // And the migration derives two correctly-qualified `orders` relations,
    // one per schema — the identity-based resolution (not name-only).
    const migs = contextDeltas(theSystem(loom), chainStore(theSystem(loom)));
    const orders = migs.flatMap((m) => m.next.tables).filter((t) => t.name === "orders");
    expect(orders.map((t) => t.schema).sort()).toEqual(["billing", "sales"]);
  });
});

describe("A8.1 — schema-qualified ALTER / DROP deltas", () => {
  it("carries the table schema onto alter/drop steps and renders it qualified", () => {
    const prev = {
      schemaVersion: 1 as const,
      tables: [
        tbl(
          "orders",
          [
            { name: "id", type: { kind: "uuid" as const }, nullable: false },
            { name: "total", type: { kind: "int" as const }, nullable: false },
            { name: "legacy", type: { kind: "text" as const }, nullable: true },
          ],
          { schema: "sales" },
        ),
      ],
    };
    const next = {
      schemaVersion: 1 as const,
      tables: [
        tbl(
          "orders",
          [
            { name: "id", type: { kind: "uuid" as const }, nullable: false },
            // total flips to nullable → alterColumnNullable; legacy dropped.
            { name: "total", type: { kind: "int" as const }, nullable: true },
          ],
          { schema: "sales" },
        ),
      ],
    };
    const steps = diffSchema(prev, next);
    const drop = steps.find((s) => s.op === "dropColumn")!;
    const alter = steps.find((s) => s.op === "alterColumnNullable")!;
    expect(drop).toMatchObject({ schema: "sales", table: "orders", name: "legacy" });
    expect(alter).toMatchObject({ schema: "sales", table: "orders", name: "total" });
    expect(renderPgStep(drop)).toBe('ALTER TABLE "sales"."orders" DROP COLUMN "legacy";');
    expect(renderPgStep(alter)).toBe(
      'ALTER TABLE "sales"."orders" ALTER COLUMN "total" DROP NOT NULL;',
    );
  });

  it("reads an old unqualified snapshot as the same (now-qualified) table, not drop+create", () => {
    // Baseline written before schema-qualification (no `schema` field); the
    // current source resolves it into `sales`.  The diff must reconcile them
    // as one table (a column add), NOT drop `public.orders` + create
    // `sales.orders`.
    const prev = {
      schemaVersion: 1 as const,
      tables: [tbl("orders", [{ name: "id", type: { kind: "uuid" as const }, nullable: false }])],
    };
    const next = {
      schemaVersion: 1 as const,
      tables: [
        tbl(
          "orders",
          [
            { name: "id", type: { kind: "uuid" as const }, nullable: false },
            { name: "note", type: { kind: "text" as const }, nullable: true },
          ],
          { schema: "sales" },
        ),
      ],
    };
    const steps = diffSchema(prev, next);
    expect(steps.some((s) => s.op === "dropTable")).toBe(false);
    expect(steps.some((s) => s.op === "createTable")).toBe(false);
    expect(steps.filter((s) => s.op === "addColumn")).toHaveLength(1);
  });
});

describe("A8.2 — FK-ordered drops", () => {
  it("drops a child table before the parent it FK-references", () => {
    const prev = {
      schemaVersion: 1 as const,
      tables: [
        tbl("orders", [{ name: "id", type: { kind: "uuid" as const }, nullable: false }]),
        tbl(
          "order_lines",
          [
            { name: "id", type: { kind: "uuid" as const }, nullable: false },
            { name: "order_id", type: { kind: "uuid" as const }, nullable: false },
          ],
          {
            foreignKeys: [{ column: "order_id", refTable: "orders", onDelete: "cascade" }],
          },
        ),
      ],
    };
    const steps = diffSchema(prev, { schemaVersion: 1, tables: [] });
    const drops = steps
      .filter((s): s is Extract<MigrationStep, { op: "dropTable" }> => s.op === "dropTable")
      .map((s) => s.name);
    // Child first — otherwise "cannot drop table orders … order_lines depends on it".
    expect(drops).toEqual(["order_lines", "orders"]);
  });

  it("emits column-level FK drops before the table drops they unblock", () => {
    // `orders` survives but loses its FK column to `regions`; `regions` is
    // dropped.  The dropColumn on orders must precede the dropTable on regions.
    const prev = {
      schemaVersion: 1 as const,
      tables: [
        tbl(
          "orders",
          [
            { name: "id", type: { kind: "uuid" as const }, nullable: false },
            { name: "region_id", type: { kind: "uuid" as const }, nullable: false },
          ],
          { foreignKeys: [{ column: "region_id", refTable: "regions", onDelete: "restrict" }] },
        ),
        tbl("regions", [{ name: "id", type: { kind: "uuid" as const }, nullable: false }]),
      ],
    };
    const next = {
      schemaVersion: 1 as const,
      tables: [tbl("orders", [{ name: "id", type: { kind: "uuid" as const }, nullable: false }])],
    };
    const steps = applyDestructivePolicy(diffSchema(prev, next), prev, {
      allowDestructive: true,
      module: "M",
    });
    const dropColIdx = steps.findIndex((s) => s.op === "dropColumn" && s.name === "region_id");
    const dropTblIdx = steps.findIndex((s) => s.op === "dropTable" && s.name === "regions");
    expect(dropColIdx).toBeGreaterThanOrEqual(0);
    expect(dropTblIdx).toBeGreaterThan(dropColIdx);
  });
});

describe("A8.3 — destructive-change gate", () => {
  const idCol = { name: "id", type: { kind: "uuid" as const }, nullable: false };

  it("collapses a same-type drop+add on one table into a renameColumn", () => {
    const prev = {
      schemaVersion: 1 as const,
      tables: [
        tbl("users", [
          idCol,
          { name: "full_name", type: { kind: "text" as const }, nullable: false },
        ]),
      ],
    };
    const next = {
      schemaVersion: 1 as const,
      tables: [
        tbl("users", [idCol, { name: "name", type: { kind: "text" as const }, nullable: false }]),
      ],
    };
    const steps = applyDestructivePolicy(diffSchema(prev, next), prev, {
      allowDestructive: false,
      module: "M",
    });
    expect(steps).toEqual([
      {
        op: "renameColumn",
        table: "users",
        from: "full_name",
        to: "name",
        type: { kind: "text" },
      },
    ]);
    expect(renderPgStep(steps[0]!)).toBe(
      'ALTER TABLE "users" RENAME COLUMN "full_name" TO "name";',
    );
  });

  it("does NOT collapse when the drop/add types differ (stays destructive)", () => {
    const prev = {
      schemaVersion: 1 as const,
      tables: [
        tbl("users", [idCol, { name: "age", type: { kind: "text" as const }, nullable: false }]),
      ],
    };
    const next = {
      schemaVersion: 1 as const,
      tables: [
        tbl("users", [idCol, { name: "years", type: { kind: "int" as const }, nullable: false }]),
      ],
    };
    expect(() =>
      applyDestructivePolicy(diffSchema(prev, next), prev, {
        allowDestructive: false,
        module: "M",
      }),
    ).toThrow(MigrationDestructiveError);
  });

  // Regression (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/repo-code-review-2026-07.md S2): a same-column TYPE
  // change emits `alterColumnType` (`ALTER ... TYPE t USING col::t`), which can
  // fail at apply time (`string -> int` on a non-numeric row) or truncate
  // (`decimal -> int`).  It must be gated by the destructive policy — previously
  // it slipped through ungated.
  it("gates a same-column type change (alterColumnType) behind --allow-destructive", () => {
    const prev = {
      schemaVersion: 1 as const,
      tables: [
        tbl("orders", [idCol, { name: "total", type: { kind: "text" as const }, nullable: false }]),
      ],
    };
    const next = {
      schemaVersion: 1 as const,
      tables: [
        tbl("orders", [idCol, { name: "total", type: { kind: "int" as const }, nullable: false }]),
      ],
    };
    const raw = diffSchema(prev, next);
    // Sanity: the diff is a same-column type change, not a drop+add.
    expect(raw.some((s) => s.op === "alterColumnType")).toBe(true);
    // Gated off by default.
    expect(() =>
      applyDestructivePolicy(raw, prev, { allowDestructive: false, module: "M" }),
    ).toThrow(MigrationDestructiveError);
    // Passes through under --allow-destructive.
    const allowed = applyDestructivePolicy(raw, prev, { allowDestructive: true, module: "M" });
    expect(allowed.some((s) => s.op === "alterColumnType")).toBe(true);
  });

  // `datetime → date` drops the time-of-day (and, cast in the session zone, can
  // move the day), so the narrowing is destructive like any type change: gated
  // without --allow-destructive, and emitted as `TYPE DATE USING col::DATE`.
  it("gates a datetime → date narrowing behind --allow-destructive and renders DATE", () => {
    const at = (kind: "datetime" | "date") => ({
      schemaVersion: 1 as const,
      tables: [tbl("patients", [idCol, { name: "born", type: { kind }, nullable: false }])],
    });
    const prev = at("datetime");
    const raw = diffSchema(prev, at("date"));
    const step = raw.find((s) => s.op === "alterColumnType");
    expect(step).toBeDefined();
    expect(() =>
      applyDestructivePolicy(raw, prev, { allowDestructive: false, module: "M" }),
    ).toThrow(MigrationDestructiveError);
    const allowed = applyDestructivePolicy(raw, prev, { allowDestructive: true, module: "M" });
    const sql = allowed.map((s) => renderPgStep(s)).join("\n");
    expect(sql).toContain(`ALTER COLUMN "born" TYPE DATE USING "born"::DATE`);
  });

  it("blocks a NOT-NULL add without a default on an existing table unless allowed", () => {
    const prev = { schemaVersion: 1 as const, tables: [tbl("orders", [idCol])] };
    const next = {
      schemaVersion: 1 as const,
      tables: [
        tbl("orders", [
          idCol,
          { name: "status", type: { kind: "text" as const }, nullable: false },
        ]),
      ],
    };
    const raw = diffSchema(prev, next);
    expect(() =>
      applyDestructivePolicy(raw, prev, { allowDestructive: false, module: "M" }),
    ).toThrow(/migration-destructive|destructive/i);
  });

  it("refuses a NOT-NULL add with no backfill even under --allow-destructive", () => {
    const prev = { schemaVersion: 1 as const, tables: [tbl("orders", [idCol])] };
    const next = {
      schemaVersion: 1 as const,
      tables: [
        tbl("orders", [
          idCol,
          { name: "status", type: { kind: "text" as const }, nullable: false },
        ]),
      ],
    };
    const refused = () =>
      applyDestructivePolicy(diffSchema(prev, next), prev, {
        allowDestructive: true,
        module: "M",
        fieldOf: () => "Order.status",
      });
    expect(refused).toThrow(MigrationBackfillRequiredError);
    // The message spells out the block to add.
    expect(refused).toThrow('migration "backfill-status" { Order.status := <value> }');
  });

  it("classifies the same add as add-nullable + backfill-TODO + SET NOT NULL when nothing is written", () => {
    const prev = { schemaVersion: 1 as const, tables: [tbl("orders", [idCol])] };
    const next = {
      schemaVersion: 1 as const,
      tables: [
        tbl("orders", [
          idCol,
          { name: "status", type: { kind: "text" as const }, nullable: false },
        ]),
      ],
    };
    const steps = applyDestructivePolicy(diffSchema(prev, next), prev, {
      allowDestructive: true,
      classifyOnly: true,
      module: "M",
    });
    expect(steps.map((s) => s.op)).toEqual(["addColumn", "sqlComment", "alterColumnNullable"]);
    const add = steps[0]!;
    expect(add.op === "addColumn" && add.column.nullable).toBe(true);
    const setNotNull = steps[2]!;
    expect(setNotNull.op === "alterColumnNullable" && setNotNull.nullable).toBe(false);
    expect(renderPgStep(steps[1]!)).toMatch(/^-- TODO backfill orders\.status/);
  });

  it("exempts first-run (Initial) migrations — nothing pre-exists to destroy", () => {
    const next = {
      schemaVersion: 1 as const,
      tables: [
        tbl("orders", [
          idCol,
          { name: "status", type: { kind: "text" as const }, nullable: false },
        ]),
      ],
    };
    // baseline null → createTable carries the NOT-NULL column inline; no gate.
    const steps = applyDestructivePolicy(diffSchema(null, next), null, {
      allowDestructive: false,
      module: "M",
    });
    expect(steps.every((s) => s.op === "createTable")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Silent-rename data-loss guard (weak-spot #1 / M-T2.1 residual).
//
// The rename heuristic in `applyDestructivePolicy` only collapses an EXACTLY
// one-drop-one-add-same-type pair.  The two shapes it structurally can't
// recognise — a rename that ALSO changes the column's type, and two renames at
// once on one table — must NEVER pass through as a silent data-losing drop+add.
// Absent `--allow-destructive` they fail fast with the dedicated
// `loom.migration-ambiguous-rename` code; the explicit rename-intent block is
// the non-lossy path.  These are the fast, daemonless per-PR pins that move
// detection off the nightly boot gate.  Each risky shape is asserted to be
// EITHER a safe migration OR the fail-fast diagnostic — never a silent drop+add.
// ---------------------------------------------------------------------------

describe("applyDestructivePolicy — silent-rename data-loss guard", () => {
  const idCol = { name: "id", type: { kind: "uuid" as const }, nullable: false };
  const users = (extra: TableShape["columns"]): SchemaSnapshot => ({
    schemaVersion: 1,
    tables: [tbl("users", [idCol, ...extra])],
  });
  const noFlag = { allowDestructive: false, module: "M" } as const;

  it("plain rename (one-drop-one-add, same type) collapses to a safe renameColumn — no data loss", () => {
    const prev = users([{ name: "full_name", type: { kind: "text" }, nullable: false }]);
    const next = users([{ name: "name", type: { kind: "text" }, nullable: false }]);
    const steps = applyDestructivePolicy(diffSchema(prev, next), prev, noFlag);
    expect(steps).toEqual([
      { op: "renameColumn", table: "users", from: "full_name", to: "name", type: { kind: "text" } },
    ]);
    // The whole point: no drop/add smuggling the column's data away.
    expect(steps.some((s) => s.op === "dropColumn" || s.op === "addColumn")).toBe(false);
  });

  it("rename+type-change fails fast with loom.migration-ambiguous-rename — never a silent drop+add", () => {
    const prev = users([{ name: "age", type: { kind: "text" }, nullable: false }]);
    const next = users([{ name: "years", type: { kind: "int" }, nullable: false }]);
    let thrown: unknown;
    try {
      applyDestructivePolicy(diffSchema(prev, next), prev, noFlag);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(MigrationAmbiguousRenameError);
    // Subclasses the destructive error so every existing catch still fires.
    expect(thrown).toBeInstanceOf(MigrationDestructiveError);
    const err = thrown as MigrationAmbiguousRenameError;
    expect(err.code).toBe("loom.migration-ambiguous-rename");
    expect(err.renames).toEqual([{ table: "users", drops: ["age"], adds: ["years"] }]);
    // The remedy is spelled out in the message.
    expect(err.message).toMatch(/migration "<name>" \{ <Aggregate>\.<oldField> -> <newField> \}/);
    // …and WHERE it goes (#30): a `migration` block is a top-level declaration,
    // and placed inside `system { }` it is a parse error the reader can't map
    // back to this hint.
    expect(err.message).toContain("TOP LEVEL of the .ddd file");
    expect(err.message).toContain("outside `system { … }`");
    // The drop/add list is still interpolated through the catalog entry.
    expect(err.message).toContain("  - users: drop [age] + add [years]");
  });

  it("rename+type-change is annotatable → renameColumn in place, no drop (the type-cast is separately gated, not a data drop)", () => {
    const prev = users([{ name: "age", type: { kind: "text" }, nullable: false }]);
    const next = users([{ name: "years", type: { kind: "int" }, nullable: false }]);
    // The annotation keeps the column IN PLACE (renameColumn), so its data is
    // never dropped.  The residual `alterColumnType` is a cast, still gated as
    // destructive on its own (text→int can truncate) — acknowledged here with
    // the flag; the point is there is NO drop of the renamed column's data.
    const steps = applyDestructivePolicy(
      diffSchema(prev, next, [{ table: "users", from: "age", to: "years" }]),
      prev,
      { allowDestructive: true, module: "M" },
    );
    expect(steps.map((s) => s.op)).toEqual(["renameColumn", "alterColumnType"]);
    expect(steps.some((s) => s.op === "dropColumn" || s.op === "addColumn")).toBe(false);
  });

  it("rename+type-change under --allow-destructive is the explicit opt-in drop+add (accepted loss)", () => {
    const prev = users([{ name: "age", type: { kind: "text" }, nullable: false }]);
    const next = users([{ name: "years", type: { kind: "int" }, nullable: true }]);
    const steps = applyDestructivePolicy(diffSchema(prev, next), prev, {
      allowDestructive: true,
      module: "M",
    });
    expect(steps.some((s) => s.op === "dropColumn" && s.name === "age")).toBe(true);
    expect(steps.some((s) => s.op === "addColumn")).toBe(true);
  });

  it("two-renames-at-once (2 drops + 2 adds) fails fast — never a silent 2×drop+add", () => {
    const prev = users([
      { name: "qty", type: { kind: "int" }, nullable: false },
      { name: "shipped_at", type: { kind: "datetime" }, nullable: false },
    ]);
    const next = users([
      { name: "quantity", type: { kind: "int" }, nullable: false },
      { name: "fulfilled_at", type: { kind: "datetime" }, nullable: false },
    ]);
    let thrown: unknown;
    try {
      applyDestructivePolicy(diffSchema(prev, next), prev, noFlag);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(MigrationAmbiguousRenameError);
    const err = thrown as MigrationAmbiguousRenameError;
    expect(err.renames).toHaveLength(1);
    expect(err.renames[0]!.drops).toEqual(["qty", "shipped_at"]);
    expect(err.renames[0]!.adds).toEqual(["quantity", "fulfilled_at"]);
  });

  it("two-renames-at-once is annotatable → two renameColumn, zero drops (the non-lossy path)", () => {
    const prev = users([
      { name: "qty", type: { kind: "int" }, nullable: false },
      { name: "shipped_at", type: { kind: "datetime" }, nullable: false },
    ]);
    const next = users([
      { name: "quantity", type: { kind: "int" }, nullable: false },
      { name: "fulfilled_at", type: { kind: "datetime" }, nullable: false },
    ]);
    const steps = applyDestructivePolicy(
      diffSchema(prev, next, [
        { table: "users", from: "qty", to: "quantity" },
        { table: "users", from: "shipped_at", to: "fulfilled_at" },
      ]),
      prev,
      noFlag,
    );
    expect(steps.filter((s) => s.op === "renameColumn")).toHaveLength(2);
    expect(steps.some((s) => s.op === "dropColumn" || s.op === "addColumn")).toBe(false);
  });

  it("a pure column drop (no matching add) stays the GENERIC destructive error — not misreported as a rename", () => {
    const prev = users([{ name: "legacy", type: { kind: "text" }, nullable: false }]);
    const next = users([]);
    let thrown: unknown;
    try {
      applyDestructivePolicy(diffSchema(prev, next), prev, noFlag);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(MigrationDestructiveError);
    expect(thrown).not.toBeInstanceOf(MigrationAmbiguousRenameError);
    expect((thrown as MigrationDestructiveError).code).toBe("loom.migration-destructive");
  });

  it("a drop + a BACKFILLED add is an intentional new column, not flagged as a rename (still gated on the drop)", () => {
    // The drop is genuinely destructive, so it still fails fast — but as the
    // generic error, because a backfilled add carries explicit intent and is
    // excluded from the rename-shape signature.  Types differ so the same-type
    // heuristic does NOT pair them into a rename in the first place.
    const prev = users([{ name: "legacy", type: { kind: "int" }, nullable: false }]);
    const next = users([{ name: "note", type: { kind: "text" }, nullable: true }]);
    let thrown: unknown;
    try {
      applyDestructivePolicy(diffSchema(prev, next), prev, {
        ...noFlag,
        backfills: [{ table: "users", column: "note", valueSql: "''" }],
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(MigrationDestructiveError);
    expect(thrown).not.toBeInstanceOf(MigrationAmbiguousRenameError);
  });

  it("backfill weave keeps the safe order: add-nullable → UPDATE → SET NOT NULL (never flip-before-backfill)", () => {
    // A mis-ordered weave (SET NOT NULL before the UPDATE) fails at apply time
    // on a populated table.  Pin the ordering so a regression is caught here,
    // per-PR, instead of only in the nightly boot gate.
    const prev = { schemaVersion: 1 as const, tables: [tbl("orders", [idCol])] };
    const next = {
      schemaVersion: 1 as const,
      tables: [tbl("orders", [idCol, { name: "status", type: { kind: "text" }, nullable: false }])],
    };
    const steps = applyDestructivePolicy(diffSchema(prev, next), prev, {
      ...noFlag,
      backfills: [{ table: "orders", column: "status", valueSql: "'pending'" }],
    });
    expect(steps.map((s) => s.op)).toEqual(["addColumn", "backfillColumn"]);
    const add = steps[0]!;
    expect(add.op === "addColumn" && add.column.nullable).toBe(true); // added nullable first
    // The NOT NULL flip rides the backfill, rendered after its UPDATE.
    expect(steps[1]).toMatchObject({ op: "backfillColumn", setNotNull: true });
    const sql = renderPgStep(steps[1]!);
    expect(sql.indexOf("UPDATE")).toBeLessThan(sql.indexOf("SET NOT NULL"));
  });
});

// ---------------------------------------------------------------------------
// Data steps (M-T2.3) — backfill weaving, the NULL→NOT-NULL flip gate, raw
// `sql` steps + the `appliedDataMigrations` snapshot ledger, and the TPH
// discriminator fix-up.
// ---------------------------------------------------------------------------

describe("buildMigrations — backfill steps (M-T2.3)", () => {
  const BF_SRC = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { quantity: int  status: string }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
}
migration "add-status" { Order.status := quantity > 0 ? "open" : "pending" }
`;

  it("weaves a declared expression backfill into a NOT-NULL add — no --allow-destructive needed", async () => {
    const loom = await buildLoomModel(withPlurals(BF_SRC));
    const sys = theSystem(loom);
    const next = schemaFromModule(sys.subdomains[0]!);
    // Baseline WITHOUT the status column — this generation adds it NOT NULL.
    const baseline = withModifiedTable(next, "orders", (t) => ({
      ...t,
      columns: t.columns.filter((c) => c.name !== "status"),
    }));
    const out = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      backfillIntents: loom.backfillIntents,
      sqlSteps: loom.sqlMigrationSteps,
    });
    const steps = out[0]!.steps;
    expect(steps.map((s) => s.op)).toEqual(["addColumn", "backfillColumn"]);
    const add = steps[0]!;
    if (add.op !== "addColumn") throw new Error("expected addColumn");
    expect(add.column.nullable).toBe(true);
    const bf = steps[1]!;
    if (bf.op !== "backfillColumn") throw new Error("expected backfillColumn");
    expect(bf).toMatchObject({
      table: "orders",
      column: "status",
      valueSql: `(CASE WHEN ("quantity" > 0) THEN 'open' ELSE 'pending' END)`,
      onlyNull: true,
      outsideTransaction: true,
      setNotNull: true,
    });
    expect(steps.map(renderPgStep).join("\n")).toContain(
      `UPDATE "orders" SET "status" = (CASE WHEN ("quantity" > 0) THEN 'open' ELSE 'pending' END) WHERE "status" IS NULL;`,
    );
  });

  it("is inert once the column exists in the baseline (ledger semantics)", async () => {
    const loom = await buildLoomModel(withPlurals(BF_SRC));
    const sys = theSystem(loom);
    const baseline: SchemaSnapshot = {
      ...schemaFromModule(sys.subdomains[0]!),
    };
    const out = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      backfillIntents: loom.backfillIntents,
    });
    expect(out[0]!.steps).toEqual([]);
  });
});

describe("applyDestructivePolicy — NULL→NOT-NULL flips (M-T2.3)", () => {
  const emptyBaseline: SchemaSnapshot = { schemaVersion: 1, tables: [] };
  const flip: MigrationStep = {
    op: "alterColumnNullable",
    table: "orders",
    name: "status",
    type: { kind: "text" },
    nullable: false,
  };

  it("gates a flip without a backfill (previously an ungated apply-time failure)", () => {
    expect(() =>
      applyDestructivePolicy([flip], emptyBaseline, { allowDestructive: false, module: "Sales" }),
    ).toThrow(MigrationDestructiveError);
  });

  it("a flip WITH a backfill becomes UPDATE → SET NOT NULL, non-destructive", () => {
    const out = applyDestructivePolicy([flip], emptyBaseline, {
      allowDestructive: false,
      module: "Sales",
      backfills: [{ table: "orders", column: "status", valueSql: "'pending'" }],
    });
    expect(out.map((s) => s.op)).toEqual(["backfillColumn"]);
    expect(out[0]).toMatchObject({ outsideTransaction: true, setNotNull: true });
  });

  it("refuses an unbackfilled flip under --allow-destructive too, and says what to write", () => {
    const refused = (fieldOf?: () => string) => () =>
      applyDestructivePolicy([flip], emptyBaseline, {
        allowDestructive: true,
        module: "Sales",
        ...(fieldOf ? { fieldOf } : {}),
      });
    expect(refused(() => "Order.status")).toThrow(MigrationBackfillRequiredError);
    expect(refused(() => "Order.status")).toThrow(
      'migration "backfill-status" { Order.status := <value> }',
    );
    // A part's column, or a value object's member, no backfill can name.
    expect(refused()).toThrow(
      'sql before "UPDATE orders SET status = <value> WHERE status IS NULL"',
    );
  });

  it("accepts the flip once a `sql before` statement of the generation names the column", () => {
    const withSql = (sql: string) => () =>
      applyDestructivePolicy([flip], emptyBaseline, {
        allowDestructive: false,
        module: "Sales",
        sqlBefore: () => [sql],
      });
    expect(withSql("UPDATE orders SET status = 'x' WHERE status IS NULL")()).toEqual([flip]);
    expect(withSql("UPDATE orders SET other = 'x'")).toThrow(MigrationDestructiveError);
    expect(withSql("UPDATE lines SET status = 'x'")).toThrow(MigrationDestructiveError);
  });

  it("a NULLABLE add with a backfill gains the UPDATE but no flip", () => {
    const add: MigrationStep = {
      op: "addColumn",
      table: "orders",
      column: { name: "note", type: { kind: "text" }, nullable: true },
    };
    const out = applyDestructivePolicy([add], emptyBaseline, {
      allowDestructive: false,
      module: "Sales",
      backfills: [{ table: "orders", column: "note", valueSql: "''" }],
    });
    expect(out.map((s) => s.op)).toEqual(["addColumn", "backfillColumn"]);
  });

  it("the DROP NOT NULL direction stays ungated", () => {
    const loosen: MigrationStep = { ...flip, nullable: true };
    const out = applyDestructivePolicy([loosen], emptyBaseline, {
      allowDestructive: false,
      module: "Sales",
    });
    expect(out).toEqual([loosen]);
  });
});

describe("buildMigrations — raw sql steps + ledger (M-T2.3)", () => {
  const SQL_SRC = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { quantity: int  status: string }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
}
migration "fixup" { sql "UPDATE orders SET status = 'x' WHERE status IS NULL" }
`;

  it("emits a sql step exactly once across generations (appliedDataMigrations)", async () => {
    const loom = await buildLoomModel(withPlurals(SQL_SRC));
    const sys = theSystem(loom);
    const baseline: SchemaSnapshot = {
      ...schemaFromModule(sys.subdomains[0]!),
    };
    // Generation 1 — the statement rides its own data migration.
    const gen1 = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      sqlSteps: loom.sqlMigrationSteps,
    })[0]!;
    expect(gen1.steps).toEqual([
      { op: "sqlExec", sql: "UPDATE orders SET status = 'x' WHERE status IS NULL" },
    ]);
    expect(gen1.name).toBe("DataMigration");
    expect(gen1.next.appliedDataMigrations).toEqual(["fixup#0"]);
    // Generation 2 — the ledger makes the block a no-op; the key is carried.
    const gen2 = contextDeltas(sys, chainStore(sys, { Sales: gen1.next }), {
      sqlSteps: loom.sqlMigrationSteps,
    })[0]!;
    expect(gen2.steps).toEqual([]);
    expect(gen2.next.appliedDataMigrations).toEqual(["fixup#0"]);
  });
});

// A `migration` block stays in the source after it has done its work.  Once
// every step is reflected in the baseline snapshot — renames and backfills in
// the schema, sql steps in the applied ledger — it is inert, and the builder
// says so as a suggestion (never a warning, never a refusal).  It must stay
// silent while any step still has work to do, including the generation that
// runs it.
describe("buildMigrations — a spent migration block is announced (loom.migration-block-applied)", () => {
  const V1 = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { quantity: int  status: string  note: string? }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
}
`;
  const V2 = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { quantity: int  state: string  note: string  placedAt: datetime }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
}
migration "evolve" {
  Order.status -> state
  Order.note := ""
  Order.placedAt := now()
  sql "UPDATE orders SET state = lower(state)"
}
`;
  async function gen(src: string, baseline: SchemaSnapshot | null) {
    const loom = await buildLoomModel(withPlurals(src));
    const warnings: MigrationWarning[] = [];
    const out = contextDeltas(
      theSystem(loom),
      chainStore(theSystem(loom), baseline ? { Sales: baseline } : {}),
      {
        renameIntents: loom.renameIntents,
        tableRenameIntents: loom.tableRenameIntents,
        backfillIntents: loom.backfillIntents,
        sqlSteps: loom.sqlMigrationSteps,
        warnings,
      },
    )[0]!;
    return { out, warnings };
  }
  async function v1Baseline(): Promise<SchemaSnapshot> {
    const loom = await buildLoomModel(withPlurals(V1));
    return schemaFromModule(loom.systems[0]!.subdomains[0]!);
  }

  it("is silent the generation the block runs, and suggests removal on the next", async () => {
    const g1 = await gen(V2, await v1Baseline());
    // Sanity: the block really did its work in this generation (rename, the
    // NULL → NOT NULL flip's UPDATE, the add laid down with its constant as
    // the column default, the sql step).
    expect(g1.out.steps.map((s) => s.op)).toContain("renameColumn");
    expect(g1.out.steps.filter((s) => s.op === "backfillColumn")).toHaveLength(1);
    expect(g1.out.steps).toContainEqual(
      expect.objectContaining({
        op: "addColumn",
        column: expect.objectContaining({ name: "placed_at", default: "now()" }),
      }),
    );
    expect(g1.out.steps.map((s) => s.op)).toContain("sqlExec");
    expect(g1.warnings.map((w) => w.code)).not.toContain("loom.migration-block-applied");

    const g2 = await gen(V2, g1.out.next);
    expect(g2.out.steps).toEqual([]);
    const applied = g2.warnings.filter((w) => w.code === "loom.migration-block-applied");
    expect(applied).toHaveLength(1);
    expect(applied[0]!.severity).toBe("suggestion");
    expect(applied[0]!.message).toContain('migration "evolve" is fully applied');
    expect(applied[0]!.module).toBe("Orders");
  });

  it("stays silent while one step is still unapplied (an unledgered sql step)", async () => {
    const g1 = await gen(V2, await v1Baseline());
    // Forget the sql step's ledger entry: the schema is migrated, the data fix
    // is not, so the block still has work to do.
    const g2 = await gen(V2, { ...g1.out.next, appliedDataMigrations: [] });
    expect(g2.out.steps.map((s) => s.op)).toEqual(["sqlExec"]);
    expect(g2.warnings.map((w) => w.code)).not.toContain("loom.migration-block-applied");
  });

  it("a NULL → NOT NULL flip's backfill is live the generation it runs", async () => {
    // The column is already in the baseline, so "the column exists" alone
    // would call this block spent while its UPDATE is in this very migration.
    const FLIP = V1.replace("note: string?", "note: string").concat(
      `migration "flip" { Order.note := "" }\n`,
    );
    const g1 = await gen(FLIP, await v1Baseline());
    expect(g1.out.steps.map((s) => s.op)).toEqual(["backfillColumn"]);
    expect(g1.warnings.map((w) => w.code)).not.toContain("loom.migration-block-applied");
    const g2 = await gen(FLIP, g1.out.next);
    expect(g2.warnings.map((w) => w.code)).toContain("loom.migration-block-applied");
  });

  it("stays silent on a first run — there is no baseline to judge against", async () => {
    const g = await gen(V2, null);
    expect(g.warnings.map((w) => w.code)).not.toContain("loom.migration-block-applied");
  });
});

describe("buildMigrations — TPH discriminator fix-up (M-T2.1 c / M-T2.3)", () => {
  const TPH_SRC = `
system Fleet {
  subdomain Registry {
    context Reg has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string }
      aggregate Customer extends Party is optimisticallyConcurrent { creditLimit: decimal }
      aggregate Sponsor extends Party is optimisticallyConcurrent { rating: int }
    }
  }
  deployable api { platform: node, contexts: [Reg], port: 3000, serves: none
}
  storage pg { type: postgres }
  resource regState { for: Reg, kind: state, use: pg, inheritanceUsing: { Party: sharedTable } }
}
migration "vendor-to-sponsor" { Vendor -> Sponsor }
`;

  it("renaming a TPH concrete rewrites its kind rows via a ledgered sqlExec", async () => {
    const loom = await buildLoomModel(withPlurals(TPH_SRC));
    const sys = theSystem(loom);
    const baseline: SchemaSnapshot = {
      ...schemaOfBound(sys.subdomains[0]!),
    };
    const gen1 = contextDeltas(sys, chainStore(sys, { Registry: baseline }), {
      tableRenameIntents: loom.tableRenameIntents,
    })[0]!;
    expect(gen1.steps).toEqual([
      {
        op: "sqlExec",
        sql: `UPDATE "reg"."parties" SET "kind" = 'Sponsor' WHERE "kind" = 'Vendor'`,
      },
    ]);
    expect(gen1.next.appliedDataMigrations).toEqual(["vendor-to-sponsor#tph:Vendor->Sponsor"]);
    // Exactly once: the next generation is a no-op.
    const gen2 = contextDeltas(sys, chainStore(sys, { Registry: gen1.next }), {
      tableRenameIntents: loom.tableRenameIntents,
    })[0]!;
    expect(gen2.steps).toEqual([]);
  });
});

describe("buildMigrations — shape-coverage rename cascade (M-T2.1 c)", () => {
  // Baseline built from the OLD-named model, next from the NEW-named model +
  // migration block — the on-disk names are exactly what the schema emitter
  // produced, so the cascade is exercised against a real prior snapshot.
  const buildRename = async (src: (name: string) => string, from: string, to: string) => {
    const oldLoom = await buildLoomModel(withPlurals(src(from)));
    const baseline: SchemaSnapshot = {
      ...schemaOfBound(oldLoom.systems[0]!.subdomains[0]!),
    };
    const newLoom = await buildLoomModel(
      withPlurals(`${src(to)}\nmigration "reshape" { ${from} -> ${to} }`, src(from)),
    );
    const module = newLoom.systems[0]!.subdomains[0]!.name;
    const out = contextDeltas(
      theSystem(newLoom),
      chainStore(theSystem(newLoom), { [module]: baseline }),
      {
        tableRenameIntents: newLoom.tableRenameIntents,
      },
    );
    return out[0]!;
  };
  const noDestructive = (steps: MigrationStep[]) =>
    steps.some(
      (s) =>
        s.op === "dropTable" ||
        s.op === "dropColumn" ||
        (s.op === "addColumn" && !s.column.nullable && s.column.default === undefined),
    );

  it("TPC concrete: renames its own table, no discriminator fix-up, non-destructive", async () => {
    const TPC = (name: string) => `
system Fleet {
  subdomain Reg {
    context Reg has handlers {
      abstract aggregate Vehicle is optimisticallyConcurrent { name: string }
      aggregate ${name} extends Vehicle is optimisticallyConcurrent { doors: int }
      aggregate Truck extends Vehicle is optimisticallyConcurrent { axles: int }
    }
  }
  deployable api { platform: node, contexts: [Reg], port: 3000, serves: none
}
  storage pg { type: postgres }
  resource regState { for: Reg, kind: state, use: pg, inheritanceUsing: { Vehicle: ownTable } }
}`;
    const mig = await buildRename(TPC, "Car", "Sedan");
    expect(
      mig.steps.some((s) => s.op === "renameTable" && s.from === "cars" && s.to === "sedans"),
    ).toBe(true);
    // TPC has no `kind` discriminator — no ledgered sqlExec fix-up.
    expect(mig.steps.some((s) => s.op === "sqlExec")).toBe(false);
    expect(noDestructive(mig.steps)).toBe(false);
    expect(mig.steps.some((s) => s.op === "createTable")).toBe(false);
  });

  it("document root: renames the (id, data, row_version) table, non-destructive", async () => {
    const DOC = (name: string) => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate ${name} is optimisticallyConcurrent { customer: Customer id  total: int }
      aggregate Customer is optimisticallyConcurrent { name: string }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg, shape: { ${name}: document } }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
}`;
    const mig = await buildRename(DOC, "Cart", "Basket");
    expect(
      mig.steps.some((s) => s.op === "renameTable" && s.from === "carts" && s.to === "baskets"),
    ).toBe(true);
    expect(noDestructive(mig.steps)).toBe(false);
    expect(mig.steps.some((s) => s.op === "createTable")).toBe(false);
  });

  it("embedded root: renames the queryable root table + its FK index, non-destructive", async () => {
    const EMB = (name: string) => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate ${name} is optimisticallyConcurrent {
        customer: Customer id
        total: int
        contains lines: Line[]
        entity Line { qty: int }
      }
      aggregate Customer is optimisticallyConcurrent { name: string }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg, shape: { ${name}: embedded } }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none
}
}`;
    const mig = await buildRename(EMB, "Cart", "Basket");
    expect(
      mig.steps.some((s) => s.op === "renameTable" && s.from === "carts" && s.to === "baskets"),
    ).toBe(true);
    // The embedded root's FK column keeps its derived index — renamed in place.
    expect(
      mig.steps.some(
        (s) =>
          s.op === "renameIndex" &&
          s.from === "carts_customer_id_idx" &&
          s.to === "baskets_customer_id_idx",
      ),
    ).toBe(true);
    expect(noDestructive(mig.steps)).toBe(false);
  });

  it("eventLog aggregate: rewrites stranded stream_type rows via a ledgered sqlExec (exactly once)", async () => {
    const ES = (name: string) => `
system Tally {
  subdomain Core {
    context Core has handlers {
      event Bumped { tally: ${name} id, by: int }
      aggregate ${name} persistedAs: eventLog {
        total: int
        operation bump(by: int) { emit Bumped { tally: id, by: by } }
        apply(e: Bumped) { total += e.by }
      }
    }
  }
  storage pg { type: postgres }
  resource coreLog { for: Core, kind: eventLog, use: pg }
  resource coreState { for: Core, kind: state, use: pg }
  deployable api { platform: node, contexts: [Core], dataSources: [coreLog, coreState], port: 4000, serves: none
}
}`;
    const oldLoom = await buildLoomModel(withPlurals(ES("Counter")));
    const baseline: SchemaSnapshot = {
      ...schemaOfBound(oldLoom.systems[0]!.subdomains[0]!),
    };
    const newLoom = await buildLoomModel(
      withPlurals(`${ES("Tally")}\nmigration "rename-tally" { Counter -> Tally }`),
    );
    const gen1 = contextDeltas(
      theSystem(newLoom),
      chainStore(theSystem(newLoom), { Core: baseline }),
      {
        tableRenameIntents: newLoom.tableRenameIntents,
      },
    )[0]!;
    // The events table is context-owned → context schema `core`; the fix-up
    // rewrites the aggregate-name discriminator, schema-qualified per the raw-SQL
    // gotcha.
    expect(gen1.steps).toEqual([
      {
        op: "sqlExec",
        sql: `UPDATE "core"."core_events" SET "stream_type" = 'Tally' WHERE "stream_type" = 'Counter'`,
      },
    ]);
    expect(gen1.next.appliedDataMigrations).toEqual(["rename-tally#eventlog:Counter->Tally"]);
    // Exactly once — the next generation is a no-op.
    const gen2 = contextDeltas(
      theSystem(newLoom),
      chainStore(theSystem(newLoom), { Core: gen1.next }),
      {
        tableRenameIntents: newLoom.tableRenameIntents,
      },
    )[0]!;
    expect(gen2.steps).toEqual([]);
  });
});

describe("buildMigrations — reshape detection (M-T2.4)", () => {
  const SHAPED = (shape: string) => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Cart is optimisticallyConcurrent {
        customer: Customer id
        total: int
      }
      aggregate Customer is optimisticallyConcurrent { name: string }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg, shape: { Cart: ${shape} } }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none }
}`;

  const baselineFor = async (shape: string): Promise<SchemaSnapshot> => {
    const loom = await buildLoomModel(withPlurals(SHAPED(shape)));
    return schemaOfBound(loom.systems[0]!.subdomains[0]!);
  };
  const docSys = async () => (await buildLoomModel(withPlurals(SHAPED("document")))).systems[0]!;

  it("raises the dedicated loom.migration-shape-change on a relational→document flip (no flag)", async () => {
    const baseline = await baselineFor("relational");
    const sys = await docSys();
    expect(() => contextDeltas(sys, chainStore(sys, { Sales: baseline }))).toThrow(
      MigrationShapeChangeError,
    );
    try {
      contextDeltas(sys, chainStore(sys, { Sales: baseline }));
    } catch (e) {
      expect((e as MigrationShapeChangeError).code).toBe("loom.migration-shape-change");
    }
  });

  it("under --allow-destructive: renames the old table to a backup (NO drop) + creates the new shape", async () => {
    const baseline = await baselineFor("relational");
    const out = contextDeltas(await docSys(), chainStore(await docSys(), { Sales: baseline }), {
      allowDestructive: true,
    })[0]!;
    expect(
      out.steps.some(
        (s) => s.op === "renameTable" && s.from === "carts" && s.to === "carts__pre_reshape",
      ),
    ).toBe(true);
    expect(out.steps.some((s) => s.op === "createTable" && s.table.name === "carts")).toBe(true);
    // The relational FK index name is freed for the new shape (dropped off the backup).
    expect(out.steps.some((s) => s.op === "dropIndex" && s.name === "carts_customer_id_idx")).toBe(
      true,
    );
    // NO drop — the backup is kept for the data move.
    expect(out.steps.some((s) => s.op === "dropTable")).toBe(false);
    // TODO recipe + backup recorded in the written snapshot.
    expect(
      out.steps.some((s) => s.op === "sqlComment" && s.comment.includes("carts__pre_reshape")),
    ).toBe(true);
    expect(out.next.tables.some((t) => t.name === "carts__pre_reshape")).toBe(true);
  });

  it("the backup's cleanup drop is destructive-gated the next generation", async () => {
    const baseline = await baselineFor("relational");
    const sys = await docSys();
    const gen1 = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      allowDestructive: true,
    })[0]!;
    // Gen 2: same document model, baseline now carries the backup — no reshape,
    // but dropping the backup trips the generic destructive gate.
    expect(() => contextDeltas(sys, chainStore(sys, { Sales: gen1.next }))).toThrow(
      MigrationDestructiveError,
    );
    const gen2 = contextDeltas(sys, chainStore(sys, { Sales: gen1.next }), {
      allowDestructive: true,
    })[0]!;
    expect(gen2.steps.some((s) => s.op === "dropTable" && s.name === "carts__pre_reshape")).toBe(
      true,
    );
  });

  it("an UNstamped baseline (pre-M-T2.4 snapshot) is not detected — grace to the generic gate", async () => {
    const stamped = await baselineFor("relational");
    const unstamped: SchemaSnapshot = {
      ...stamped,
      tables: stamped.tables.map((t) => ({ ...t, savingShape: undefined })),
    };
    const sys = await docSys();
    // Degrades to the generic destructive gate, NOT the dedicated shape error.
    expect(() => contextDeltas(sys, chainStore(sys, { Sales: unstamped }))).toThrow(
      MigrationDestructiveError,
    );
    expect(() => contextDeltas(sys, chainStore(sys, { Sales: unstamped }))).not.toThrow(
      MigrationShapeChangeError,
    );
  });

  it("detects a TPH↔TPC inheritance-strategy flip whose table names change", async () => {
    const HIER = (layout: string) => `
system Fleet {
  subdomain Registry {
    context Reg has handlers {
      abstract aggregate Party is optimisticallyConcurrent { name: string }
      aggregate Customer extends Party is optimisticallyConcurrent { creditLimit: decimal }
      aggregate Sponsor extends Party is optimisticallyConcurrent { rating: int }
    }
  }
  storage pg { type: postgres }
  resource regState { for: Reg, kind: state, use: pg, inheritanceUsing: { Party: ${layout} } }
  deployable api { platform: node, contexts: [Reg], port: 3000, serves: none }
}`;
    const tph = await buildLoomModel(withPlurals(HIER("sharedTable")));
    const baseline: SchemaSnapshot = {
      ...schemaOfBound(tph.systems[0]!.subdomains[0]!),
    };
    const tpc = (await buildLoomModel(withPlurals(HIER("ownTable")))).systems[0]!;
    expect(() => contextDeltas(tpc, chainStore(tpc, { Registry: baseline }))).toThrow(
      MigrationShapeChangeError,
    );
    const out = contextDeltas(tpc, chainStore(tpc, { Registry: baseline }), {
      allowDestructive: true,
    })[0]!;
    // The one shared `parties` table backs up; each concrete table is created.
    expect(
      out.steps.some(
        (s) => s.op === "renameTable" && s.from === "parties" && s.to === "parties__pre_reshape",
      ),
    ).toBe(true);
    const created = out.steps
      .filter((s): s is Extract<MigrationStep, { op: "createTable" }> => s.op === "createTable")
      .map((s) => s.table.name)
      .sort();
    expect(created).toEqual(["customers", "sponsors"]);
    expect(out.steps.some((s) => s.op === "dropTable")).toBe(false);
  });

  // A relational aggregate keeps its parts and value collections in child
  // tables; `shape: document` folds them into the root's `data` column, so the
  // next schema has no child tables at all.  The children's rows are the
  // aggregate's data as much as the root's, so they are backed up beside it.
  const WITH_CHILDREN = (shape: string, extra = "") => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      valueObject Line { sku: string  qty: int }
      aggregate Cart is optimisticallyConcurrent {
        owner: string
        lines: Line[]
        contains items: Item[]
        entity Item { name: string }
      }
      ${extra}
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg, shape: { Cart: ${shape} } }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none }
}`;
  const ORDER = "aggregate Order { cart: Cart id }\n     ";

  it("backs up the owned child tables too (parts + value collections) — none is dropped", async () => {
    const baseline = schemaOfBound(
      (await buildLoomModel(withPlurals(WITH_CHILDREN("relational")))).systems[0]!.subdomains[0]!,
    );
    const sys = (await buildLoomModel(withPlurals(WITH_CHILDREN("document")))).systems[0]!;
    const out = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      allowDestructive: true,
    })[0]!;
    const renames = out.steps
      .filter((s): s is Extract<MigrationStep, { op: "renameTable" }> => s.op === "renameTable")
      .map((s) => `${s.from}->${s.to}`)
      .sort();
    expect(renames).toEqual([
      "cart_lines->cart_lines__pre_reshape",
      "carts->carts__pre_reshape",
      "items->items__pre_reshape",
    ]);
    expect(out.steps.some((s) => s.op === "dropTable")).toBe(false);
    // One TODO recipe per backup, so the copy from each child is spelled out.
    for (const t of ["carts", "cart_lines", "items"]) {
      expect(
        out.steps.some(
          (s) =>
            s.op === "sqlComment" && s.comment.includes(`copy data from orders.${t}__pre_reshape`),
        ),
      ).toBe(true);
    }
    // The written snapshot says what the database holds: the child backups'
    // FKs follow the root's rename, as Postgres carries them.
    const lines = out.next.tables.find((t) => t.name === "cart_lines__pre_reshape");
    expect(lines?.foreignKeys.map((fk) => fk.refTable)).toEqual(["carts__pre_reshape"]);
  });

  it("the gate's listing names every owned child table it moves aside", async () => {
    const baseline = schemaOfBound(
      (await buildLoomModel(withPlurals(WITH_CHILDREN("relational")))).systems[0]!.subdomains[0]!,
    );
    const sys = (await buildLoomModel(withPlurals(WITH_CHILDREN("document")))).systems[0]!;
    let err: MigrationShapeChangeError | undefined;
    try {
      contextDeltas(sys, chainStore(sys, { Sales: baseline }));
    } catch (e) {
      err = e as MigrationShapeChangeError;
    }
    expect(err).toBeInstanceOf(MigrationShapeChangeError);
    expect(err!.reshapes).toEqual([
      "orders.carts: saving shape relational → document (owned child table(s) orders.cart_lines, orders.items backed up too)",
    ]);
    expect(err!.message).toContain("every owned child table the new shape drops");
  });

  it("the next generation's cleanup drops the child backups before the root backup", async () => {
    const baseline = schemaOfBound(
      (await buildLoomModel(withPlurals(WITH_CHILDREN("relational")))).systems[0]!.subdomains[0]!,
    );
    const sys = (await buildLoomModel(withPlurals(WITH_CHILDREN("document")))).systems[0]!;
    const gen1 = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      allowDestructive: true,
    })[0]!;
    expect(() => contextDeltas(sys, chainStore(sys, { Sales: gen1.next }))).toThrow(
      MigrationDestructiveError,
    );
    const gen2 = contextDeltas(sys, chainStore(sys, { Sales: gen1.next }), {
      allowDestructive: true,
    })[0]!;
    const drops = gen2.steps
      .filter((s): s is Extract<MigrationStep, { op: "dropTable" }> => s.op === "dropTable")
      .map((s) => s.name);
    expect(new Set(drops)).toEqual(
      new Set(["cart_lines__pre_reshape", "items__pre_reshape", "carts__pre_reshape"]),
    );
    expect(drops.at(-1)).toBe("carts__pre_reshape");
  });

  it("a surviving table's key into the reshaped table is re-added once, NOT VALID", async () => {
    // The stored orders name carts the data move has not copied yet, so a key
    // that is validated in the same generation fails on them.
    const baseline = schemaOfBound(
      (await buildLoomModel(withPlurals(WITH_CHILDREN("relational", ORDER)))).systems[0]!
        .subdomains[0]!,
    );
    const sys = (await buildLoomModel(withPlurals(WITH_CHILDREN("document", ORDER)))).systems[0]!;
    const out = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      allowDestructive: true,
    })[0]!;
    expect(out.steps.filter((s) => s.op === "addForeignKey" || s.op === "dropForeignKey")).toEqual(
      [],
    );
    const sql = out.steps.flatMap((s) => (s.op === "sqlExec" ? [s.sql] : []));
    expect(sql).toEqual([
      renderPgStep({
        op: "dropForeignKey",
        table: "orders",
        schema: "orders",
        column: "cart_id",
      }),
      'ALTER TABLE "orders"."orders" ADD CONSTRAINT "orders_cart_id_fkey" FOREIGN KEY ("cart_id") ' +
        'REFERENCES "orders"."carts" ON DELETE RESTRICT NOT VALID;',
    ]);
  });

  it("another aggregate dropped in the same generation is not swept into the backup", async () => {
    // `Order.cart: Cart id` is a `restrict` FK — a reference, not ownership —
    // so removing Order while Cart reshapes stays an ordinary dropTable.
    const baseline = schemaOfBound(
      (await buildLoomModel(withPlurals(WITH_CHILDREN("relational", ORDER)))).systems[0]!
        .subdomains[0]!,
    );
    const sys = (await buildLoomModel(withPlurals(WITH_CHILDREN("document")))).systems[0]!;
    const out = contextDeltas(sys, chainStore(sys, { Sales: baseline }), {
      allowDestructive: true,
    })[0]!;
    expect(out.steps.some((s) => s.op === "dropTable" && s.name === "orders")).toBe(true);
    expect(out.steps.some((s) => s.op === "renameTable" && s.from === "orders")).toBe(false);
  });
});

describe("a column that changes type", () => {
  const TEXT = { kind: "text" } as const;
  const one = (type: ColumnType): SchemaSnapshot => ({
    schemaVersion: 1,
    tables: [
      {
        name: "carts",
        ownerModule: "Orders",
        columns: [{ name: "note", type, nullable: true }],
        primaryKey: [],
        foreignKeys: [],
        indexes: [],
      },
    ],
  });
  const open = { allowDestructive: false, module: "Orders" };

  it("wraps each value, and needs no acknowledgement", () => {
    const base = one(TEXT);
    const steps = diffSchema(base, one({ kind: "array", inner: TEXT }));
    expect(applyDestructivePolicy(steps, base, open).map(renderPgStep)).toEqual([
      'ALTER TABLE "carts" ALTER COLUMN "note" TYPE TEXT[] ' +
        'USING CASE WHEN "note" IS NULL THEN NULL ELSE ARRAY["note"]::TEXT[] END;',
    ]);
  });

  it("the refusal of a decimal made an integer lists fractions, not every stored value", () => {
    const base = one({ kind: "decimal", precision: 19, scale: 4 });
    const steps = diffSchema(base, one({ kind: "int" }));
    expect(() => applyDestructivePolicy(steps, base, open)).toThrow(
      'WHERE "note" <> trunc("note") OR "note" NOT BETWEEN -2147483648 AND 2147483647;',
    );
  });

  it("a list of another type is still a cast, and refused", () => {
    const base = one(TEXT);
    const steps = diffSchema(base, one({ kind: "array", inner: { kind: "int" } }));
    expect(() => applyDestructivePolicy(steps, base, open)).toThrow(MigrationDestructiveError);
  });
});

// ---------------------------------------------------------------------------
// M-T2.14 (numeric-types audit F15) — decimal BOUNDS are part of a column's
// identity in the diff.  Before this, `columnTypeEqual` compared `kind` only,
// and `decimal`/`money` share kind "decimal" — so a pre-#2575 baseline's bare
// `DECIMAL` money column compared EQUAL to the bounded `NUMERIC(19,4)` the
// emitters now declare: no `alterColumnType` was ever diffed out, and a
// user-visible `decimal ↔ money` field retype produced no migration at all.
// The destructive gate also grew its one carve-out: a provably-total decimal
// widening (bounded → unbounded, or both bounds growing) can neither fail nor
// change a value, so it no longer demands `--allow-destructive`; the pre-#2575
// money catch-up is a NARROWING (rounds >4-dp rows) and stays gated.
// ---------------------------------------------------------------------------
describe("diffSchema — decimal bounds (M-T2.14)", () => {
  const MONEY_SOURCE = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent {
        total: money
      }
    }
  }
}
`;
  const DECIMAL_SOURCE = MONEY_SOURCE.replace("total: money", "total: decimal");

  async function moduleOf(src: string) {
    const loom = await buildLoomModel(withPlurals(src));
    return loom.systems[0]!.subdomains[0]!;
  }

  /** The exact pre-#2575 shape: same schema, but the money column's bounds
   *  stripped — what every baseline snapshot captured while the DDL emitted
   *  bare `DECIMAL`. */
  function stripCostBounds(snap: SchemaSnapshot): SchemaSnapshot {
    return withModifiedTable(snap, "orders", (t) => ({
      ...t,
      columns: t.columns.map((c) =>
        c.name === "total" ? { ...c, type: { kind: "decimal" as const } } : c,
      ),
    }));
  }

  it("a pre-#2575 baseline (bare DECIMAL money column) diffs out an alterColumnType to NUMERIC(19,4)", async () => {
    const next = schemaFromModule(await moduleOf(MONEY_SOURCE));
    const prev = stripCostBounds(next);
    const raw = diffSchema(prev, next);
    const alters = raw.filter(
      (s): s is Extract<MigrationStep, { op: "alterColumnType" }> => s.op === "alterColumnType",
    );
    expect(alters).toEqual([
      {
        op: "alterColumnType",
        table: "orders",
        schema: undefined,
        name: "total",
        from: { kind: "decimal" },
        to: { kind: "decimal", precision: 19, scale: 4 },
      },
    ]);
    // The catch-up is destructive (rounds >4-dp rows), so it passes the policy
    // only under the flag…
    const gated = applyDestructivePolicy(raw, prev, { allowDestructive: true, module: "Sales" });
    const step = gated.find((s) => s.op === "alterColumnType")!;
    // …and renders the same reviewed DDL on the SQL backends and Phoenix alike.
    expect(renderPgStep(step)).toBe(
      'ALTER TABLE "orders" ALTER COLUMN "total" TYPE DECIMAL(19, 4) USING "total"::DECIMAL(19, 4);',
    );
    expect(renderEctoStep(step)).toEqual([
      `execute("ALTER TABLE \\"orders\\" ALTER COLUMN \\"total\\" TYPE DECIMAL(19, 4) USING \\"total\\"::DECIMAL(19, 4)")`,
    ]);
  });

  it("a decimal -> money field retype produces a migration", async () => {
    const prev = schemaFromModule(await moduleOf(DECIMAL_SOURCE));
    const next = schemaFromModule(await moduleOf(MONEY_SOURCE));
    const steps = diffSchema(prev, next);
    expect(steps.some((s) => s.op === "alterColumnType")).toBe(true);
  });

  it("a money -> decimal retype is a widening: emitted, and NOT destructive-gated", async () => {
    const prev = schemaFromModule(await moduleOf(MONEY_SOURCE));
    const next = schemaFromModule(await moduleOf(DECIMAL_SOURCE));
    const raw = diffSchema(prev, next);
    expect(raw.some((s) => s.op === "alterColumnType")).toBe(true);
    // Bounded -> unbounded accepts every value unchanged: no flag needed.
    const out = applyDestructivePolicy(raw, prev, { allowDestructive: false, module: "Sales" });
    expect(out.some((s) => s.op === "alterColumnType")).toBe(true);
  });

  it("a narrowing bound change stays behind --allow-destructive", async () => {
    const prev = schemaFromModule(await moduleOf(DECIMAL_SOURCE));
    const next = schemaFromModule(await moduleOf(MONEY_SOURCE));
    const raw = diffSchema(prev, next);
    expect(() =>
      applyDestructivePolicy(raw, prev, { allowDestructive: false, module: "Sales" }),
    ).toThrow(MigrationDestructiveError);
  });

  it("a scale-grows-but-integer-digits-shrink change is a narrowing in disguise", () => {
    // (19,4) -> (19,8): fractional digits grow 4 -> 8 while integer digits
    // shrink 15 -> 11 — Postgres errors on any row past 11 integer digits, so
    // the widening carve-out must NOT fire.  Hand-built snapshots because no
    // Loom type currently spells (19,8); the predicate is type-driven.
    const idCol = { name: "id", type: { kind: "uuid" as const }, nullable: false };
    const at = (precision: number, scale: number): SchemaSnapshot => ({
      schemaVersion: 1,
      tables: [
        tbl("orders", [
          idCol,
          { name: "total", type: { kind: "decimal" as const, precision, scale }, nullable: false },
        ]),
      ],
    });
    const raw = diffSchema(at(19, 4), at(19, 8));
    expect(raw.some((s) => s.op === "alterColumnType")).toBe(true);
    expect(() =>
      applyDestructivePolicy(raw, at(19, 4), { allowDestructive: false, module: "M" }),
    ).toThrow(MigrationDestructiveError);
  });

  it("identical bounds still diff to nothing (regeneration stays a no-op)", async () => {
    const next = schemaFromModule(await moduleOf(MONEY_SOURCE));
    const prev = schemaFromModule(await moduleOf(MONEY_SOURCE));
    expect(diffSchema(prev, next)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// M-T2.15 / #2864 D1 — a value-object COLLECTION field is a child TABLE, in the
// diff exactly as in the initial create.
//
// `columnsForField` gives such a field a parent-table stand-in column tagged
// `valueArrayChildTable`.  It is a carrier for the child-table name inside
// `TableShape`, not a column any backend creates: `renderCreateTable`
// (sql-pg.ts) and the Ecto initial/inline renderers all skip it.  The diff used
// to take it at face value, so adding a `LineVO[]` field to an aggregate already
// in the baseline emitted `ADD COLUMN "lines" JSONB[]` + `SET NOT NULL` beside
// the correct child table — a column no ORM maps and nothing ever writes, which
// makes every later INSERT fail its NOT NULL constraint permanently.
// ---------------------------------------------------------------------------
describe("diffSchema — value-object collection fields (M-T2.15)", () => {
  const VC_BASE = `
system P {
  subdomain Ordering {
    context Ord has handlers {
      valueObject LineVO { sku: string  qty: int }
      aggregate Order is optimisticallyConcurrent { note: string }
    }
  }
  deployable api { platform: node, contexts: [Ord], port: 3000, serves: none
}
}
`;
  const VC_EVOLVED = VC_BASE.replace(
    "aggregate Order is optimisticallyConcurrent { note: string }",
    "aggregate Order is optimisticallyConcurrent { note: string  lines: LineVO[] }",
  );

  async function snapOf(src: string) {
    const loom = await buildLoomModel(withPlurals(src));
    return schemaFromModule(loom.systems[0]!.subdomains[0]!);
  }

  it("adding one contributes the child table and NO column on the root", async () => {
    const steps = diffSchema(await snapOf(VC_BASE), await snapOf(VC_EVOLVED));
    expect(steps.map((s) => s.op)).toEqual(["createTable"]);
    expect(steps[0]).toMatchObject({ op: "createTable", table: { name: "order_lines" } });
  });

  it("removing one drops the child table and NO column on the root", async () => {
    const steps = diffSchema(await snapOf(VC_EVOLVED), await snapOf(VC_BASE));
    expect(steps.map((s) => s.op)).toEqual(["dropTable"]);
    expect(steps[0]).toMatchObject({ op: "dropTable", name: "order_lines" });
  });

  it("the stand-in column reaches no migration step in either direction", async () => {
    const base = await snapOf(VC_BASE);
    const evolved = await snapOf(VC_EVOLVED);
    // The stand-in column really is on the derived shape — otherwise these
    // assertions would pass for the wrong reason.
    const orders = evolved.tables.find((t) => t.name === "orders")!;
    expect(orders.columns.find((c) => c.name === "lines")?.valueArrayChildTable).toBe(
      "order_lines",
    );
    for (const steps of [diffSchema(base, evolved), diffSchema(evolved, base)]) {
      expect(JSON.stringify(steps)).not.toContain('"lines"');
    }
  });

  it("adding one is NOT destructive — it needs no --allow-destructive", async () => {
    const base = await snapOf(VC_BASE);
    const raw = diffSchema(base, await snapOf(VC_EVOLVED));
    expect(() =>
      applyDestructivePolicy(raw, base, { allowDestructive: false, module: "Ordering" }),
    ).not.toThrow();
  });

  // The control, and the cross-backend half: `createTable` carries the whole
  // `TableShape`, stand-in column included — it is each RENDERER that drops it.
  // Both DDL renderers that consume the shared MigrationsIR already did so on
  // the initial create, which is why a fresh generate was correct all along and
  // only the diff bricked the table.  Pinning it here keeps the fix in
  // `diffTable` honest: the diff must agree with what the renderers emit.
  it("neither DDL renderer lays the stand-in column down on the initial create", async () => {
    const steps = diffSchema(null, await snapOf(VC_EVOLVED));
    const orders = steps.find(
      (s) => s.op === "createTable" && s.table.name === "orders",
    ) as Extract<MigrationStep, { op: "createTable" }>;
    // It IS on the shape — otherwise the assertions below pass for the wrong reason.
    expect(orders.table.columns.map((c) => c.name)).toEqual(["id", "note", "lines", "row_version"]);
    expect(renderPgStep(orders)).not.toContain('"lines"');
    expect(renderEctoStep(orders).join("\n")).not.toContain("lines");
  });
});

// ---------------------------------------------------------------------------
// M-T2.16 / #2864 G1 — a scalar-literal field default reaches the DDL, inside
// the ADD-COLUMN diff and nowhere else (decision D-3, the middle path).
//
// `status: string = "pending"` used to emit `"status" TEXT NOT NULL` with no
// DEFAULT anywhere, so the obvious way to add a required column to a live table
// tripped the destructive gate: the author had to pass --allow-destructive and
// hand-fill the `-- TODO backfill` comment, or restate the same value in a
// `migration "…" { A.status := "pending" }` block.
//
// D-3 rejects a persistent column default — it would be a second source of
// truth for a value the domain layer owns, and rows written outside the app
// would silently acquire domain semantics — and takes the middle path: emit the
// DEFAULT only inside the add-column diff, so Postgres backfills the existing
// rows in the one statement, then DROP DEFAULT in the SAME migration.  Three
// things must therefore hold at once, which is what this block pins:
//
//   1. the initial CREATE TABLE is UNCHANGED — no DEFAULT;
//   2. the add-column diff carries DEFAULT, then drops it;
//   3. the add is not destructive — no flag, no TODO comment;
//
// and the column that results is identical to one a fresh CREATE TABLE lays
// down, so a database grown by migration and one built from scratch agree.
// ---------------------------------------------------------------------------
describe("field defaults reach the add-column diff only (M-T2.16)", () => {
  const src = (aggBody: string, extra = "") => `
system P {
  subdomain S {
    context C has handlers {
      enum Tier { Free, Pro }
      aggregate A is optimisticallyConcurrent { ${aggBody} }
    }
  }
  deployable api { platform: node, contexts: [C], port: 3000, serves: none }
}
${extra}
`;
  const BASE = src("name: string");
  const EVOLVED = src('name: string  status: string = "pending"');

  async function snapOf(s: string) {
    const loom = await buildLoomModel(withPlurals(s));
    return schemaFromModule(loom.systems[0]!.subdomains[0]!);
  }
  /** The diff as the CLI finally emits it — through the same policy gate
   *  `buildMigrations` applies, with the destructive flag OFF. */
  async function evolve(from: string, to: string) {
    const prev = await snapOf(from);
    return applyDestructivePolicy(diffSchema(prev, await snapOf(to)), prev, {
      allowDestructive: false,
      module: "S",
    });
  }

  it("the initial CREATE TABLE carries the model default", async () => {
    const steps = diffSchema(null, await snapOf(EVOLVED));
    const create = steps.find((s) => s.op === "createTable" && s.table.name === "as") as Extract<
      MigrationStep,
      { op: "createTable" }
    >;
    // The model's constant default is the column's database default from the
    // first CREATE on, so a writer outside Loom (an old pod, raw SQL) that
    // omits the column takes the model's own value.
    const status = create.table.columns.find((c) => c.name === "status")!;
    expect(status.default).toBe("'pending'");
    expect(renderPgStep(create)).toContain(`"status" TEXT NOT NULL DEFAULT 'pending'`);
    expect(renderEctoStep(create).join("\n")).toContain("pending");
  });

  it("the add-column diff sets the DEFAULT and keeps it", async () => {
    const steps = await evolve(BASE, EVOLVED);
    expect(steps.map((s) => s.op)).toEqual(["addColumn"]);
    expect(steps.map(renderPgStep)).toEqual([
      `ALTER TABLE "as" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'pending';`,
    ]);
  });

  it("the add is NOT destructive — no --allow-destructive, no TODO backfill", async () => {
    const prev = await snapOf(BASE);
    const raw = diffSchema(prev, await snapOf(EVOLVED));
    expect(() =>
      applyDestructivePolicy(raw, prev, { allowDestructive: false, module: "S" }),
    ).not.toThrow();
    const steps = await evolve(BASE, EVOLVED);
    expect(steps.some((s) => s.op === "sqlComment")).toBe(false);
    // The control: the same add WITHOUT a default is still gated, so the test
    // above is measuring the default and not some unrelated leniency.
    const prev2 = await snapOf(BASE);
    const rawNoDefault = diffSchema(prev2, await snapOf(src("name: string  status: string")));
    expect(() =>
      applyDestructivePolicy(rawNoDefault, prev2, { allowDestructive: false, module: "S" }),
    ).toThrow(MigrationDestructiveError);
  });

  it("the column ends up exactly as a fresh CREATE TABLE lays it down", async () => {
    // A database grown by migration and one built from scratch must not
    // disagree about the schema: both carry the model default.
    const evolved = await snapOf(EVOLVED);
    const grown = await evolve(BASE, EVOLVED);
    const add = grown.at(-1) as Extract<MigrationStep, { op: "addColumn" }>;
    const fresh = evolved.tables.find((t) => t.name === "as")!;
    expect(add.column.default).toBe("'pending'");
    expect(fresh.columns.find((c) => c.name === "status")!.default).toBe("'pending'");
    // Re-deriving after the migration is a no-op: nothing keeps churning.
    expect(diffSchema(evolved, evolved)).toEqual([]);
  });

  it("all five DB backends agree — four via renderPgStep, Ecto on the same steps", async () => {
    // The four SQL backends (node/Drizzle, .NET/EF, java, python) all render the
    // shared MigrationsIR through `renderPgStep`, so agreement there is
    // structural.  Phoenix is the one that renders independently — and its
    // `addColumn` arm dropped `default` on the floor before M-T2.16, which would
    // have left Phoenix emitting a bare NOT-NULL add that fails on populated
    // data while the other four succeeded.
    const steps = await evolve(BASE, EVOLVED);
    const ecto = steps.map((s) => renderEctoStep(s).join("\n"));
    // A SQL string literal must reach Ecto through `fragment/1`: single quotes
    // are a CHARLIST in Elixir, so a bare `default: 'pending'` would emit a
    // Postgres integer array into the DDL.
    expect(ecto[0]).toContain(`default: fragment("'pending'")`);
    expect(ecto[0]).not.toMatch(/default: 'pending'/);
    expect(ecto).toHaveLength(1);
  });

  it("int, bool and enum defaults come through; the literal is SQL-quoted", async () => {
    const withAll = src(
      'name: string  hits: int = 0  live: bool = true  tier: Tier = Tier.Free  note: string = "it\'s"',
    );
    const steps = await evolve(BASE, withAll);
    expect(steps.filter((s) => s.op === "addColumn").map(renderPgStep)).toEqual([
      `ALTER TABLE "as" ADD COLUMN "hits" INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE "as" ADD COLUMN "live" BOOLEAN NOT NULL DEFAULT TRUE;`,
      `ALTER TABLE "as" ADD COLUMN "tier" TEXT NOT NULL DEFAULT 'Free';`,
      // A quote in the value doubles, exactly as `sqlStr` writes it everywhere
      // else — the default is SQL text, not an interpolated string.
      `ALTER TABLE "as" ADD COLUMN "note" TEXT NOT NULL DEFAULT 'it''s';`,
    ]);
    // Every column keeps its default: nothing is dropped again.
    expect(steps.some((s) => s.op === "alterColumnDefault")).toBe(false);
  });

  it("a NOT NULL value collection adds empty — no flag, no TODO, on every backend", async () => {
    // A collection's empty value is derivable from the column type alone, so
    // `tags: string[]` on a populated table rides the same add-WITH-DEFAULT →
    // DROP DEFAULT pair instead of the add-nullable / TODO / SET NOT NULL
    // sequence that is guaranteed to fail on the first existing row.
    const withColl = src("name: string  tags: string[]  tiers: Tier[]");
    const prev = await snapOf(BASE);
    const raw = diffSchema(prev, await snapOf(withColl));
    expect(() =>
      applyDestructivePolicy(raw, prev, { allowDestructive: false, module: "S" }),
    ).not.toThrow();
    const steps = await evolve(BASE, withColl);
    expect(steps.some((s) => s.op === "sqlComment")).toBe(false);
    expect(steps.map(renderPgStep)).toEqual([
      `ALTER TABLE "as" ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT '{}';`,
      `ALTER TABLE "as" ALTER COLUMN "tags" DROP DEFAULT;`,
      `ALTER TABLE "as" ADD COLUMN "tiers" TEXT[] NOT NULL DEFAULT '{}';`,
      `ALTER TABLE "as" ALTER COLUMN "tiers" DROP DEFAULT;`,
    ]);
    // Phoenix renders the add itself; the SQL string literal reaches Ecto
    // through `fragment/1`, never as an Elixir charlist.
    expect(renderEctoStep(steps[0]!).join("\n")).toContain(
      `add :tags, {:array, :text}, null: false, default: fragment("'{}'")`,
    );
    // The derived default never reaches the snapshot or a CREATE TABLE.
    const create = diffSchema(null, await snapOf(withColl)).find((s) => s.op === "createTable");
    expect(renderPgStep(create!)).not.toContain("'{}'");
  });

  it("an optional collection is added nullable, with no derived default", async () => {
    const steps = await evolve(BASE, src("name: string  tags: string[]?"));
    expect(steps.map(renderPgStep)).toEqual([`ALTER TABLE "as" ADD COLUMN "tags" TEXT[] NULL;`]);
  });

  it("a non-literal default stays out — `now()` still trips the gate", async () => {
    // D-3 restricts this to the scalar-literal subset.  `now()` is a function
    // call, not a literal: `DEFAULT now()` would stamp every pre-existing row
    // with the migration's clock, a domain fact the app layer owns.  It is also
    // the boundary Postgres itself enforces for the other exclusions — a column
    // default is evaluated with no row in scope, so it may not reference a
    // sibling column the way a backfill UPDATE freely can.
    const withNow = src("name: string  seenAt: datetime = now()");
    const prev = await snapOf(BASE);
    const raw = diffSchema(prev, await snapOf(withNow));
    expect(
      (raw[0] as Extract<MigrationStep, { op: "addColumn" }>).column.addColumnDefault,
    ).toBeUndefined();
    expect(() =>
      applyDestructivePolicy(raw, prev, { allowDestructive: false, module: "S" }),
    ).toThrow(MigrationDestructiveError);
  });

  it("an optional field's default is inert — a nullable add needs no backfill", async () => {
    const steps = await evolve(BASE, src('name: string  status: string? = "pending"'));
    expect(steps.map((s) => s.op)).toEqual(["addColumn"]);
    expect(renderPgStep(steps[0]!)).toBe(
      `ALTER TABLE "as" ADD COLUMN "status" TEXT NULL DEFAULT 'pending';`,
    );
  });

  it("a declared `migration` backfill WINS over a field default", async () => {
    // Both could apply here.  The block wins: it is the author's explicit,
    // reviewed statement about THIS migration, where a field default is a
    // standing statement about every future row — and only the block can carry
    // the per-row forms (a sibling-field ref, a ternary) a column default
    // cannot hold at all.  So the add carries the BLOCK's value: a constant
    // one rides the same add-WITH-DEFAULT → DROP DEFAULT pair a field default
    // would, with the block's literal; an expression one (below) the
    // nullable → UPDATE → SET NOT NULL sequence.  Through `buildMigrations`,
    // since that is what resolves the block.
    const loom = await buildLoomModel(
      withPlurals(
        src(
          'name: string  status: string = "pending"',
          'migration "m1" { A.status := "from-block" }',
        ),
      ),
    );
    const sys = theSystem(loom);
    const baseline: SchemaSnapshot = {
      ...(await snapOf(BASE)),
    };
    const steps = contextDeltas(sys, chainStore(sys, { S: baseline }), {
      backfillIntents: loom.backfillIntents,
    })[0]!.steps;
    expect(steps.map((s) => s.op)).toEqual(["addColumn", "alterColumnDefault"]);
    // The existing rows take the block's value; the model default is laid
    // down for every later insert.
    expect(steps.map(renderPgStep)).toEqual([
      `ALTER TABLE "as" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'from-block';`,
      `ALTER TABLE "as" ALTER COLUMN "status" SET DEFAULT 'pending';`,
    ]);
    const expr = await buildLoomModel(
      withPlurals(
        src('name: string  status: string = "pending"', 'migration "m1" { A.status := name }'),
      ),
    );
    const exprSteps = contextDeltas(theSystem(expr), chainStore(theSystem(expr), { S: baseline }), {
      backfillIntents: expr.backfillIntents,
    })[0]!.steps;
    expect(exprSteps.map(renderPgStep)).toEqual([
      `ALTER TABLE "as" ADD COLUMN "status" TEXT NULL;`,
      [
        `UPDATE "as" SET "status" = "name" WHERE "status" IS NULL;`,
        `ALTER TABLE "as" DROP CONSTRAINT IF EXISTS "as_status_backfill_nn";`,
        `ALTER TABLE "as" ADD CONSTRAINT "as_status_backfill_nn" CHECK ("status" IS NOT NULL) NOT VALID;`,
        `UPDATE "as" SET "status" = "name" WHERE "status" IS NULL;`,
        `ALTER TABLE "as" VALIDATE CONSTRAINT "as_status_backfill_nn";`,
        `ALTER TABLE "as" ALTER COLUMN "status" SET NOT NULL;`,
        `ALTER TABLE "as" DROP CONSTRAINT "as_status_backfill_nn";`,
      ].join("\n"),
      `ALTER TABLE "as" ALTER COLUMN "status" SET DEFAULT 'pending';`,
    ]);
    // The model default is set after the block's fill, never in place of it.
    expect(exprSteps.map(renderPgStep).join("\n")).toContain(
      `ALTER TABLE "as" ALTER COLUMN "status" SET DEFAULT 'pending';`,
    );
    expect(steps.map(renderPgStep).join("\n")).toContain("from-block");
  });

  it("reaches an entity PART's table, and a money literal keeps its scale", async () => {
    // `mapField` is shared by every table the module derives, so a part table
    // gets the same treatment as the root — the friction G1 describes is the
    // same friction there.  `money` is the literal kind with a type of its own:
    // it must land bare (not quoted) so the DECIMAL(19,4) column accepts it.
    const withPart = (agg: string, part: string) => `
system P {
  subdomain S {
    context C has handlers {
      aggregate A is optimisticallyConcurrent {
        name: string ${agg}
        contains legs: Leg[]
        entity Leg { code: string ${part} }
      }
    }
  }
  deployable api { platform: node, contexts: [C], port: 3000, serves: none }
}
`;
    const prev = await snapOf(withPart("", ""));
    const steps = applyDestructivePolicy(
      diffSchema(prev, await snapOf(withPart('fee: money = money("10.50")', 'note: string = "x"'))),
      prev,
      { allowDestructive: false, module: "S" },
    );
    expect(steps.map(renderPgStep)).toEqual([
      `ALTER TABLE "as" ADD COLUMN "fee" DECIMAL(19, 4) NOT NULL DEFAULT 10.50;`,
      `ALTER TABLE "legs" ADD COLUMN "note" TEXT NOT NULL DEFAULT 'x';`,
    ]);
  });

  it("a NULL -> NOT NULL flip is NOT covered — only the add-column diff is", async () => {
    // The scope boundary D-3 draws, pinned so it is not mistaken for an
    // oversight.  Making an EXISTING nullable column required is not an add:
    // the rows are already there holding NULL, and no column default can reach
    // them — `SET DEFAULT` governs future inserts only.  Fixing those rows
    // needs an `UPDATE`, which is exactly what a `migration` block backfill is
    // for, so the flip stays destructive without one.
    const prev = await snapOf(src('name: string  status: string? = "pending"'));
    const raw = diffSchema(prev, await snapOf(EVOLVED));
    expect(raw.map((s) => s.op)).toEqual(["alterColumnNullable"]);
    expect(() =>
      applyDestructivePolicy(raw, prev, { allowDestructive: false, module: "S" }),
    ).toThrow(MigrationDestructiveError);
  });

  it("the persisted snapshot records the default, never the add-time carrier", async () => {
    // The snapshot is the schema as the database has it: the column's `default`
    // is on it, so editing the default later diffs against what is stored.
    // `addColumnDefault` describes the source and stays off disk.
    const evolved = await snapOf(EVOLVED);
    expect(
      evolved.tables.find((t) => t.name === "as")!.columns.find((c) => c.name === "status")!
        .addColumnDefault,
    ).toBe("'pending'");
    const disk = JSON.stringify(canonicalSnapshot(evolved));
    expect(disk).not.toContain("addColumnDefault");
    expect(disk).toContain(`"default":"'pending'"`);
  });

  it("editing a default on an EXISTING column alters the database default", async () => {
    const v1 = src('name: string  status: string = "pending"');
    const v2 = src('name: string  status: string = "queued"');
    const steps = await evolve(v1, v2);
    expect(steps.map(renderPgStep)).toEqual([
      `ALTER TABLE "as" ALTER COLUMN "status" SET DEFAULT 'queued';`,
    ]);
    // Removing the default drops it; no existing row is touched either way.
    expect((await evolve(v1, src("name: string  status: string"))).map((x) => x.op)).toEqual([
      "alterColumnDefault",
    ]);
  });
});

// ---------------------------------------------------------------------------
// F-018 — an author-declared NEW column must never be collapsed into a rename.
//
// The heuristic cannot tell "one rename" from "one drop plus one unrelated
// add": both are one dropColumn + one addColumn of the same type on one table.
// Guessing wrong is SILENT MISATTRIBUTION — every row's `bin_code` becomes its
// `supplier_ref` — which is worse than a drop, because the data is still there
// and now lies.  So the collapse yields to any signal from the author that the
// added column is NEW: a declared backfill (the rule docs/migrations.md has
// stated all along, which this pass did not implement) or a scalar-literal
// field default.  Both are statements about rows that ALREADY EXIST, which is
// only meaningful for a column that is not carrying its own data across.
//
// NON-VACUITY is the point of this block: a fix that simply stopped collapsing
// renames would pass every "must not rename" assertion here.  So each negative
// case is paired with the byte-identical positive case minus the signal,
// asserting the genuine rename still collapses.
// ---------------------------------------------------------------------------

describe("applyDestructivePolicy — backfilled/defaulted adds are never renames (F-018)", () => {
  const idCol = { name: "id", type: { kind: "uuid" as const }, nullable: false };
  const parts = (extra: TableShape["columns"]): SchemaSnapshot => ({
    schemaVersion: 1,
    tables: [tbl("parts", [idCol, ...extra])],
  });
  const noFlag = { allowDestructive: false, module: "Ops" } as const;
  // The reported repro, reduced: v1 has `bin_code`, v2 drops it and adds an
  // unrelated `supplier_ref` of the SAME type, with a declared backfill.
  const sku = { name: "sku", type: { kind: "text" as const }, nullable: false };
  const prev = parts([sku, { name: "bin_code", type: { kind: "text" }, nullable: false }]);
  const next = parts([sku, { name: "supplier_ref", type: { kind: "text" }, nullable: false }]);
  const backfills = [{ table: "parts", column: "supplier_ref", valueSql: "'NO-SUPPLIER'" }];

  it("CONTROL (non-vacuity): the very same diff WITHOUT the backfill still collapses to a rename", () => {
    const steps = applyDestructivePolicy(diffSchema(prev, next), prev, noFlag);
    expect(steps).toEqual([
      {
        op: "renameColumn",
        table: "parts",
        from: "bin_code",
        to: "supplier_ref",
        type: { kind: "text" },
      },
    ]);
  });

  it("the repro no longer emits RENAME COLUMN — it refuses, naming the drop", () => {
    let thrown: unknown;
    try {
      applyDestructivePolicy(diffSchema(prev, next), prev, { ...noFlag, backfills });
    } catch (e) {
      thrown = e;
    }
    // Refused, not silently mis-migrated.
    expect(thrown).toBeInstanceOf(MigrationDestructiveError);
    const err = thrown as MigrationDestructiveError;
    // The drop is the honest description: the author asked for a NEW column,
    // so what is left over is a plain drop, not an unannotated rename.
    expect(err).not.toBeInstanceOf(MigrationAmbiguousRenameError);
    expect(err.message).toContain("DROP COLUMN parts.bin_code");
    expect(err.message).not.toMatch(/RENAME/i);
  });

  it("--allow-destructive is the one-change drop+add path: DROP → ADD NULL → UPDATE → SET NOT NULL", () => {
    const steps = applyDestructivePolicy(diffSchema(prev, next), prev, {
      allowDestructive: true,
      module: "Ops",
      backfills,
    });
    expect(steps.map((s) => s.op)).toEqual(["dropColumn", "addColumn", "backfillColumn"]);
    // No rename anywhere: the old column's data is dropped, not misattributed.
    expect(steps.some((s) => s.op === "renameColumn")).toBe(false);
    const sql = steps.map(renderPgStep).join("\n");
    expect(sql).toContain('ALTER TABLE "parts" DROP COLUMN "bin_code";');
    expect(sql).toContain('ALTER TABLE "parts" ADD COLUMN "supplier_ref" TEXT NULL;');
    // And the declared backfill is NOT discarded — the third failure in F-018.
    expect(sql).toContain(
      `UPDATE "parts" SET "supplier_ref" = 'NO-SUPPLIER' WHERE "supplier_ref" IS NULL;`,
    );
    expect(sql).toContain('ALTER TABLE "parts" ALTER COLUMN "supplier_ref" SET NOT NULL;');
  });

  it("a scalar-literal field default is the same signal — not a rename either", () => {
    // `supplierRef: string = "NO-SUPPLIER"` → addColumnDefault on the add.
    const defaulted: SchemaSnapshot = {
      schemaVersion: 1,
      tables: [
        tbl("parts", [
          idCol,
          sku,
          {
            name: "supplier_ref",
            type: { kind: "text" as const },
            nullable: false,
            addColumnDefault: "'NO-SUPPLIER'",
          },
        ]),
      ],
    };
    expect(() => applyDestructivePolicy(diffSchema(prev, defaulted), prev, noFlag)).toThrow(
      MigrationDestructiveError,
    );
    const steps = applyDestructivePolicy(diffSchema(prev, defaulted), prev, {
      allowDestructive: true,
      module: "Ops",
    });
    expect(steps.some((s) => s.op === "renameColumn")).toBe(false);
    // add-WITH-DEFAULT → DROP DEFAULT (M-T2.16), so existing rows get the
    // declared value instead of the dropped column's.
    expect(steps.map((s) => s.op)).toEqual(["dropColumn", "addColumn", "alterColumnDefault"]);
  });

  it("a NULLABILITY mismatch blocks the collapse — the last shape that could still corrupt silently", () => {
    // `drop bin_code NOT NULL` + `add note NULL` needs neither a backfill nor
    // a default to clear every other gate, so before this it collapsed into a
    // rename and the bin codes became notes.  A rename leaves a column's shape
    // alone; a shape change on top of a name change is the family the docs
    // already refuse to guess at.
    const nullableAdd = parts([sku, { name: "note", type: { kind: "text" }, nullable: true }]);
    let thrown: unknown;
    try {
      applyDestructivePolicy(diffSchema(prev, nullableAdd), prev, noFlag);
    } catch (e) {
      thrown = e;
    }
    // Rename-SHAPED and un-collapsible → the diagnostic that names the remedy.
    expect(thrown).toBeInstanceOf(MigrationAmbiguousRenameError);
    expect((thrown as MigrationAmbiguousRenameError).renames).toEqual([
      { table: "parts", drops: ["bin_code"], adds: ["note"] },
    ]);
    // CONTROL: same diff with matching nullability still collapses.
    const notNullAdd = parts([sku, { name: "note", type: { kind: "text" }, nullable: false }]);
    expect(
      applyDestructivePolicy(diffSchema(prev, notNullAdd), prev, noFlag).map((s) => s.op),
    ).toEqual(["renameColumn"]);
  });

  it("the signal is per-column: a backfill on a DIFFERENT column does not block the rename", () => {
    // Non-vacuity again — the gate must key on the ADDED column, not merely on
    // "this module declares some backfill somewhere".
    const steps = applyDestructivePolicy(diffSchema(prev, next), prev, {
      ...noFlag,
      backfills: [{ table: "parts", column: "sku", valueSql: "''" }],
    });
    expect(steps.map((s) => s.op)).toEqual(["renameColumn"]);
  });

  it("an explicit rename block still wins over a backfill on the new name (data comes with it)", () => {
    const steps = applyDestructivePolicy(
      diffSchema(prev, next, [{ table: "parts", from: "bin_code", to: "supplier_ref" }]),
      prev,
      { ...noFlag, backfills },
    );
    expect(steps.map((s) => s.op)).toEqual(["renameColumn"]);
    expect(steps.some((s) => s.op === "dropColumn")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// F-018 §4 — a declared backfill must never be silently discarded.
//
// A backfill is LEGITIMATELY inert once its column is in the baseline; that is
// the documented ledger property and must stay silent.  The error fires on the
// strictly narrower shape that can only be a compiler bug: the column is
// arriving in THIS migration and nothing consumed the step.  That is exactly
// what the pre-fix rename collapse produced.
// ---------------------------------------------------------------------------

describe("applyDestructivePolicy — discarded-backfill invariant (F-018 §4)", () => {
  const idCol = { name: "id", type: { kind: "uuid" as const }, nullable: false };
  const baseline: SchemaSnapshot = {
    schemaVersion: 1,
    tables: [tbl("parts", [idCol, { name: "sku", type: { kind: "text" }, nullable: false }])],
  };

  it("throws loom.migration-backfill-discarded when the column arrives but nothing consumed it", () => {
    // Hand the pass a diff whose addColumn has been elided (what the collapse
    // used to do) while the backfill still names the arriving column.
    let thrown: unknown;
    try {
      applyDestructivePolicy([], baseline, {
        allowDestructive: false,
        module: "Ops",
        backfills: [{ table: "parts", column: "supplier_ref", valueSql: "'NO-SUPPLIER'" }],
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(MigrationBackfillDiscardedError);
    const err = thrown as MigrationBackfillDiscardedError;
    expect(err.code).toBe("loom.migration-backfill-discarded");
    expect(err.message).toContain("parts.supplier_ref = 'NO-SUPPLIER'");
  });

  it("fires under --allow-destructive too — the flag accepts data loss, not dropped declarations", () => {
    expect(() =>
      applyDestructivePolicy([], baseline, {
        allowDestructive: true,
        module: "Ops",
        backfills: [{ table: "parts", column: "supplier_ref", valueSql: "'x'" }],
      }),
    ).toThrow(MigrationBackfillDiscardedError);
  });

  it("stays SILENT for the ledger-inert case — the column is already in the baseline", () => {
    expect(
      applyDestructivePolicy([], baseline, {
        allowDestructive: false,
        module: "Ops",
        backfills: [{ table: "parts", column: "sku", valueSql: "''" }],
      }),
    ).toEqual([]);
  });

  it("stays SILENT when the table is RENAMED AWAY this generation (the M-T2.4 reshape backup)", () => {
    // Reshape moves `parts` to `parts__pre_reshape` and creates the new shape
    // empty; the data move is the operator's TODO.  The baseline still has a
    // `parts` row-set, but nothing survives under that identity, so a backfill
    // against it is inert for the same reason a first-run one is.
    const steps: MigrationStep[] = [
      { op: "renameTable", from: "parts", to: "parts__pre_reshape" },
      {
        op: "createTable",
        table: tbl("parts", [idCol, { name: "note", type: { kind: "text" }, nullable: true }]),
      },
    ];
    expect(
      applyDestructivePolicy(steps, baseline, {
        allowDestructive: true,
        module: "Ops",
        backfills: [{ table: "parts", column: "note", valueSql: "''" }],
      }),
    ).toEqual(steps);
  });

  it("stays SILENT when the whole table is created this generation", () => {
    const created: MigrationStep = {
      op: "createTable",
      table: tbl("widgets", [idCol, { name: "note", type: { kind: "text" }, nullable: true }]),
    };
    expect(
      applyDestructivePolicy([created], baseline, {
        allowDestructive: false,
        module: "Ops",
        backfills: [{ table: "widgets", column: "note", valueSql: "''" }],
      }),
    ).toEqual([created]);
  });
});

// ---------------------------------------------------------------------------
// F-018 end to end, through `buildMigrations` on the reported `.ddd` pair —
// the level the CLI actually runs at, so the unit-level pins above cannot pass
// while the real pipeline still renames.
// ---------------------------------------------------------------------------

describe("buildMigrations — the F-018 repro (drop binCode, add backfilled supplierRef)", () => {
  const V2_SRC = `
migration "add-supplier-ref" { Part.supplierRef := "NO-SUPPLIER" }

system M {
  subdomain S {
    context C has handlers {
      aggregate Part is optimisticallyConcurrent { sku: string  supplierRef: string }
    }
  }
  deployable api { platform: node, contexts: [C], port: 3000, serves: none }
}
`;

  /** v2's schema with `supplier_ref` swapped back to `bin_code` — i.e. exactly
   *  the v1 baseline, so the diff is one drop + one same-type add. */
  const v1Baseline = (next: SchemaSnapshot): SchemaSnapshot =>
    withModifiedTable(next, "parts", (t) => ({
      ...t,
      columns: t.columns.map((c) => (c.name === "supplier_ref" ? { ...c, name: "bin_code" } : c)),
    }));

  it("refuses instead of emitting RENAME COLUMN bin_code TO supplier_ref", async () => {
    const loom = await buildLoomModel(withPlurals(V2_SRC));
    const sys = theSystem(loom);
    const baseline = v1Baseline(schemaFromModule(sys.subdomains[0]!));
    expect(() =>
      contextDeltas(sys, chainStore(sys, { S: baseline }), {
        backfillIntents: loom.backfillIntents,
        sqlSteps: loom.sqlMigrationSteps,
      }),
    ).toThrow(MigrationDestructiveError);
  });

  it("under --allow-destructive the declared backfill actually runs", async () => {
    const loom = await buildLoomModel(withPlurals(V2_SRC));
    const sys = theSystem(loom);
    const baseline = v1Baseline(schemaFromModule(sys.subdomains[0]!));
    const out = contextDeltas(sys, chainStore(sys, { S: baseline }), {
      backfillIntents: loom.backfillIntents,
      sqlSteps: loom.sqlMigrationSteps,
      allowDestructive: true,
    });
    const steps = out[0]!.steps;
    expect(steps.some((s) => s.op === "renameColumn")).toBe(false);
    const sql = steps.map(renderPgStep).join("\n");
    expect(sql).toContain('DROP COLUMN "bin_code"');
    // A constant backfill: the value lands as the add's column default.
    expect(sql).toContain(
      `ALTER TABLE "parts" ADD COLUMN "supplier_ref" TEXT NOT NULL DEFAULT 'NO-SUPPLIER';`,
    );
    expect(sql).toContain(`ALTER TABLE "parts" ALTER COLUMN "supplier_ref" DROP DEFAULT;`);
  });
});

// ---------------------------------------------------------------------------
// F-3 — the inferred rename must ANNOUNCE itself.
//
// The collapse is deliberate and load-bearing (see the rationale at the
// `renameFor.set(...)` site): one dropped column plus one added column of the
// same type and nullability, no backfill and no default, becomes a single
// non-destructive `renameColumn`, because a real rename would otherwise lose
// its data.  Nothing here changes that.
//
// What it pins is the half that was missing: the collapse used to fire and the
// run to report `0 error(s), 0 warning(s)`, so the author whose two columns
// were UNRELATED was never told the old column's rows were about to land under
// the new name.  Both directions matter, and the second is the one that gives
// the gate its value:
//
//   * the warning fires on the bare drop+add pair the collapse acts on; and
//   * it does NOT fire when a contrary signal kept the pair UNCOLLAPSED.
//
// A warning that fired on both would be worthless — it would be tracking the
// diff SHAPE rather than the guess, and would cry wolf on every honest
// drop+add the author already declared.
// ---------------------------------------------------------------------------

describe("applyDestructivePolicy — announces the inferred rename (F-3)", () => {
  const RENAME_CODE = "loom.migration-rename-inferred";
  const idCol = { name: "id", type: { kind: "uuid" as const }, nullable: false };
  const sku = { name: "sku", type: { kind: "text" as const }, nullable: false };
  const parts = (columns: ColumnShape[]): SchemaSnapshot => ({
    schemaVersion: 1,
    tables: [tbl("parts", [idCol, ...columns], { schema: "ops" })],
  });
  const prev = parts([sku, { name: "bin_code", type: { kind: "text" }, nullable: false }]);
  /** The same shape under a new column name — one drop, one add, same type and
   *  nullability: exactly what the heuristic collapses. */
  const renamed = parts([sku, { name: "supplier_ref", type: { kind: "text" }, nullable: false }]);

  const run = (
    next: SchemaSnapshot,
    opts: {
      backfills?: { table: string; schema?: string; column: string; valueSql: string }[];
      renames?: { table: string; schema?: string; from: string; to: string }[];
      allowDestructive?: boolean;
    } = {},
  ): { steps: MigrationStep[]; warnings: MigrationWarning[] } => {
    const warnings: MigrationWarning[] = [];
    const steps = applyDestructivePolicy(diffSchema(prev, next, opts.renames), prev, {
      allowDestructive: opts.allowDestructive ?? false,
      module: "Ops",
      backfills: opts.backfills,
      warnings,
    });
    return { steps, warnings };
  };

  it("warns — naming the table, both columns, and both declarations — when the collapse fires", () => {
    const { steps, warnings } = run(renamed);
    // Non-vacuity: the collapse really did fire, so the warning below is about
    // a rename that was inferred and not about a pair left as drop+add.
    expect(steps.map((s) => s.op)).toEqual(["renameColumn"]);

    expect(warnings).toHaveLength(1);
    const w = warnings[0]!;
    expect(w.code).toBe(RENAME_CODE);
    expect(w.module).toBe("Ops");
    // The physical identity of the guess — schema-qualified, so an author with
    // the same aggregate name in two contexts can tell which one this is.
    expect(w.message).toContain("inferred a RENAME of ops.parts.bin_code -> supplier_ref");
    // The consequence, stated plainly rather than implied.
    expect(w.message).toContain("the old column's data will land under the new name");
    // Both declarations, so the message is actionable either way.
    expect(w.message).toContain("<Aggregate>.<oldField> -> <newField>");
    expect(w.message).toContain("<Aggregate>.<newField> := <value>");
  });

  it("is a WARNING, not an error — the migration is still derived", () => {
    // No flag, no throw: the whole point is that announcing the guess must not
    // break the models that rely on it.
    const { steps } = run(renamed);
    expect(steps).toEqual([
      {
        op: "renameColumn",
        table: "parts",
        schema: "ops",
        from: "bin_code",
        to: "supplier_ref",
        type: { kind: "text" },
      },
    ]);
  });

  // THE OTHER HALF.  This is what proves the warning tracks the COLLAPSE and
  // not merely "one drop and one add on the same table".  With a declared
  // backfill the diff shape is IDENTICAL, the pair stays drop+add, and the
  // author has already said what they meant — so there is no guess to announce.
  it("stays SILENT when a declared backfill kept the pair uncollapsed", () => {
    const { steps, warnings } = run(renamed, {
      allowDestructive: true,
      backfills: [{ table: "parts", schema: "ops", column: "supplier_ref", valueSql: "'NONE'" }],
    });
    // The diff shape is the same one that warns above — what differs is that
    // the collapse did not fire.
    expect(steps.some((s) => s.op === "renameColumn")).toBe(false);
    expect(steps.map((s) => s.op)).toEqual(["dropColumn", "addColumn", "backfillColumn"]);
    expect(warnings).toEqual([]);
  });

  it("stays SILENT for a scalar-literal field default — the same signal in standing form", () => {
    const defaulted = parts([
      sku,
      {
        name: "supplier_ref",
        type: { kind: "text" as const },
        nullable: false,
        addColumnDefault: "'NONE'",
      },
    ]);
    const { steps, warnings } = run(defaulted, { allowDestructive: true });
    expect(steps.some((s) => s.op === "renameColumn")).toBe(false);
    expect(warnings).toEqual([]);
  });

  it("stays SILENT for an EXPLICIT rename — nothing was guessed", () => {
    // The intent feeds `diffSchema`, so no drop+add pair ever reaches the
    // heuristic.  Warning here would tell the author to declare what they just
    // declared.
    const { steps, warnings } = run(renamed, {
      renames: [{ table: "parts", schema: "ops", from: "bin_code", to: "supplier_ref" }],
    });
    expect(steps.map((s) => s.op)).toEqual(["renameColumn"]);
    expect(warnings).toEqual([]);
  });

  it("stays SILENT on a NULLABILITY mismatch — that shape raises an error instead", () => {
    const nullableAdd = parts([
      sku,
      { name: "note", type: { kind: "text" as const }, nullable: true },
    ]);
    const warnings: MigrationWarning[] = [];
    expect(() =>
      applyDestructivePolicy(diffSchema(prev, nullableAdd), prev, {
        allowDestructive: false,
        module: "Ops",
        warnings,
      }),
    ).toThrow(MigrationAmbiguousRenameError);
    // A refusal is not a guess: the author is already being told, by an error.
    expect(warnings).toEqual([]);
  });

  it("stays SILENT on a first-run (Initial) migration — nothing pre-exists to rename", () => {
    const warnings: MigrationWarning[] = [];
    applyDestructivePolicy(diffSchema(null, renamed), null, {
      allowDestructive: false,
      module: "Ops",
      warnings,
    });
    expect(warnings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// F-3 through `buildMigrations` — the level `generate system` runs at, so the
// unit pins above cannot pass while the real pipeline still says nothing.
// ---------------------------------------------------------------------------

describe("buildMigrations — the inferred rename reaches the caller (F-3)", () => {
  const SRC = (field: string) => `
system M {
  subdomain S {
    context C has handlers {
      aggregate Part is optimisticallyConcurrent { sku: string  ${field}: string }
    }
  }
  deployable api { platform: node, contexts: [C], port: 3000, serves: none
}
}
`;

  it("carries the warning out of the derivation, with the migration still written", async () => {
    // v1 declared `binCode`; v2 declares `supplierRef` and nothing else.
    const v1 = await buildLoomModel(withPlurals(SRC("binCode")));
    const v2 = await buildLoomModel(withPlurals(SRC("supplierRef")));
    const baseline = {
      ...schemaFromModule(v1.systems[0]!.subdomains[0]!),
    };
    const warnings: MigrationWarning[] = [];
    const out = contextDeltas(theSystem(v2), chainStore(theSystem(v2), { S: baseline }), {
      warnings,
    });

    // The guess was made — no flag needed, because the collapse is
    // non-destructive.
    expect(out[0]!.steps.map((s) => s.op)).toEqual(["renameColumn"]);
    // …and it was announced.
    expect(warnings.map((w) => w.code)).toEqual(["loom.migration-rename-inferred"]);
    expect(warnings[0]!.message).toContain("bin_code -> supplier_ref");
    expect(warnings[0]!.message).toContain('migration for module "C"');
  });

  it("omitting the sink changes nothing about the steps — the warning is additive", async () => {
    const v1 = await buildLoomModel(withPlurals(SRC("binCode")));
    const v2 = await buildLoomModel(withPlurals(SRC("supplierRef")));
    const baseline = {
      ...schemaFromModule(v1.systems[0]!.subdomains[0]!),
    };
    const withSink: MigrationWarning[] = [];
    const a = contextDeltas(theSystem(v2), chainStore(theSystem(v2), { S: baseline }), {
      warnings: withSink,
    });
    const b = contextDeltas(theSystem(v2), chainStore(theSystem(v2), { S: baseline }), {});
    expect(b[0]!.steps).toEqual(a[0]!.steps);
    expect(withSink).toHaveLength(1);
  });
});

describe("buildMigrations — consumer inbox for a durable channel declared in another context", () => {
  // The consumer's handlers claim in the inbox on every backend whose
  // deployable hosts the durable channel, so the consumer's host records the
  // inbox in its deployable chain although the channel is declared by ANOTHER
  // context.  The saga table carries no dedupe column.
  const SRC = readFileSync("test/fixtures/corpus/saga-durable-cross-context.ddd", "utf8").replace(
    "__PLATFORM__",
    platformSource("node"),
  );

  it("creates the inbox in the host's chain, and no last_event_id on its saga table", async () => {
    const loom = await buildLoomModel(withPlurals(SRC));
    const out = buildMigrations(loom.systems[0]!, memorySnapshotStore());
    const createdIn = (chain: string, module: string) =>
      out
        .find((d) => d.chain === chain && d.module === module)!
        .steps.filter(
          (s): s is Extract<MigrationStep, { op: "createTable" }> => s.op === "createTable",
        );
    expect(createdIn("deployable", "d").map((s) => s.table.name)).toContain(
      systemTablesOf({ name: "d", platform: "node" }).name.inbox,
    );
    const feed = createdIn("context", "AdminFeed").find((s) => s.table.name.endsWith("feeds"))!;
    expect(feed.table.columns.map((c) => c.name)).not.toContain("last_event_id");
  });
});
