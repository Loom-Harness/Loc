// Gate for D-INDEX-INFRA (docs/decisions).
// `resource index: [...]` → derived non-unique performance indexes
// (uniqueness-and-indexes.md §3.2).  Pure infrastructure: each spec names its
// target entity explicitly (`Project.name`, or a contained part `Line.sku`),
// lands on that entity's table, named `<table>_<cols>_idx`, always non-unique
// (uniqueness is the domain `unique (...)` invariant).  Plus the validators.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { LoomDiagnostic } from "../../src/ir/validate/validate.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

const system = (resource: string) => `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Customer has crud {
          email: string  status: string  lastName: string
          contains lines: Line[]
          entity Line { sku: string }
        }
      }
    }
    api SalesApi has routes(of: Sales)
    storage primarySql { type: postgres }
    ${resource}
    deployable api { platform: node  contexts: [Ordering]  dataSources: [ordState]  serves: SalesApi  port: 3001 }
  }
`;

const sqlOf = (files: Map<string, string>): string =>
  [...files.entries()]
    .filter(([p]) => p.endsWith(".sql"))
    .map(([, c]) => c)
    .join("\n");

async function diags(source: string): Promise<LoomDiagnostic[]> {
  const { model } = await parseString(withPlurals(source), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter((d) =>
    (d.code ?? "").startsWith("loom.resource-index-"),
  );
}

describe("resource index: → Postgres index DDL", () => {
  it("emits a non-unique single-column index on the named entity's table", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        system(
          `resource ordState { for: Ordering, kind: state, use: primarySql, index: [Customer.status] }`,
        ),
      ),
    );
    expect(sqlOf(files)).toMatch(/CREATE INDEX "?customers_status_idx"? ON \S+ \("?status"?\)/);
    expect(sqlOf(files)).not.toMatch(/CREATE UNIQUE INDEX "?customers_status_idx"?/);
  });

  it("emits a composite index over the named columns in order", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        system(
          `resource ordState { for: Ordering, kind: state, use: primarySql, index: [Customer.(status, lastName)] }`,
        ),
      ),
    );
    expect(sqlOf(files)).toMatch(
      /CREATE INDEX "?customers_status_last_name_idx"? ON \S+ \("?status"?, "?last_name"?\)/,
    );
  });

  it("targets a contained part's table (inner entity)", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        system(
          `resource ordState { for: Ordering, kind: state, use: primarySql, index: [Line.sku] }`,
        ),
      ),
    );
    expect(sqlOf(files)).toMatch(/CREATE INDEX "?lines_sku_idx"? ON \S+ \("?sku"?\)/);
  });

  it("emits no manual index when none is declared", async () => {
    const files = await generateSystemFiles(
      withPlurals(system(`resource ordState { for: Ordering, kind: state, use: primarySql }`)),
    );
    expect(sqlOf(files)).not.toContain("customers_status_idx");
  });
});

describe("resource index: — validation", () => {
  it("rejects an unknown entity (loom.resource-index-unknown-entity)", async () => {
    const d = await diags(
      system(
        `resource ordState { for: Ordering, kind: state, use: primarySql, index: [Nope.status] }`,
      ),
    );
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: "error", code: "loom.resource-index-unknown-entity" });
  });

  it("rejects a column that is no field of the named entity (loom.resource-index-unknown-column)", async () => {
    const d = await diags(
      system(
        `resource ordState { for: Ordering, kind: state, use: primarySql, index: [Customer.nope] }`,
      ),
    );
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: "error", code: "loom.resource-index-unknown-column" });
  });

  it("rejects `index:` on a non-state binding (loom.resource-index-non-state)", async () => {
    const d = await diags(
      system(
        `resource ordCache { for: Ordering, kind: cache, use: primarySql, index: [Customer.status] }`,
      ).replace("dataSources: [ordState]", "dataSources: [ordCache]"),
    );
    expect(d.some((x) => x.code === "loom.resource-index-non-state")).toBe(true);
  });

  // One field per storage mapping, on the root and on a part.
  const stored = (index: string, shape = "") => `
    system Shop {
      subdomain Sales {
        context Ordering has handlers {
          valueObject Price { amount: int  currency: string }
          aggregate Tag has crud { name: string }
          aggregate Item has crud {
            sku: string  price: Price  fees: Price[]  labels: string[]  tags: Tag id[]  tag: Tag id
            contains lines: Line[]
            entity Line { n: int  cost: Price }
          }
        }
      }
      api SalesApi has routes(of: Sales)
      storage primarySql { type: postgres }
      resource ordState { for: Ordering, kind: state, use: primarySql, ${shape} index: [${index}] }
      deployable api { platform: node  contexts: [Ordering]  dataSources: [ordState]  serves: SalesApi  port: 3001 }
    }
  `;
  const refused = async (source: string): Promise<string[]> =>
    (await diags(source)).map((d) => {
      expect(d.code).toBe("loom.resource-index-no-column");
      expect(d.origin).toBeDefined();
      return d.message.match(/references '([^']+)'/)![1]!;
    });
  const all = ["Item.sku", "Item.price", "Item.fees", "Item.labels", "Item.tags", "Item.tag"];
  const parts = ["Line.n", "Line.cost"];

  it.each([
    ["relational", "", ["Item.price", "Item.fees", "Item.tags", "Line.cost"]],
    ["embedded", "shape: { Item: embedded },", ["Item.price", ...parts]],
    ["document", "shape: { Item: document },", [...all, ...parts]],
  ])("refuses the fields with no column of their own (%s)", async (_shape, clause, expected) => {
    expect(await refused(stored([...all, ...parts].join(", "), clause))).toEqual(expected);
  });

  it.each([
    ["relational", "", ["Item.price", "Item.fees", "Item.tags", "Line.cost"]],
    ["embedded", "shape: { Item: embedded },", ["Item.price", ...parts]],
  ])("every entry it admits indexes a column the table has (%s)", async (_shape, clause, no) => {
    const admitted = [...all, ...parts].filter((e) => !no.includes(e));
    const sql = sqlOf(await generateSystemFiles(stored(admitted.join(", "), clause)));
    const columns = new Map<string, Set<string>>();
    for (const [, table, body] of sql.matchAll(/CREATE TABLE \S+\."(\w+)" \(\n([\s\S]*?)\n\);/g))
      columns.set(table!, new Set([...body!.matchAll(/^\s+"(\w+)" /gm)].map((m) => m[1]!)));
    const indexes = [...sql.matchAll(/CREATE INDEX "\w+" ON \S+\."(\w+)" \(([^)]*)\)/g)];
    expect(indexes.length).toBeGreaterThanOrEqual(admitted.length);
    for (const [, table, list] of indexes)
      for (const [, column] of list!.matchAll(/"(\w+)"/g))
        expect(columns.get(table!), `${table}.${column}`).toContain(column);
  });

  it("accepts a well-formed single + composite + part index (no diagnostics)", async () => {
    const d = await diags(
      system(
        `resource ordState { for: Ordering, kind: state, use: primarySql, index: [Customer.status, Customer.(status, lastName), Line.sku] }`,
      ),
    );
    expect(d).toEqual([]);
  });
});

