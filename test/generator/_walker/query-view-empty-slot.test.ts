// An ABSENT `QueryView` slot must render NOTHING.
//
// React's `primitive-query-view` wraps each branch in `{ cond && ( … ) }`, a JS
// EXPRESSION position: `null` renders nothing there, an empty string does not
// parse, and a missing arm must not surface the word "null" as text.  Only
// React on the shadcn pack renders a `QueryView`.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYS = bindUiApis(`
system Shop {
  api SalesApi has routes(of: Sales)
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud {
        customerId: string
        priority: int
      }
    }
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  ui WebApp {
    framework: react
    page OrderList {
      route: "/"
      body: Stack {
        Heading { "Orders" },
        QueryView { of: SalesApi.listOrder(), data: rows => For { each: rows, o => Text { o.customerId } } }
      }
    }
    page OrderDetail(id: Order id) {
      route: "/orders/:id"
      body: QueryView {
        of: SalesApi.getOrderById(id: id),
        single: true,
        data: o => Stack { Heading { "Order" }, Text { o.customerId } }
      }
    }
  }
  deployable api {
    platform: node
    contexts: [Orders]
    dataSources: [ordersState]
    serves: SalesApi
    port: 8080
  }
  deployable web { platform: web design: shadcn targets: api ui: WebApp port: 3004 }
}`);

/** One slotless QueryView per read shape (collection + single), because the
 *  pack template branches on `single` and each branch carries its own slots. */
const SHAPES = [
  ["collection", "src/pages/order-list.tsx"],
  ["single", "src/pages/order-detail.tsx"],
] as const;

describe("QueryView with no loading/error/empty slot", () => {
  for (const [shape, file] of SHAPES) {
    it(`react: each absent slot of a ${shape} read is a JS \`null\``, async () => {
      const files = await generateSystemFiles(SYS);
      const page = [...files].find(([p]) => p.endsWith(file))?.[1];
      expect(page, `${file} emitted`).toBeDefined();
      // `{ order.isLoading && ( ) }` is a syntax error, so the branch keeps a
      // `null` in expression position — and nowhere else, where it is text.
      expect(page).toMatch(/\{ \w+\.isLoading && \(\s*null\s*\) \}/);
      expect(page!.replace(/&& \(\s*null\s*\)/g, "")).not.toMatch(/^\s*null\s*$/m);
    }, 120_000);
  }
});
