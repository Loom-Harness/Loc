// A page read on Phoenix LiveView calls the function the page NAMED.
//
// It did not.  `renderQueryLoadBlock` derived the context function from the
// read's SHAPE alone — list-shaped ⇒ `list_<agg>s`, single-shaped ⇒ `get_<agg>`
// — and never consulted the `of:` call's operation.  Every FILTERED read on this
// backend therefore loaded the unfiltered table, silently:
//
//   | page body                          | react                        | phoenix (was)        |
//   | `of: Item.findAllByLiveItems()`    | `useFindAllByLiveItemsItem()` | `list_items()`       |
//   | `of: Item.findAllByItemsByState(Live)` | `useFindAllByItemsByStateItem(…)` | `list_items(:Live)` |
//
// The second row is not merely wrong data: `list_items/4` is
// `(page \\ 1, page_size \\ 20, sort \\ "id", dir \\ "asc")`, so the FILTER VALUE
// arrived as the page number.
//
// So these tests assert the CALLED FUNCTION, per read shape, against the
// `defdelegate` the context module actually emits (`vanilla/context-emit.ts`) —
// which is why each one also pins the delegate it is calling.  A test that only
// checked "the emitted page mentions the find" would pass against a page that
// mentions it in a comment.
//
// The last two pin the refusal: a read that resolves to NO declaration is
// rejected by `loom.ui-read-unresolved`, and the emitter — reached only by a
// caller that skipped validation — refuses it too rather than falling back to the
// list it used to substitute.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFilesUnchecked } from "../../_helpers/index.js";
import { parseString } from "../../_helpers/parse.js";

describe("a page read that names nothing is refused, not substituted", () => {
  // `findAllByLiveItems` exists only where `pagedHandler` synthesized it.
  // Without that macro the criterion is declared but no find is — the exact
  // shape the audit hit, and the one that used to render the whole table.
  const UNDECLARED = `
system HeexUnresolved {
  subdomain Core {
    context Shop has handlers {
      enum St { Draft, Live }
      aggregate Item is optimisticallyConcurrent {
        name: string
        st: St
        derived display: string = name
      }
      criterion LiveItems of Item = st == Live
    }
  }
  ui WebApp {
    page OnlyLive {
      route: "/only-live"
      title: "OnlyLive"
      body: QueryView {
        of: Item.findAllByLiveItems(),
        data: rows => Stack { For { each: rows, i => Text { i.name } } }
      }
    }
  }
  storage primary { type: postgres }
  resource s { for: Shop, kind: state, use: primary }
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Shop]
    dataSources: [s]
    ui: WebApp
    port: 4000
    serves: none
}
}
`;

  it("raises `loom.ui-read-unresolved`, naming what the aggregate does expose", async () => {
    const { model } = await parseString(UNDECLARED, { validate: false });
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.code === "loom.ui-read-unresolved",
    );
    expect(diags).toHaveLength(1);
    expect(diags[0]!.severity).toBe("error");
    expect(diags[0]!.message).toContain("Item.findAllByLiveItems");
    expect(diags[0]!.message).toContain("'Item' exposes: all, byId.");
  });

  it("the emitter refuses the read rather than loading the unfiltered list", async () => {
    const files = await generateSystemFilesUnchecked(
      UNDECLARED,
      "the model is exactly the one loom.ui-read-unresolved rejects; this pins the emitter backstop",
    );
    const page = files.get("api/lib/api_web/live/only_live_live.ex")!;
    expect(page).not.toContain("list_items");
    expect(page).toContain("read refused");
    expect(page).toContain("socket = assign(socket, :items, :error)");
  });
});
