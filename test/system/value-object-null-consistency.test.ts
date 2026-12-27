// A flattened OPTIONAL value object is N independent nullable columns, and
// until this gate nothing in the schema said the group has to be written and
// read as a unit.  Measured (audit P9, a Hibernate 7 + H2 probe against the
// emitted java mapping, rows inserted by raw SQL so no write path could mask
// the read): an all-NULL row loads as `null` and never invokes the compact
// constructor — correct — while a PARTIALLY null row throws
// `InstantiationException` -> NPE inside it.  node's `!` would hand back a VO
// with undefined leaves and python would build a VO of `None`s.
//
// No application write path produces such a row today, which is exactly why
// the repair is a schema CONSTRAINT and not an emitter change: a hand-written
// UPDATE, a bad migration backfill, or a future partial-update path can all
// make one, and the database would accept it.
//
// The four SQL-file backends (node / dotnet / java / python) share
// `MigrationsIR` and all render through `renderPgStep`, so the constraint
// lands on all four at once; the Ecto migration creates the same leaf columns
// and the same constraint.

import { describe, expect, it } from "vitest";
import { renderEctoStep } from "../../src/generator/elixir/migrations-emit.js";
import { renderPgStep } from "../../src/generator/sql-pg.js";
import type { TableShape } from "../../src/ir/types/migrations-ir.js";
import { diffSchema } from "../../src/system/migrations-builder.js";
import { buildLoomModel, generateSystemFilesOnBackends } from "../_helpers/index.js";
import { schemaFromModule } from "../_helpers/live-schema.js";

/** `Addr` carries every shape the grouping rule has to separate:
 *   - `line1` / `city` — plainly required, so they ARE the group;
 *   - `line2` — optional WITHIN the value object, so it must be excluded or a
 *     present address with no second line is rejected (a constraint that
 *     refuses valid data is strictly worse than the gap it closes);
 *   - `geo` — an optional NESTED value object, which owns its own group;
 *   - `region` — a REQUIRED nested value object, which folds into the
 *     parent's group (it is present exactly when the parent is).
 *  `shipTo` is optional, `billTo` required, `tip` a two-leaf optional VO,
 *  `note` a ONE-leaf optional VO, `span` an all-optional-leaf VO. */
const FIXTURE = `
system VO {
  subdomain S {
    context C has handlers {
      valueObject Geo { lat: decimal currency: string }
      valueObject Region { code: string name: string }
      valueObject Addr {
        line1: string
        line2: string?
        city: string
        geo: Geo?
        region: Region
      }
      valueObject Amount { value: decimal currency: string }
      valueObject Note { body: string }
      valueObject Span { lo: int? hi: int? }
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        shipTo: Addr?
        billTo: Addr
        total: Amount
        tip: Amount?
        note: Note?
        span: Span?
      }
    }
  }
  api SApi has routes(of: S)
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
  deployable h { platform: node   contexts: [C] dataSources: [cState] serves: SApi port: 3000 }
}

language Domain { term Order { plural: Orders } }
`;

/** The one model generated once per backend, each under its own deployable
 *  name: `h` (node), `d` (.NET), `j` (java), `y` (python), `p` (Phoenix). */
const generateOnEveryBackend = () =>
  generateSystemFilesOnBackends(FIXTURE, "h", {
    node: "h",
    dotnet: "d",
    java: "j",
    python: "y",
    elixir: "p",
  });

async function ordersTable(): Promise<TableShape> {
  const loom = await buildLoomModel(FIXTURE);
  const snap = schemaFromModule(loom.systems[0]!.subdomains[0]!);
  return snap.tables.find((t) => t.name === "orders")!;
}

function findFile(files: Map<string, string>, pattern: RegExp): string {
  for (const [k, v] of files) if (pattern.test(k)) return v;
  throw new Error(`no generated file matched ${pattern}`);
}

/** The REQUIRED columns a generated null-consistency expression names (its
 *  present arm), in order. */
function checkedColumns(expression: string): string[] {
  const presentArm = expression.slice(expression.indexOf(") OR (") + 6, -1);
  return presentArm.split(" AND ").map((t) => t.replace(/^"|" IS NOT NULL$/g, ""));
}

/** Every column the absent arm requires NULL, in order. */
function absentColumns(expression: string): string[] {
  const allNullArm = expression.slice(1, expression.indexOf(") OR ("));
  return allNullArm.split(" AND ").map((t) => t.replace(/^"|" IS NULL$/g, ""));
}

