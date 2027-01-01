// A single-result repository read (`Repo.findBy(<key>: v)`, a `T?` key
// lookup) hydrates the row it already selected instead of re-fetching it via
// `findById(rootRows[0].id)` — dropping a redundant root round-trip on every
// single-row read.  Mirrors the array/paged branches, which already hydrate
// straight from `rootRows`.

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";

const SRC = `
  context Inventory {
    aggregate Warehouse {
      code: string
      region: string
      unique (code)
      contains bays: Bay[]
      entity Bay { label: string }
    }
    aggregate Sku { name: string  unique (name) }
    query GetWarehouse { code: string }
    queryHandler GetWarehouse(q: GetWarehouse): Warehouse {
      if let x = Warehouse.findBy(code: q.code) { return x } else { notFound "not_found" }
    }
    query GetSku { name: string }
    queryHandler GetSku(q: GetSku): Sku {
      if let x = Sku.findBy(name: q.name) { return x } else { notFound "not_found" }
    }
  }
`;

/** The body of `async <name>(` up to the next method. */
function method(src: string, name: string): string {
  const start = src.indexOf(`async ${name}(`);
  expect(start, `method ${name}`).toBeGreaterThanOrEqual(0);
  const end = src.indexOf("\n  async ", start + 1);
  return src.slice(start, end < 0 ? undefined : end);
}

describe("typescript generator — single-result read hydrates in place", () => {
  it("does NOT re-fetch via findById; hydrates from the selected row", async () => {
    const files = await generateBackendFiles(SRC, "node");

    const warehouses = method(files.get("inventory/warehouse.repository.ts")!, "findByCode");
    // The redundant re-fetch is gone.
    expect(warehouses).not.toContain("await this.findById(");
    // The row in hand is hydrated directly, and its containment is bulk-loaded
    // off the same rows (mirroring the array branch).
    expect(warehouses).toContain("const warehouseIds = warehouseRows.map((row) => row.id);");
    expect(warehouses).toMatch(
      /const result = asLoaded<LoadedWarehouse>\(this\.#work, asRead\(this\.#work, "Inventory\.Warehouse", warehouseFromRow\(warehouseRows\[0\]!, \{ bays: /,
    );
    expect(warehouses).toContain('find: "findByCode", rows: 1');

    // A child-less aggregate becomes a single query (no `skuIds` / bulk-load).
    const skus = method(files.get("inventory/sku.repository.ts")!, "findByName");
    expect(skus).not.toContain("await this.findById(");
    expect(skus).toMatch(
      /const result = asLoaded<LoadedSku>\(this\.#work, skuFromRow\(skuRows\[0\]!\)\)/,
    );
    expect(skus).not.toContain("const skuIds");
  });
});
