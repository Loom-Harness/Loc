// M-T1.1 — client-side paginated Table on React.
//
// A `Table` carrying a `page:` page-state ref (a 1-based int) plus a
// `pageSize:` int literal slices its rows to the active window and appends a
// Prev / "Page N of M" / Next pager below itself.  A Table without `page:` is
// unaffected (the seam is opt-in and byte-identical when absent).

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

// A handler the author declares as `T[]` answers every row, which the Table pages
// client-side.
const SCAFFOLD = `
  subdomain Sales {
    context Orders has handlers {
      aggregate Customer is optimisticallyConcurrent { name: string }
      criterion Named of Customer = this.name != ""
      query NamedCustomers { }
      queryHandler NamedCustomers(q: NamedCustomers): CustomerResponse[] { let r = Customer.all(Named)  return r }
    }
  }
  api SalesApi has routes(of: Sales) { route GET "/customers/named" send Orders.NamedCustomers }
  storage pg { type: postgres }
`;

async function genPage(body: string, state = `state { pageNum: int = 1 }`) {
  const files = await generateSystemFiles(
    bindUiApis(`
    system S {
      ${SCAFFOLD}
      ui WebApp {
        page X {
          route: "/x"
          ${state}
          body: ${body}
        }
      }
      storage loomDb { type: postgres }
      resource ordersState { for: Orders, kind: state, use: loomDb }
      deployable api { platform: node, contexts: [Orders], resources: [ordersState], serves: SalesApi, port: 3000 }
      deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
    }
  `),
  );
  return files.get("web/src/pages/x.tsx")!;
}

describe("Table client-side pagination (React)", () => {
  it("a paged Table slices rows to the page window + emits a pager", async () => {
    const content = await genPage(
      `QueryView { of: SalesApi.namedCustomers(), data: rows => Table {
        Column { "Name", o => o.name },
        rows: rows, page: pageNum, pageSize: 25 } }`,
    );
    // The rows are sliced to the active page's window.
    expect(content).toContain(".slice((pageNum - 1) * 25, pageNum * 25)");
    // A pager control below the table, wired to the page state.
    expect(content).toContain('data-testid="pager"');
    expect(content).toContain("disabled={ pageNum <= 1 }");
    expect(content).toContain("onClick={() => { setPageNum(pageNum - 1); }}");
    expect(content).toContain("onClick={() => { setPageNum(pageNum + 1); }}");
    // "Page N of M" label + last-page disable off the total row count.
    // The counter is ONE ICU chrome message (`chrome.pageOf`) rather than a
    // hand-assembled sentence — this fixture now carries translatable text (its
    // `Column` headers), so the i18n-on spelling is what it emits.
    expect(content).toContain(
      `t("chrome.pageOf", "Page {page} of {pages}", { page: pageNum, pages: Math.max(1, Math.ceil(`,
    );
    expect(content).toContain(
      "disabled={ pageNum >= Math.max(1, Math.ceil(((namedCustomers.data) ?? []).length / 25)) }",
    );
    // The page state is declared via useState<number>.
    expect(content).toMatch(/const \[pageNum, setPageNum\] = useState<number>\(1\)/);
  });

  it("pageSize defaults to 10 when omitted", async () => {
    const content = await genPage(
      `QueryView { of: SalesApi.namedCustomers(), data: rows => Table {
        Column { "Name", o => o.name },
        rows: rows, page: pageNum } }`,
    );
    expect(content).toContain(".slice((pageNum - 1) * 10, pageNum * 10)");
  });

  it("sort + pagination compose — the window slices the sorted rows", async () => {
    const content = await genPage(
      `QueryView { of: SalesApi.namedCustomers(), data: rows => Table {
        Column { "Name", o => o.name, sortable: true },
        rows: rows, sortKey: sortKey, sortDir: sortDir, page: pageNum, pageSize: 10 } }`,
      `state { sortKey: string = ""  sortDir: string = "asc"  pageNum: int = 1 }`,
    );
    // The slice wraps the sort chain (sort first, then window).
    expect(content).toMatch(/\.sort\(\(a, b\) =>.*\}\)\)\.slice\(\(pageNum - 1\) \* 10/s);
  });

  it("a Table without page: is unaffected (no slice, no pager)", async () => {
    const content = await genPage(
      `QueryView { of: SalesApi.namedCustomers(), data: rows => Table {
        Column { "Name", o => o.name },
        rows: rows } }`,
      `state { }`,
    );
    expect(content).not.toContain(".slice(");
    expect(content).not.toContain('data-testid="pager"');
  });
});
