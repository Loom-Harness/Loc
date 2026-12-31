// Generator coverage for paged repository reads (payload-transport-layer.md,
// P3b emission, slice 1 — TS/Hono).  A `find all(): <Agg> paged` (and the
// `findAllBy<Criterion>` a paged queryHandler's `Repo.run` reads) emits a
// repository method that runs a `count()` + `limit`/`offset` page query and
// returns the `{ items, page, pageSize, total, totalPages }` envelope, plus a
// route with auto-injected `page`/`pageSize` query controls and a named
// `<Agg>Paged` response DTO.  The generated project compiles under
// `LOOM_TS_BUILD`; these unit tests pin the emitted shape.

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
  context Inventory {
    aggregate Warehouse { code: string  region: string }
    criterion InRegion(region: string) of Warehouse = this.region == region
    query ListInRegion { region: string }
    queryHandler ListInRegion(q: ListInRegion): Warehouse paged {
      let r = Warehouse.all(InRegion(q.region))
      return r
    }
  }
`;

describe("typescript generator — paged reads (P3b)", () => {
  it("emits a paged repository method: count + limit/offset + wrapped return", async () => {
    const repo = nodeFile(
      await generateBackendFiles(withPlurals(SRC), "node"),
      "db/repositories/warehouse-repository.ts",
    )!;

    // Signature gains page/pageSize + sort/dir and returns the pagination envelope.
    expect(repo).toMatch(
      /async all\(page: number, pageSize: number, sort: string, dir: string\): Promise<\{ items: LoadedWarehouse\[\]; page: number; pageSize: number; total: number; totalPages: number \}>/,
    );
    // Server-side sort (M-T2.6): whitelist map + orderBy on the page query.
    expect(repo).toContain(
      'const sortColumns: Record<string, AnyPgColumn | SQL> = { "id": schema.warehouses.id, "code": sql`${schema.warehouses.code} collate "C"`, "region": sql`${schema.warehouses.region} collate "C"` };',
    );
    // `Object.hasOwn`, never a bare index — the lookup key is caller-supplied,
    // so a plain index reaches the prototype chain (see the route-side comment
    // in the sibling test).  Defence for every caller that is not the route.
    expect(repo).toContain(
      "const sortColumn = Object.hasOwn(sortColumns, sort) ? sortColumns[sort]! : schema.warehouses.id;",
    );
    expect(repo).toContain('const orderBy = dir === "desc" ? desc(sortColumn) : asc(sortColumn);');
    // count() for the total, with the same where-clause as the page query.
    expect(repo).toContain(
      "const countRows = await conn.select({ value: count() }).from(schema.warehouses)",
    );
    expect(repo).toContain("const total = Number(countRows[0]?.value ?? 0);");
    expect(repo).toContain("const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;");
    // 1-based page → offset, limit/offset on the page query.
    expect(repo).toContain("const offset = (page - 1) * pageSize;");
    expect(repo).toMatch(
      /\.from\(schema\.warehouses\)\.orderBy\(orderBy, asc\(schema\.warehouses\.id\)\)\.limit\(pageSize\)\.offset\(offset\)/,
    );
    expect(repo).toMatch(/return \{ items, page, pageSize, total, totalPages \};/);
    // count is pulled into the drizzle-orm import.
    expect(repo).toMatch(/import \{[^}]*\bcount\b[^}]*\} from "drizzle-orm";/);
  });

  it("threads the criterion into both the count and the page query", async () => {
    const repo = nodeFile(
      await generateBackendFiles(withPlurals(SRC), "node"),
      "db/repositories/warehouse-repository.ts",
    )!;
    expect(repo).toContain(
      "const inRegionCriterion = (region: string) => eq(schema.warehouses.region, region);",
    );
    expect(repo).toMatch(/async pageInRegion\(region: string, page: number, pageSize: number/);
    // count + page query both constrained by the region predicate.
    expect(repo).toContain(
      "select({ value: count() }).from(schema.warehouses).where(inRegionCriterion(region))",
    );
    expect(repo).toMatch(
      /\.where\(inRegionCriterion\(region\)\)\.orderBy\(orderBy, asc\(schema\.\w+\.id\)\)\.limit\(pageSize\)\.offset\(offset\)/,
    );
  });

  it("emits a named <Agg>Paged response DTO + page/pageSize query + serializer mapping", async () => {
    const all = await generateBackendFiles(withPlurals(SRC), "node");
    const routes = nodeFile(all, "http/warehouse.schemas.ts")!;
    const api = [...all].find(([k]) => k.endsWith("-api/routes.ts"))![1];

    // Named paged DTO wrapping the response items.
    expect(routes).toContain(
      'export const WarehousePaged = z.object({ items: z.array(WarehouseResponse), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() }).openapi("WarehousePaged");',
    );
    // Query schema gains 1-based page + pageSize with defaults 1 / 20, plus the
    // server-side sort controls (M-T2.6).  `sort` is a DECLARED enum of the
    // whitelist the repository's `sortColumns` map is built from, plus the
    // empty string the scaffold list's initial (unsorted) state sends — so the
    // published contract names the accepted keys, and an out-of-whitelist key
    // is refused at the boundary instead of silently re-ordered by `id`.
    //
    // It was a bare `z.string()` on the reasoning that the repository
    // whitelisted the column anyway; it did not.  `sortColumns[sort] ?? id` is
    // a BARE INDEX into an object literal, so it reached `Object.prototype`
    // (`??` guards null/undefined, and an inherited member is neither):
    // `?sort=__proto__` threw at query-build time — an uncaught 500 from a
    // spec-conformant query string.
    expect(api).toContain("page: z.coerce.number().int().min(1).max(1000000).default(1),");
    expect(api).toContain("pageSize: z.coerce.number().int().min(1).max(500).default(20),");
    expect(api).toContain('sort: z.enum(["id", "code", "region", ""]).default("id"),');
    expect(api).toContain('dir: z.enum(["asc", "desc", ""]).default("asc")');
    // Handler passes the controls through and maps page items through the serializer.
    const dispatch = [...all].find(([p]) => p.endsWith("/dispatch.ts"))![1];
    expect(api).toContain("await pageListWarehouses(work, query, queryParams);");
    expect(dispatch).toContain(
      "await warehouses.all(page.page, page.pageSize, page.sort, page.dir);",
    );
    // The paged read declares the named carrier its derived route registers.
    expect(api).toContain(
      '200: { description: "OK", content: { "application/json": { schema: WarehousePaged } } }',
    );
    expect(dispatch).toContain("wirePage(result, (item) => warehouseWire(item))");
  });
});
