import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// The surface a `Table`'s sort and pager controls render through: the sort slot
// and the pager component of the pack's `core_components.ex`, the page state a
// pager starts from, and the gate — a Table asking for no controls emits none.
// The controls themselves are pinned in `heex-table-client-controls.test.ts`.
// ---------------------------------------------------------------------------

const page = (body: string): string => `
system Shop {
  subdomain M {
    context C has handlers {
      valueObject Line { sku: string  name: string }
      aggregate Product is optimisticallyConcurrent { sku: string }
    }
  }
  api ShopApi has routes(of: M)
  ui ShopUi {
    page Listing {
      route: "/listing"
      state { lines: Line[]  pageNum: int = 1 }
      body: ${body}
    }
  }
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
  deployable phoenixApp {
    platform: elixir design: coreComponents, contexts: [C], dataSources: [cState], serves: ShopApi,
    ui: ShopUi, port: 4000
  }
}
`;

const PAGED_SRC = page(
  `Table { Column { "Sku", o => o.sku }, rows: lines, page: pageNum, pageSize: 3 }`,
);

/** A page whose Table asks for NO interactive controls. */
const PLAIN_SRC = page(`Table { Column { "Sku", o => o.sku }, rows: lines }`);

async function liveView(src: string, file: string): Promise<string> {
  const files = await generateSystemFiles(src);
  for (const [p, c] of files) {
    if (p.endsWith(`/${file}`)) return c;
  }
  throw new Error(`${file} not found in: ${[...files.keys()].join(", ")}`);
}

async function coreComponents(src: string): Promise<string> {
  const files = await generateSystemFiles(src);
  for (const [p, c] of files) {
    if (p.endsWith("/core_components.ex")) return c;
  }
  throw new Error("core_components.ex not found");
}

describe("HEEx table controls — the page state", () => {
  it("seeds the 1-based page from the state field's declared init, not the type zero", async () => {
    const live = await liveView(PAGED_SRC, "listing_live.ex");
    expect(live).toContain("|> assign(:page_num, 1)");
    expect(live).not.toContain("|> assign(:page_num, 0)");
  });
});

describe("HEEx table controls — the CoreComponents surface", () => {
  it("declares the sort slot attr and renders a keyboard-focusable header button", async () => {
    const cc = await coreComponents(PAGED_SRC);
    expect(cc).toContain("attr :sort_field, :string");
    // A real <button>, not a <span onClick>: keyboard focus + implicit ARIA role.
    expect(cc).toContain('phx-click="__sort"');
    expect(cc).toContain("phx-value-key={col[:sort_field]}");
    // Screen-reader sort state.
    expect(cc).toContain("aria-sort={sort_aria(col[:sort_field], @sort_key, @sort_dir)}");
    expect(cc).toContain("defp sort_aria(nil, _key, _dir), do: nil");
  });

  it("emits a pager component with disabled ends", async () => {
    const cc = await coreComponents(PAGED_SRC);
    expect(cc).toContain("def pager(assigns) do");
    expect(cc).toContain("disabled={@page <= 1}");
    expect(cc).toContain("disabled={@page >= @total_pages}");
    expect(cc).toContain('phx-click="__page"');
  });
});

describe("HEEx table controls — gated off", () => {
  it("a Table with no control args renders plain, with no handlers or pager", async () => {
    const live = await liveView(PLAIN_SRC, "listing_live.ex");
    expect(live).toContain("<.table ");
    // No control args ⇒ none of the new emission fires.
    expect(live).not.toContain("sort_key={");
    expect(live).not.toContain("sort_field=");
    expect(live).not.toContain("<.pager");
    expect(live).not.toContain("__sort");
    expect(live).not.toContain("__page");
  });
});
