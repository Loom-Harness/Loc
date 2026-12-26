import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// CLIENT-side `Table` controls on HEEx.
//
// A `Table` over a plain array binds the WHOLE list, not a server window.  React
// sorts it, filters it and slices it in the browser; HEEx does the same in the
// template.  The rows here are page state.
//
// What this file pins, on the SAME model as the react deployable beside it:
//
//   1. the ROWS expression is filtered → sorted → sliced, in that order;
//   2. the whitelist carries `{wire key, struct field}` pairs, so no atom is
//      built from the `phx-value-key` payload;
//   3. the pager counts the FILTERED rows, not the sliced page;
//   4. the handlers write the assigns and nothing else;
//   5. the `DataTable` module is emitted exactly when a client control needs
//      it — and not otherwise.
// ---------------------------------------------------------------------------

/** One page in a ui of its own per frontend: a react deployable serves the same
 *  page so the two can be compared on one model — the expectation comes from
 *  outside the emitter under test. */
const system = (state: string, table: string): string => {
  const ui = (name: string): string => `ui ${name} {
    page Listing {
      route: "/listing"
      state { lines: Line[]  ${state} }
      body: ${table}
    }
  }`;
  return `
system Sales {
  subdomain M {
    context C has handlers {
      valueObject Line { code: string  total: money }
      aggregate Order is optimisticallyConcurrent { code: string }
    }
  }
  api SalesApi has routes(of: M)
  ${ui("SalesUi")}
  ${ui("SalesWeb")}
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
  deployable phoenixApp {
    platform: elixir design: coreComponents, contexts: [C], dataSources: [cState], serves: SalesApi,
    ui: SalesUi, port: 4000
  }
  deployable web {
    platform: web design: shadcn, targets: phoenixApp, ui: SalesWeb, port: 3000
  }
}
`;
};

const COLUMNS = `Column { "Code", o => o.code, sortable: true }, Column { "Total", o => o.total, sortable: true }`;

/** Client sort + pager. */
const CLIENT_SRC = system(
  `sortKey: string = ""  sortDir: string = "asc"  pageNum: int = 1`,
  `Table { ${COLUMNS}, rows: lines, sortKey: sortKey, sortDir: sortDir, page: pageNum, pageSize: 10 }`,
);

/** `Table { filter: q }` alone. */
const FILTER_SRC = system(`q: string = ""`, `Table { ${COLUMNS}, rows: lines, filter: q }`);

/** All three controls on one table. */
const ALL_SRC = system(
  `q: string = ""  sortKey: string = ""  sortDir: string = "asc"  pageNum: int = 1`,
  `Table { ${COLUMNS}, rows: lines, filter: q, sortKey: sortKey, sortDir: sortDir, page: pageNum, pageSize: 10 }`,
);

/** A table with no control. */
const PLAIN_SRC = system("", `Table { ${COLUMNS}, rows: lines }`);

async function files(src: string): Promise<Map<string, string>> {
  return await generateSystemFiles(src);
}

async function one(src: string, suffix: string): Promise<string> {
  for (const [p, c] of await files(src)) if (p.endsWith(suffix)) return c;
  throw new Error(`${suffix} not found`);
}

async function maybe(src: string, suffix: string): Promise<string | undefined> {
  for (const [p, c] of await files(src)) if (p.endsWith(suffix)) return c;
  return undefined;
}

describe("HEEx client table controls — the rows expression", () => {
  it("sorts and slices the bound rows in the template", async () => {
    const live = await one(CLIENT_SRC, "/listing_live.ex");
    // Slice OUTSIDE sort: sorting the page window instead of the list would
    // order ten arbitrary rows and call it a sorted table.
    expect(live).toContain(
      "rows={PhoenixAppWeb.Components.DataTable.page_rows(" +
        "PhoenixAppWeb.Components.DataTable.sort_rows(@lines, @sort_key, @sort_dir, ",
    );
    expect(live).toContain("), @page_num, 10)}");
  });

  it("passes a {wire key, struct field} whitelist, never the raw event key", async () => {
    const live = await one(CLIENT_SRC, "/listing_live.ex");
    expect(live).toContain('@sort_dir, [{"code", :code}, {"total", :total}]');
    // The sort key arrives as `phx-value-key` from the browser.  Turning it
    // into an atom at runtime is an unbounded atom-table leak from an
    // unauthenticated event; the emitter's whitelist is what prevents it.
    const loomTable = await one(CLIENT_SRC, "/data_table.ex");
    expect(loomTable).not.toContain("String.to_atom");
    expect(loomTable).not.toContain("String.to_existing_atom");
    expect(loomTable).toContain("List.keyfind(fields, to_string(key), 0)");
  });

  it("renders the pager over the WHOLE list, not the sliced page", async () => {
    const live = await one(CLIENT_SRC, "/listing_live.ex");
    expect(live).toContain(
      "<.pager page={@page_num} total_pages={PhoenixAppWeb.Components.DataTable.total_pages(@lines, 10)} />",
    );
  });

  it("sorts every column the react target sorts, on the same model", async () => {
    // The expectation comes from the OTHER frontend's emitted source, not from
    // the HEEx emitter: every field react's sortable header names
    // must appear in the Elixir whitelist.
    const reactFields = new Set<string>();
    for (const [p, c] of await files(CLIENT_SRC)) {
      if (!p.endsWith(".tsx")) continue;
      // The react header's own sort binding: `onClick={… setSortKey("code") …}`.
      for (const m of c.matchAll(/setSortKey\("(\w+)"\)/g)) reactFields.add(m[1]!);
    }
    expect([...reactFields].sort()).toEqual(["code", "total"]);
    const live = await one(CLIENT_SRC, "/listing_live.ex");
    for (const f of reactFields) expect(live).toContain(`{"${f}", `);
  });

  it("pages with the SAME window size react slices with", async () => {
    let reactPageSize = "";
    for (const [p, c] of await files(CLIENT_SRC)) {
      if (!p.endsWith(".tsx")) continue;
      const m = /\.slice\(\(pageNum - 1\) \* (\d+), pageNum \* \d+\)/.exec(c);
      if (m) reactPageSize = m[1]!;
    }
    expect(reactPageSize).toBe("10");
    const live = await one(CLIENT_SRC, "/listing_live.ex");
    expect(live).toContain(`, @page_num, ${reactPageSize})}`);
  });
});

