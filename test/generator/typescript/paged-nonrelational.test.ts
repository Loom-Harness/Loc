// A paged read (a criterion run by a paged queryHandler) on a NON-RELATIONAL saving shape (F2-CB-C1).
//
// The route layer derives its contract from `pagedReturn(find.returnType)` and
// emits `repo.<find>(…, page, pageSize, sort, dir)` + `result.items.map(…)`
// regardless of how the aggregate is persisted.  The document / embedded /
// event-sourced repository builders classified only `array` and `optional`
// returns, so a `paged` find fell through to the SINGLE-GET branch: a 1-arg
// method returning `Promise<Agg>` behind a 5-arg paged call site — TS2554 +
// TS2339 in the generated project, with no `loom.*` diagnostic refusing it.
//
// The relational shape has always been right, so it is the contract these
// three have to meet; java's `AccountRepositoryImpl.byOwner` (filter → sort
// allowlist → skip/limit → total) is the cross-backend reference for the
// in-memory half.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SOURCE = (persistence: string) => `
system P {
  subdomain S {
    context C has handlers {
      event Opened { ledger: Ledger id, owner: string }
      aggregate Emb is optimisticallyConcurrent, has crud {
        owner: string
        total: money
        contains lines: Line[]
        entity Line { label: string }
      }
      aggregate Doc is optimisticallyConcurrent, has crud { region: string  total: money }
      aggregate Ledger persistedAs: eventLog {
        owner: string
        create open(owner: string) { emit Opened { ledger: id, owner: owner } }
        apply(e: Opened) { owner := e.owner }
      }
      criterion EmbsByOwner(owner: string) of Emb = this.owner == owner
      criterion DocsInRegion(region: string) of Doc = this.region == region
      criterion LedgersByOwner(owner: string) of Ledger = this.owner == owner
      query ListEmbsByOwner { owner: string }
      queryHandler ListEmbsByOwner(q: ListEmbsByOwner): Emb paged { let r = Emb.all(EmbsByOwner(q.owner))  return r }
      query ListDocsInRegion { region: string }
      queryHandler ListDocsInRegion(q: ListDocsInRegion): Doc paged { let r = Doc.all(DocsInRegion(q.region))  return r }
      query ListLedgersByOwner { owner: string }
      queryHandler ListLedgersByOwner(q: ListLedgersByOwner): Ledger paged { let r = Ledger.all(LedgersByOwner(q.owner))  return r }
    }
  }
  api A has routes(of: S) {
    route GET "/embs/by_owner/{owner}" send C.ListEmbsByOwner
    route GET "/docs/in_region/{region}" send C.ListDocsInRegion
    route GET "/ledgers/by_owner/{owner}" send C.ListLedgersByOwner
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, shape: { Emb: embedded, Doc: document } }
  resource lg { for: C, kind: eventLog, use: pg }
  deployable d {
    platform: node${persistence}
    contexts: [C]
    resources: [st, lg]
    serves: A
    port: 4000
  }
}`;

/** The paged signature tail + return type every caller assumes. */
const sig = (name: string, param: string, agg: string) =>
  `async ${name}(${param}, page: number, pageSize: number, sort: string, dir: string): Promise<{ items: Loaded${agg}[]; page: number; pageSize: number; total: number; totalPages: number }>`;

for (const [label, persistence] of [
  ["drizzle (default)", ""],
  ["mikroorm", " { persistence: mikroorm }"],
] as const) {
  describe(`paged reads on non-relational shapes — ${label}`, () => {
    it("emits a paged repository method the paged route can actually call", async () => {
      const files = await generateSystemFiles(withPlurals(SOURCE(persistence)));
      const get = (n: string) => files.get(`d/c/${n}.repository.ts`)!;

      // Every one of the three shapes carries the paged arity + wrapper.
      expect(get("emb")).toContain(sig("pageByOwner", "owner: string", "Emb"));
      expect(get("doc")).toContain(sig("pageInRegion", "region: string", "Doc"));
      expect(get("ledger")).toContain(sig("pageByOwner", "owner: string", "Ledger"));
      // …and each returns the wrapper, not a bare aggregate.
      for (const n of ["emb", "doc", "ledger"]) {
        expect(get(n)).toContain("return { items, page, pageSize, total, totalPages };");
        // The single-get spelling (`.find(pred)!`) is exactly the defect.
        expect(get(n)).not.toMatch(/return all\.find\(.*\)!;/);
      }

      // The PORT the concrete implements is extracted from those headers, so it
      // moves with them — this is what the route's `repo` variable is typed as.
      const ports = files.get("d/c/repository-ports.ts")!;
      expect(ports).toContain(
        "pageByOwner(owner: string, page: number, pageSize: number, sort: string, dir: string): Promise<{ items: LoadedEmb[]; page: number; pageSize: number; total: number; totalPages: number }>;",
      );
      expect(ports).toContain(
        "pageInRegion(region: string, page: number, pageSize: number, sort: string, dir: string): Promise<{ items: LoadedDoc[]; page: number; pageSize: number; total: number; totalPages: number }>;",
      );

      // The call site the repository has to match, unchanged.
      expect(files.get("d/c/dispatch.ts")!).toContain(
        "await docs.pageInRegion(q.region, page.page, page.pageSize, page.sort, page.dir)",
      );
    });

    it("pages the BLOB shapes in memory over the `?sort=` whitelist", async () => {
      const doc = (await generateSystemFiles(withPlurals(SOURCE(persistence)))).get(
        "d/c/doc.repository.ts",
      )!;
      // Filter → sort allowlist (unknown key falls back to `id`) → slice →
      // total over the MATCHED set, not the page.
      expect(doc).toContain("const matched = all.filter((x) => x.region === region);");
      expect(doc).toContain('const compareBy = comparators[sort] ?? comparators["id"]!;');
      expect(doc).toContain("const total = matched.length;");
      expect(doc).toContain(
        "const items = [...matched].sort(compare).slice(offset, offset + pageSize);",
      );
      // The comparator table is the whitelist: `id` + declared scalars, with
      // money ordered numerically rather than as text.
      expect(doc).toContain("keyB == null ? -1 : Number(keyA) - Number(keyB))(a.total, b.total)");
      expect(doc).not.toContain('"lines":');
    });
  });
}

describe("paged reads on an EMBEDDED shape page in SQL (drizzle)", () => {
  it("counts, orders by the whitelisted column, and limits/offsets", async () => {
    const emb = (await generateSystemFiles(withPlurals(SOURCE("")))).get("d/c/emb.repository.ts")!;
    // The embedded root keeps real columns, so the page is SQL — the same shape
    // the relational builder emits, not the in-memory fallback.
    expect(emb).toContain(
      "const countRows = await this.#query((conn) => conn.select({ value: count() }).from(schema.embs).where(embsByOwnerCriterion(owner)));",
    );
    expect(emb).toContain('const orderBy = dir === "desc" ? desc(sortColumn) : asc(sortColumn);');
    expect(emb).toContain(
      ".orderBy(orderBy, asc(schema.embs.id)).limit(pageSize).offset(offset));",
    );
    // …and the drizzle helpers + column type it names are imported.
    expect(emb).toContain('import type { AnyPgColumn } from "drizzle-orm/pg-core";');
    expect(emb).toContain(
      'import {\n  and,\n  asc,\n  count,\n  desc,\n  eq,\n  getTableColumns,\n  inArray,\n  sql,\n  type SQL,\n} from "drizzle-orm";',
    );
  });
});
