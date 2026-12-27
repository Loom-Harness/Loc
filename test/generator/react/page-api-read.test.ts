// A page's read through an api operation (`SalesApi.listOrder()`,
// `SalesApi.getOrderById(id: id)`) renders the page the aggregate-shaped read
// of the same operation renders: the same hook, the same bindings.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../../_helpers/index.js";

const system = (route: string, of: string, use = "") =>
  bindUiApis(`
system Shop {
  subdomain Sales {
    context Sales has handlers {
      aggregate Order has crud { status: string }
    }
  }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource orderState { for: Sales, kind: state, use: primary }
  deployable svc { platform: node, contexts: [Sales], dataSources: [orderState], serves: [SalesApi], port: 3000 }
  ui Web {
    page P${route.includes("/:id") ? "(id: Order id)" : ""} {
      route: "${route}"
      ${use}
      body: QueryView { of: ${of}, data: rows => Text { "x" } }
    }
  }
  deployable fe { platform: web, design: shadcn, targets: svc, ui: Web, port: 3001 }
}`);

const page = async (route: string, of: string): Promise<string | undefined> =>
  (await generateSystemFiles(system(route, of))).get("fe/src/pages/p.tsx");

// The aggregate-shaped read is refused on the reference pair (`loom.ui-read-api-shaped`); it is
// still what the api read must render the same as, so the comparator skips the refusal.
const aggregatePage = async (route: string, of: string): Promise<string | undefined> =>
  (
    await generateSystemFilesUnchecked(
      system(route, of),
      "the aggregate-shaped read is the comparator for the api read",
    )
  ).get("fe/src/pages/p.tsx");

describe("a page read through an api operation", () => {
  it("renders the list read as the aggregate-shaped read does", async () => {
    const viaApi = await page("/p", "SalesApi.listOrder()");
    expect(viaApi).toBeDefined();
    expect(viaApi).toBe(await aggregatePage("/p", "SalesApi.Order.all"));
  });

  it("renders the by-id read as the aggregate-shaped read does", async () => {
    const viaApi = await page("/p/:id", "SalesApi.getOrderById(id: id)");
    expect(viaApi).toBeDefined();
    expect(viaApi).toBe(await aggregatePage("/p/:id", "SalesApi.Order.byId(id)"));
  });
});

// A write: the call names its instance, and the page renders what the
// aggregate-shaped `match await` on the route id renders.
const WRITE = (subject: string, route = "/orders/:id", state = "") =>
  bindUiApis(`
  error Failed { reason: string }
  system Shop {
    api SalesApi has routes(of: Sales) { httpStatus Failed -> 422 }
    subdomain Sales {
      context Ordering has handlers {
        aggregate Order {
          code: string
          operation placeOrder(): Order or Failed {
            fail Failed { reason: code }
          }
        }
      }
    }
    storage primarySql { type: postgres }
    resource orderingState { for: Ordering, kind: state, use: primarySql }
    ui Web {
      page OrderDetail${route.includes("/:id") ? "(id: Order id)" : ""} {
        route: "${route}"
        state { message: string = ""${state} }
        action submit() {
          match await ${subject} {
            Order o => { message := o.code }
            Failed f => { message := f.reason }
          }
        }
        body: Stack { Button { "Place", onClick: submit } }
      }
    }
    deployable api { platform: node, contexts: [Ordering], dataSources: [orderingState], serves: SalesApi, port: 3000 }
    deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
  }
`);

describe("a page write through an api operation", () => {
  it("renders the awaited operation as the aggregate-shaped one does", async () => {
    const viaApi = (await generateSystemFiles(WRITE("SalesApi.placeOrder(id: id)"))).get(
      "web/src/pages/order-detail.tsx",
    );
    expect(viaApi).toBeDefined();
    const viaAggregate = (
      await generateSystemFilesUnchecked(
        WRITE("SalesApi.Order.placeOrder()"),
        "the aggregate-shaped call is the comparator for the api call",
      )
    ).get("web/src/pages/order-detail.tsx");
    expect(viaApi).toBe(viaAggregate);
  });

  it("binds the instance the call names, not the page's route id", async () => {
    const files = await generateSystemFiles(
      WRITE("SalesApi.placeOrder(id: chosen)", "/orders", "  chosen: Order id?"),
    );
    const page = files.get("web/src/pages/order-detail.tsx") ?? "";
    // Absence: a page with no route id reads no `useParams`, and the call hands the hook the state field.
    expect(page).not.toContain("useParams");
    expect(page).toContain('mutateAsync({ id: chosenNow.current ?? "", input: {} })');
  });
});

const useSystem = (use: string, text: string) =>
  bindUiApis(`
system Shop {
  subdomain Sales { context Sales has handlers {
    aggregate Order has crud { status: string }
  } }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource orderState { for: Sales, kind: state, use: primary }
  deployable svc { platform: node, contexts: [Sales], dataSources: [orderState], serves: [SalesApi], port: 3000 }
  ui Web {
    page P(id: Order id) {
      route: "/p/:id"
      ${use}
      body: Text { ${text} }
    }
  }
  deployable fe { platform: web, design: shadcn, targets: svc, ui: Web, port: 3001 }
}`);

describe("a page's use handle", () => {
  it("renders the read it names, as the inline read does", async () => {
    const inline = (
      await generateSystemFiles(useSystem("", "SalesApi.getOrderById(id: id).data.status"))
    ).get("fe/src/pages/p.tsx");
    const viaUse = (
      await generateSystemFiles(
        useSystem("use order = SalesApi.getOrderById(id: id)", "order.data.status"),
      )
    ).get("fe/src/pages/p.tsx");
    expect(viaUse).toBeDefined();
    expect(viaUse).toBe(inline);
  });
});