describe("HEEx client table controls — the handlers", () => {
  it("writes the assigns", async () => {
    const live = await one(CLIENT_SRC, "/listing_live.ex");
    expect(live).toContain('def handle_event("__sort", %{"key" => key}, socket) do');
    expect(live).toContain('def handle_event("__page", %{"page" => page}, socket) do');
    const clauses = live.slice(live.indexOf('"__sort"'));
    expect(clauses).toContain("|> assign(:sort_key, key)");
    expect(clauses).toContain("assign(socket, :page_num, page)");
    // No reload in either clause — the template re-derives the window.
    expect(clauses).not.toContain("list_");
  });

  it("still clamps a crafted page payload", async () => {
    const live = await one(CLIENT_SRC, "/listing_live.ex");
    expect(live).toContain("case Integer.parse(to_string(page)) do");
    expect(live).toContain("{number, _} when number > 0 -> number");
  });
});

describe("HEEx `Table { filter: … }`", () => {
  it("renders a bound search box above the table", async () => {
    const live = await one(FILTER_SRC, "/listing_live.ex");
    expect(live).toContain(
      '<.input type="search" name="q" value={@q} placeholder={pgettext("chrome.tableFilterPlaceholder", "Filter…")} ' +
        'aria-label={pgettext("chrome.tableFilterAria", "Filter table")} phx-change="update_q" data-testid="table-filter" />',
    );
    // …with the write-back clause the box needs to be anything but decorative.
    expect(live).toContain('def handle_event("update_q", %{"q" => value}, socket) do');
    expect(live).toContain("{:noreply, assign(socket, :q, value)}");
  });

  it("filters the rows the table renders", async () => {
    const live = await one(FILTER_SRC, "/listing_live.ex");
    expect(live).toContain("rows={PhoenixAppWeb.Components.DataTable.filter_rows(@lines, @q)}");
  });

  it("filters inside the sort and the slice, and pages over the filtered rows", async () => {
    const live = await one(ALL_SRC, "/listing_live.ex");
    const filtered = "PhoenixAppWeb.Components.DataTable.filter_rows(@lines, @q)";
    expect(live).toContain(
      "rows={PhoenixAppWeb.Components.DataTable.page_rows(" +
        `PhoenixAppWeb.Components.DataTable.sort_rows(${filtered}, `,
    );
    expect(live).toContain(
      `total_pages={PhoenixAppWeb.Components.DataTable.total_pages(${filtered}, 10)}`,
    );
  });

  it("uses the same testid the react seam does, so one selector drives both", async () => {
    const reactFilterBoxes = [...(await files(FILTER_SRC))].filter(
      ([p, c]) => p.endsWith(".tsx") && c.includes('data-testid="table-filter"'),
    );
    // Vacuity guard: the claim is only worth anything if react really emits it.
    expect(reactFilterBoxes.length).toBeGreaterThan(0);
    const live = await one(FILTER_SRC, "/listing_live.ex");
    expect(live).toContain('data-testid="table-filter"');
  });
});

describe("HEEx client table controls — the DataTable module", () => {
  it("is emitted once, and only when a client control uses it", async () => {
    const client = await maybe(CLIENT_SRC, "/data_table.ex");
    expect(client).toBeDefined();
    // A table with no control needs none of it.
    const plain = await maybe(PLAIN_SRC, "/data_table.ex");
    expect(plain).toBeUndefined();
  });

  it("compares decimals and datetimes by value, not by struct term order", async () => {
    const loomTable = await one(CLIENT_SRC, "/data_table.ex");
    // Erlang term order on a %Decimal{} compares `coef` before `exp`, so
    // 1.5 (coef 15) sorts above 2 (coef 2); on a %DateTime{} it compares
    // `:calendar`, then `:day`, before `:year`.  Both are silently wrong
    // orderings a compile gate cannot see.
    expect(loomTable).toContain("defp sort_key(%Decimal{} = v), do: Decimal.to_float(v)");
    expect(loomTable).toContain("defp sort_key(%DateTime{} = v), do: DateTime.to_iso8601(v)");
    // …and a nil cell must not raise mid-render.
    expect(loomTable).toContain("defp sort_key(nil), do: nil");
    expect(loomTable).toContain('defp text(nil), do: ""');
  });

  it("leaves the rows alone on an unknown sort key or a non-list", async () => {
    const loomTable = await one(CLIENT_SRC, "/data_table.ex");
    expect(loomTable).toContain("def sort_rows(rows, _key, _dir, _fields), do: rows");
    expect(loomTable).toContain("def filter_rows(rows, _query), do: rows");
    expect(loomTable).toContain("def page_rows(rows, _page, _size), do: rows");
    expect(loomTable).toContain("def total_pages(_rows, _size), do: 1");
  });
});