describe("flattened value object — all-null-or-all-present CHECK", () => {
  it("an OPTIONAL value object is wholly absent or has every required leaf set", async () => {
    const orders = await ordersTable();
    const check = orders.checks?.find((c) => c.name === "orders_ship_to_null_consistent");
    expect(check).toBeDefined();
    expect(check!.expression).toBe(
      '("ship_to_line1" IS NULL AND "ship_to_city" IS NULL AND "ship_to_region_code" IS NULL ' +
        'AND "ship_to_region_name" IS NULL AND "ship_to_line2" IS NULL AND "ship_to_geo_lat" IS NULL ' +
        'AND "ship_to_geo_currency" IS NULL) OR ("ship_to_line1" IS NOT NULL AND ' +
        '"ship_to_city" IS NOT NULL AND "ship_to_region_code" IS NOT NULL AND ' +
        '"ship_to_region_name" IS NOT NULL)',
    );
  });

  it("an OPTIONAL subfield may be NULL on a present value object, and must be NULL on an absent one", async () => {
    const orders = await ordersTable();
    const check = orders.checks!.find((c) => c.name === "orders_ship_to_null_consistent")!;
    // `line2: string?` is a legitimately-null column of a PRESENT address.
    expect(orders.columns.map((c) => c.name)).toContain("ship_to_line2");
    expect(checkedColumns(check.expression)).not.toContain("ship_to_line2");
    expect(absentColumns(check.expression)).toContain("ship_to_line2");
  });

  it("a REQUIRED nested value object folds into the parent's group (whole tree, not one level)", async () => {
    const orders = await ordersTable();
    const check = orders.checks!.find((c) => c.name === "orders_ship_to_null_consistent")!;
    // `region: Region` is present exactly when the address is, so its leaves
    // belong to the address's own group.
    expect(checkedColumns(check.expression)).toEqual([
      "ship_to_line1",
      "ship_to_city",
      "ship_to_region_code",
      "ship_to_region_name",
    ]);
  });

  it("an OPTIONAL nested value object gets its OWN check and leaves the parent's group", async () => {
    const orders = await ordersTable();
    const nested = orders.checks!.find((c) => c.name === "orders_ship_to_geo_null_consistent")!;
    expect(checkedColumns(nested.expression)).toEqual(["ship_to_geo_lat", "ship_to_geo_currency"]);
    const outer = orders.checks!.find((c) => c.name === "orders_ship_to_null_consistent")!;
    expect(checkedColumns(outer.expression)).not.toContain("ship_to_geo_lat");
    // …but an absent address has no geo either.
    expect(absentColumns(outer.expression)).toContain("ship_to_geo_lat");
  });

  it("a REQUIRED value object gets no check of its own — its leaves are already NOT NULL", async () => {
    const orders = await ordersTable();
    expect(orders.checks!.map((c) => c.name)).not.toContain("orders_bill_to_null_consistent");
    expect(orders.checks!.map((c) => c.name)).not.toContain("orders_total_null_consistent");
    // …but an OPTIONAL value object nested inside a required one still does:
    // `bill_to_geo_*` are nullable columns of a present address.
    expect(orders.checks!.map((c) => c.name)).toContain("orders_bill_to_geo_null_consistent");
  });

  it("one leaf, or no required leaf ⇒ no check (a tautology, or nothing observable to assert)", async () => {
    const orders = await ordersTable();
    const names = orders.checks!.map((c) => c.name);
    // One leaf: `c IS NULL OR c IS NOT NULL`.
    expect(names).not.toContain("orders_note_null_consistent");
    // Zero required leaves: an absent VO and a present all-null one are the
    // same row, so there is no invariant to state.
    expect(names).not.toContain("orders_span_null_consistent");
  });

  it("every check names only nullable columns that exist on the table", async () => {
    const orders = await ordersTable();
    const nullable = new Set(orders.columns.filter((c) => c.nullable).map((c) => c.name));
    for (const check of orders.checks ?? []) {
      for (const col of absentColumns(check.expression)) expect(nullable).toContain(col);
    }
  });
});

