// M-T1.1 — client-side filterable Table on React (slice 7).
//
// A `Table` carrying a `filter:` page-state ref renders a search box above the
// table and narrows the bound rows by a case-insensitive substring match over
// every row value.  A Table without the `filter:` arg is unaffected (the seam
// is opt-in and byte-identical when absent).

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SCAFFOLD = `
  subdomain Sales {
    context Orders has handlers {
      aggregate Customer is optimisticallyConcurrent { name: string  tier: int }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
`;

async function genPage(body: string, state = `state { q: string = "" }`) {
  const files = await generateSystemFiles(
    bindUiApis(`
    system S {
      ${SCAFFOLD}
      ui WebApp {
        framework: react
        page X { route: "/x"  ${state}  body: ${body} }
      }
      storage loomDb { type: postgres }
      resource ordersState { for: Orders, kind: state, use: loomDb }
      deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
      deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
    }
  `),
  );
  return files;
}

describe("Table client-side filter (React)", () => {
  it("a `filter:` ref emits a controlled search box + an inline .filter()", async () => {
    const files = await genPage(
      `QueryView { of: SalesApi.Customer.all, paged: true, data: rows => Table {
        Column { "Name", o => o.name },
        rows: rows.items, filter: q } }`,
    );
    const content = files.get("web/src/pages/x.tsx")!;
    // Controlled search input bound to the `q` state field.
    expect(content).toContain(
      `<input type="search" placeholder={t("chrome.tableFilterPlaceholder", "Filter…")} aria-label={t("chrome.tableFilterAria", "Filter table")} value={q} onChange={(e) => setQ(e.target.value)}`,
    );
    expect(content).toContain('data-testid="table-filter"');
    // The search box + table are two roots in the QueryView's `{cond && (…)}`
    // slot, so the multi-root output is wrapped in a JSX fragment (illegal
    // adjacent JSX otherwise — TS2657).
    expect(content).toContain('<><input type="search"');
    expect(content).toMatch(/<\/Table><\/div>\s*<\/>/);
    // Rows wrapped in an inline case-insensitive substring filter.
    expect(content).toContain("((customer.data.items) ?? []).filter((r) =>");
    expect(content).toContain("Object.values(r as Record<string, unknown>)");
    expect(content).toContain("String(v).toLowerCase().includes(needle)");
    // React inlines the filter — no shared helper file is emitted.
    expect(files.has("web/src/lib/table-sort.ts")).toBe(false);
  });

  it("filter, sort and pagination compose: filter → sort → slice, pager counts the filtered set", async () => {
    const files = await genPage(
      `QueryView { of: SalesApi.Customer.all, data: rows => Table {
        Column { "Name", o => o.name, sortable: true },
        rows: rows, filter: q, sortKey: sortKey, sortDir: sortDir, page: pageNum, pageSize: 10 } }`,
      `state { q: string = ""  sortKey: string = ""  sortDir: string = "asc"  pageNum: int = 1 }`,
    );
    const content = files.get("web/src/pages/x.tsx")!;
    // The rows chain nests filter INSIDE sort INSIDE slice.
    expect(content).toMatch(/\[\.\.\.\(\(\(customer\.data\.items\) \?\? \[\]\)\.filter\(\(r\) =>/);
    expect(content).toContain(".sort((a, b) =>");
    expect(content).toContain(".slice((pageNum - 1) * 10, pageNum * 10)");
    // The pager total derives from the post-filter (pre-slice) length — no
    // redundant `?? []` guard on the already-non-null filtered array.
    expect(content).toContain("Math.ceil((");
    expect(content).not.toMatch(/\)\.filter\([^)]*\}\)\) \?\? \[\]\)\.length/);
  });

  it("a Table without `filter:` is unaffected (no search box, no .filter chain)", async () => {
    const files = await genPage(
      `QueryView { of: SalesApi.Customer.all, paged: true, data: rows => Table {
        Column { "Name", o => o.name },
        rows: rows.items } }`,
      `state { }`,
    );
    const content = files.get("web/src/pages/x.tsx")!;
    expect(content).not.toContain('data-testid="table-filter"');
    expect(content).not.toContain(".filter((r) =>");
  });
});