const hierarchy = (layout: string, index: string) => `
  system M {
    subdomain D {
      context C has handlers {
        valueObject Size { w: int  h: int }
        aggregate Tag has crud { n: string }
        aggregate Doc has crud { title: string  contains lines: Line[]  entity Line { sku: string } }
        aggregate Rel has crud { size: Size  sizes: Size[]  tags: Tag id[]  words: string[] }
        aggregate Log persistedAs: eventLog {
          note: string
          create(note: string) { emit Noted { log: id, note: note } }
          apply(e: Noted) { note := e.note }
        }
        published event Noted { log: Log id, note: string }
        abstract aggregate Unit { code: string }
        aggregate Truck extends Unit has crud { plate: string }
        aggregate Van extends Unit has crud { seats: int }
        abstract aggregate Ghost { label: string }
      }
    }
    api A has routes(of: D)
    storage pg { type: postgres }
    resource st { for: C, kind: state, use: pg, ${layout} index: [${index}] }
    resource lg { for: C, kind: eventLog, use: pg }
    deployable d { platform: node contexts: [C] dataSources: [st, lg] serves: A port: 4000 }
  }
`;

const indexesOf = async (source: string): Promise<string[]> =>
  [...sqlOf(await generateSystemFiles(source)).matchAll(/CREATE INDEX "(\w+)" ON "c"\."(\w+)"/g)]
    .map((m) => `${m[2]}:${m[1]}`)
    .filter((i) => !i.endsWith("_id_idx"))
    .sort();

describe("resource index: on an aggregate that shares or has no table", () => {
  it("indexes a sharedTable subtype's field on the root's table", async () => {
    const source = hierarchy("", "Truck.plate, Truck.code");
    expect(await indexesOf(source)).toEqual(["unit:unit_code_idx", "unit:unit_plate_idx"]);
  });

  it("indexes an ownTable base's field on every concrete subtype's table", async () => {
    const source = hierarchy("inheritanceUsing: { Unit: ownTable },", "Unit.code");
    expect(await indexesOf(source)).toEqual(["truck:truck_code_idx", "van:van_code_idx"]);
  });

  it.each([
    ["shape: { Doc: document },", "Doc.title"],
    ["shape: { Doc: document },", "Line.sku"],
    ["shape: { Doc: embedded },", "Line.sku"],
    ["", "Log.note"],
    ["inheritanceUsing: { Ghost: ownTable },", "Ghost.label"],
    ["", "Rel.size"],
    ["shape: { Rel: embedded },", "Rel.size"],
    ["", "Rel.sizes"],
    ["", "Rel.tags"],
  ])("refuses an entry no column can carry (%s %s)", async (layout, index) => {
    expect((await diags(hierarchy(layout, index))).map((d) => d.code)).toEqual([
      "loom.resource-index-no-column",
    ]);
  });

  it("accepts the fields that do have a column", async () => {
    expect(await diags(hierarchy("shape: { Doc: embedded },", "Doc.title, Rel.words"))).toEqual([]);
    expect(await diags(hierarchy("shape: { Rel: embedded },", "Rel.tags"))).toEqual([]);
  });
});

describe("loom.index-suggestion", () => {
  it("does not suggest an entry the schema cannot place", async () => {
    const source = hierarchy("", "Rel.words").replace(
      "tags: Tag id[]  words: string[] }",
      "tags: Tag id[]  words: string[] }\n        criterion Tagged(t: Tag id) of Rel = this.tags.contains(t)",
    );
    const { model } = await parseString(source, { validate: false });
    const suggested = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.code === "loom.index-suggestion",
    );
    expect(suggested).toEqual([]);
  });
});