describe("flattened value object — CHECK reaches the generated schema", () => {
  it("lands inline in CREATE TABLE on all four flattening backends", async () => {
    const files = await generateOnEveryBackend();
    const inline = /CONSTRAINT "+orders_tip_null_consistent"+ CHECK \(/;
    expect(findFile(files, /h\/migrations\/contexts\/.*\.sql$/)).toMatch(inline);
    expect(findFile(files, /y\/migrations\/.*\.sql$/)).toMatch(inline);
    expect(findFile(files, /j\/src\/main\/resources\/db\/migration\/.*\.sql$/)).toMatch(inline);
    // Inside the C# verbatim @"…" literal the SQL's double quotes are doubled.
    expect(findFile(files, /d\/.*\/Migrations\/(?:.*\/)?\d+_[^/]*\.cs$/)).toMatch(inline);
  });

  it("the Ecto migration creates the same check over the same leaf columns", async () => {
    const files = await generateOnEveryBackend();
    const ecto = findFile(files, /p\/priv\/repo\/migrations\/.*create_orders\.exs$/);
    expect(ecto).toMatch(/create constraint\(:orders, :orders_tip_null_consistent, check: /);
    expect(ecto).toMatch(/add :ship_to_line1, :text, null: true/);
    expect(ecto).not.toMatch(/add :ship_to, :map/);
  });
});

describe("flattened value object — the CHECK through the diff", () => {
  it("a same-schema regen emits no steps (the checks round-trip through the snapshot)", async () => {
    const loom = await buildLoomModel(FIXTURE);
    const snap = schemaFromModule(loom.systems[0]!.subdomains[0]!);
    expect(diffSchema(snap, snap)).toEqual([]);
  });

  it("a baseline that predates the field adds them, NOT VALID, so a populated database still migrates", async () => {
    const loom = await buildLoomModel(FIXTURE);
    const next = schemaFromModule(loom.systems[0]!.subdomains[0]!);
    // A pre-`checks` snapshot: identical, minus the constraints.
    const prev = { ...next, tables: next.tables.map((t) => ({ ...t, checks: undefined })) };
    const steps = diffSchema(prev, next);
    expect(steps.every((s) => s.op === "addCheck")).toBe(true);
    const sql = steps.map(renderPgStep).join("\n");
    // NOT VALID: the constraint's whole point is that stored rows CAN violate
    // it, so validating retroactively would abort the migration on exactly the
    // database that most needs the guard.  Future writes are enforced at once.
    expect(sql).toMatch(/ADD CONSTRAINT "orders_tip_null_consistent" CHECK \(.*\) NOT VALID;/);
    // …and the operator is told how to check the old rows deliberately.
    expect(sql).toMatch(
      /-- NOT VALID: already-stored rows are not re-checked\. To verify them, run ALTER TABLE .* VALIDATE CONSTRAINT "orders_tip_null_consistent"\n/,
    );
    // The note LEADS the statement and carries no `;`: every consumer splits
    // the file on a statement terminator, so a trailing comment would be
    // handed over as a statement of its own (an empty query).
    for (const line of sql.split("\n")) {
      if (line.startsWith("--")) expect(line).not.toContain(";");
    }
    // Phoenix adds the same constraint over the same leaf columns, unvalidated.
    expect(steps.flatMap(renderEctoStep).join("\n")).toMatch(
      /create constraint\(:orders, :orders_tip_null_consistent, check: .*validate: false\)/,
    );
  });

  it("a group that changes shape is dropped and re-added (Postgres cannot alter a CHECK in place)", async () => {
    const loom = await buildLoomModel(FIXTURE);
    const next = schemaFromModule(loom.systems[0]!.subdomains[0]!);
    const prev = {
      ...next,
      tables: next.tables.map((t) =>
        t.name === "orders"
          ? {
              ...t,
              checks: t.checks!.map((c) =>
                c.name === "orders_tip_null_consistent" ? { ...c, expression: "1 = 1" } : c,
              ),
            }
          : t,
      ),
    };
    const steps = diffSchema(prev, next);
    expect(steps.map((s) => s.op)).toEqual(["dropCheck", "addCheck"]);
    // The drop precedes every column change and the add follows every one, so
    // a constraint never outlives or outruns the columns it names.
    expect(renderPgStep(steps[0]!)).toMatch(
      /DROP CONSTRAINT IF EXISTS "orders_tip_null_consistent";/,
    );
  });
});

const WITH_ENUM = FIXTURE.replace(
  "aggregate Order is optimisticallyConcurrent, has crud {",
  "enum Size { Small, Big }\n      aggregate Order is optimisticallyConcurrent, has crud {\n        size: Size",
);

describe("a `shape: embedded` root stores its value objects as a relational root does", () => {
  it("same leaf columns, same null-consistency and enum checks", async () => {
    const orders = async (shape: "relational" | "embedded"): Promise<TableShape> => {
      const loom = await buildLoomModel(WITH_ENUM);
      const module = loom.systems[0]!.subdomains[0]!;
      return schemaFromModule(module, () => shape).tables.find((t) => t.name === "orders")!;
    };
    const relational = await orders("relational");
    const embedded = await orders("embedded");
    expect(embedded.savingShape).toBe("embedded");
    expect(embedded.columns).toEqual(relational.columns);
    expect(embedded.checks).toEqual(relational.checks);
    expect(relational.checks!.map((c) => c.kind)).toEqual(
      expect.arrayContaining(["voNullConsistent", "enumValues"]),
    );
  });
});
