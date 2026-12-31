// `ui Web has pages(of: [SalesApi])`: the pages a ui builds from the apis it
// calls.  Each aggregate the api routes gets List / New / Detail, read through
// the api's operations, and `home` writes the landing page.
//
// What this proves: which pages it writes, that the expansion prints as api calls
// and re-parses to the same output, and that a frozen ui refuses it.  What the
// pages do is the behavioural ui fixtures' to prove.

import { describe, expect, it } from "vitest";
import { unfoldMacro } from "../../src/api/refactor.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import type { Ui } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles, parseString } from "../_helpers/index.js";

const system = (ui: string, design = "shadcn") =>
  bindUiApis(`
system Shop {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order has crud {
        code: string
        total: int
        operation ship(carrier: string) { }
      }
      aggregate Note has crud { text: string }
    }
  }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource orderState { for: Ordering, kind: state, use: primary }
  deployable svc { platform: node, contexts: [Ordering], resources: [orderState], serves: [SalesApi], port: 3000 }
  ${ui}
  deployable fe { platform: web, design: ${design}, targets: svc, ui: Web, port: 3001 }
}
language Domain { term Order { plural: Orders } term Note { plural: Notes } }
`);

const PAGES = "ui Web has pages(of: [SalesApi]), home { framework: react }";

const pagesOf = (files: Map<string, string>): Map<string, string> =>
  new Map([...files].filter(([path]) => path.startsWith("fe/src/pages/")));

/** The model with a workflow a request starts, and one only an event does. */
const withWorkflows = (src: string): string =>
  src.replace(
    "      aggregate Note has crud",
    `      event Placed { order: Order id }
      event Shipped { order: Order id }
      workflow Restock {
        create(order: Order id) { emit Placed { order: order } }
      }
      workflow Fulfil {
        orderId: Order id
        create(p: Placed) by p.order { emit Shipped { order: p.order } }
      }
      aggregate Note has crud`,
  );

const pageNames = (ui: Ui): string[] =>
  ui.members.flatMap((m) =>
    m.$type === "Page" ? [m.name] : m.$type === "Area" ? [`area ${m.name}`] : [],
  );

const uiOf = async (src: string): Promise<Ui> => {
  const { model, errors } = await parseString(src);
  expect(errors).toEqual([]);
  const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
  return sys.members.find((m): m is Ui => m.$type === "Ui") as Ui;
};

describe("pages(of: [Api]) over workflows", () => {
  it("reads and starts them through the api, and links them from the menu", async () => {
    const files = await generateSystemFiles(withWorkflows(system(PAGES)));
    const page = (name: string) => files.get(`fe/src/pages/workflows/${name}.tsx`) ?? "";
    expect(page("restock")).toContain("useRestockWorkflow");
    expect(page("fulfil/instances")).toContain("useListFulfilInstances");
    expect(page("fulfil/instance-detail")).toContain("useGetFulfilInstance");
    const shell = files.get("fe/src/App.tsx") ?? "";
    for (const id of ["nav-workflows", "nav-workflow-restock"]) expect(shell).toContain(id);
    // Spelling only: a page a frame links leaves no menu label of its own to translate.
    expect(files.get("contracts/messages.en.json")).not.toContain("WorkflowsIndex.menu");
  });

  it("writes a form only where a request starts the workflow, instance pages where it keeps some", async () => {
    expect(pageNames(await uiOf(withWorkflows(system(PAGES))))).toEqual([
      "area Orders",
      "area Notes",
      "RestockWorkflow",
      "FulfilInstancesList",
      "FulfilInstanceDetail",
      "Home",
      "WorkflowsIndex",
    ]);
  });

  it("writes the pages an api lists by hand, and none it does not", async () => {
    const from = async (route: string) => {
      const src = withWorkflows(system(PAGES))
        .replace(
          "api SalesApi has routes(of: Sales)",
          `api SalesApi has routes(of: Sales)\n  api StartApi { ${route} }`,
        )
        .replace("pages(of: [SalesApi])", "pages(of: [StartApi])");
      // The deployable's binding is not the macro's: only the pages are read.
      const { model } = await parseString(src, { validate: false });
      const sys = model.members.find((m) => m.$type === "System") as unknown as { members: Ui[] };
      return pageNames(sys.members.find((m) => m.$type === "Ui")!);
    };
    expect(await from('route POST "/restock" send Ordering.StartRestock')).toContain(
      "RestockWorkflow",
    );
    const other = await from('route GET "/n" send Ordering.ListNotes');
    expect(other.filter((n) => /Workflow|Instance/.test(n))).toEqual([]);
  });
});

describe("pages(of: [Api])", () => {
  it("renders List, New and Detail per routed aggregate, and Home", async () => {
    const pages = pagesOf(await generateSystemFiles(system(PAGES)));
    expect([...pages.keys()].sort()).toEqual([
      "fe/src/pages/home.tsx",
      ...["notes", "orders"].flatMap((a) =>
        ["detail", "list", "new"].map((p) => `fe/src/pages/${a}/${p}.tsx`),
      ),
    ]);
  });

  it("writes the reads as api operations, and unfolds to source that renders the same", async () => {
    const src = system(PAGES);
    const { model } = await parseString(src);
    const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
    const ui = sys.members.find((m): m is Ui => m.$type === "Ui");
    const printed = printStructural(ui as Ui);
    // Spelling of the macro's own output (the unfolded source the author edits).
    expect(printed).toContain(
      "SalesApi.listOrders(page: pageNum, pageSize: 10, sortKey: sortKey, sortDir: sortDir)",
    );
    expect(printed).toContain("SalesApi.getOrderById(id: id)");

    const unfolded = src.replace(PAGES, printed.replace(" has pages(of: [SalesApi]), home", ""));
    expect(unfolded).not.toContain("pages(of:");
    const before = pagesOf(await generateSystemFiles(src));
    const after = pagesOf(await generateSystemFiles(unfolded));
    for (const [path, text] of before) expect(after.get(path), path).toBe(text);
  });

  it("gates a `when`-gated write's trigger on the api's probe, written as source", async () => {
    const gated = system(PAGES).replace(
      "operation ship(carrier: string) { }",
      "shipped: bool = false\n        operation ship(carrier: string) when not shipped { shipped := true }",
    );
    const { model } = await parseString(gated);
    const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
    const printed = printStructural(sys.members.find((m): m is Ui => m.$type === "Ui") as Ui);
    // Spelling of the macro's own output: the form names the write, the trigger the probe.
    expect(printed).toContain("OperationForm { SalesApi.shipOrder(id: id)");
    expect(printed).toContain("disabled: not can SalesApi.shipOrder(id: id)");
    expect(printed).not.toContain("disabled: not can SalesApi.updateOrder");
    const detail = (await generateSystemFiles(gated)).get("fe/src/pages/orders/detail.tsx") ?? "";
    // Wiring: one probe, the trigger's own; the form adds no second one.
    expect(detail.match(/useCanShipOrder\(/g)).toHaveLength(1);
    expect(detail).toContain("disabled={ (!canShipOrder.data?.allowed) }");
  });

  it("writes the result arms of a write that answers T or E", async () => {
    const src = system(PAGES)
      .replace(
        "      aggregate Order has crud {",
        "      error Rejected { reason: string }\n      aggregate Order has crud {",
      )
      .replace(
        "operation ship(carrier: string) { }",
        "operation ship(carrier: string): Order or Rejected { fail Rejected { reason: carrier } }",
      );
    const { model } = await parseString(src);
    const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
    const printed = printStructural(sys.members.find((m): m is Ui => m.$type === "Ui") as Ui);
    // Spelling of the macro's own output.
    expect(printed).toMatch(
      /OperationForm \{\s*SalesApi\.shipOrder\(id: id\),\s*onResult: result => match result \{\s*Order => toast\("Ship succeeded"\),\s*Rejected => toast\("Ship failed: Rejected"\)\s*\}/,
    );
    const codes = validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code);
    expect(codes).not.toContain("loom.unhandled-result");
    expect(codes).not.toContain("loom.match-unknown-variant");
  });

  it("is refused on a frozen ui", async () => {
    const { model } = await parseString(system(PAGES.replace("react", "vue"), "shadcnVue"));
    const codes = validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code);
    expect(codes).toContain("loom.target-frozen-unsupported");
  });
});

describe("pages(of: [Api]) over an audited aggregate with handlers", () => {
  const audited = system(PAGES).replace(
    "aggregate Order has crud {",
    "aggregate Order is changeAudited, has crud {",
  );

  it("reads the history through the api's route to Get<Agg>History", async () => {
    const { model } = await parseString(audited);
    const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
    const printed = printStructural(sys.members.find((m): m is Ui => m.$type === "Ui") as Ui);
    // Spelling of the macro's own output.
    expect(printed).toContain("SalesApi.getOrderHistory(id: id, page: historyPage, pageSize: 20)");
    expect(printed).toMatch(/action historyNext\(\) \{\s*historyPage := historyPage \+ 1\s*\}/);
    const detail = pagesOf(await generateSystemFiles(audited)).get(
      "fe/src/pages/orders/detail.tsx",
    );
    expect(detail).toContain('useGetOrderHistory } from "../../api/routes"');
    expect(detail).not.toContain("useHistoryOrder");
  });

  it("prints the paged section as source that renders the same page", async () => {
    const { model } = await parseString(audited);
    const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
    const printed = printStructural(sys.members.find((m): m is Ui => m.$type === "Ui") as Ui);
    const unfolded = audited.replace(
      PAGES,
      printed.replace(" has pages(of: [SalesApi]), home", ""),
    );
    expect(unfolded).not.toContain("pages(of:");
    const before = pagesOf(await generateSystemFiles(audited));
    const after = pagesOf(await generateSystemFiles(unfolded));
    for (const [path, text] of before) expect(after.get(path), path).toBe(text);
  });

  it("unfolds `handlers` to the return type the expansion wrote", async () => {
    const paged = "GetOrderHistory(query: GetOrderHistory): AuditEntry paged";
    const list = "GetOrderHistory(query: GetOrderHistory): AuditEntry[]";
    const unfolded = async (src: string) => {
      const r = await unfoldMacro(src, "handlers", "Ordering");
      if (!("edits" in r)) throw new Error(JSON.stringify(r));
      return r.edits.map((e) => e.newText).join("\n");
    };
    expect(await unfolded(audited)).toContain(paged);
    // A frozen backend answers the list it was frozen with.
    expect(await unfolded(audited.replace("platform: node", "platform: dotnet"))).toContain(list);
  });

  it("reads the Home KPI row through the api's route to Get<Agg>Totals", async () => {
    const withDashboard = audited.replace(
      "context Ordering has handlers {",
      "context Ordering has handlers, dashboard {",
    );
    const files = await generateSystemFiles(withDashboard);
    const home = files.get("fe/src/pages/home.tsx");
    expect(home).toContain('useGetOrderTotals } from "../api/routes"');
    // One record, not a list: the row binds when present.
    expect(home).not.toContain("getOrderTotals.data.length");
    expect(files.get("fe/src/api/routes.ts")).toContain('from "./projections"');
  });
});

describe("a hand-written aggregate-shaped read", () => {
  const read =
    'ui Web { framework: react page Board { route: "/board" body: QueryView { of: Order.all, data: rows => Text { "x" } } } }';
  const codes = async (design: string): Promise<string[]> => {
    const { model } = await parseString(system(read, design));
    return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
  };

  it("is refused on React/shadcn, where a page reads an api", async () => {
    expect(await codes("shadcn")).toContain("loom.ui-read-api-shaped");
  });

  it("is refused on a frozen target too", async () => {
    expect(await codes("mantine")).toContain("loom.ui-read-api-shaped");
  });
});

describe("a write whose route the api's author gave to a command of their own", () => {
  // Each command takes the place of the create, an operation or the destroy of `Order`.
  const replaced = system(PAGES)
    .replace(
      "      aggregate Note has crud",
      `      command PlaceOrder { code: string }
      commandHandler PlaceOrder(cmd: PlaceOrder): Order id {
        let o = Order.create(code: cmd.code, total: 0)
        return o.id
      }
      command ShipOrderByPost { id: Order id }
      commandHandler ShipOrderByPost(cmd: ShipOrderByPost) { let o = Order.get(cmd.id)  o.ship("post") }
      command HideOrder { id: Order id }
      commandHandler HideOrder(cmd: HideOrder) { let o = Order.get(cmd.id)  o.ship("none") }
      aggregate Note has crud`,
    )
    .replace(
      "routes(of: Sales)",
      `routes(of: Sales) {
    route POST "/orders" send Ordering.PlaceOrder
    route POST "/orders/{id}/ship" send Ordering.ShipOrderByPost
    route DELETE "/orders/{id}" send Ordering.HideOrder
  }`,
    );

  it("gets no form, and the page's other writes keep theirs", async () => {
    const pages = pagesOf(await generateSystemFiles(replaced));
    expect([...pages.keys()].filter((p) => p.includes("/orders/")).sort()).toEqual([
      "fe/src/pages/orders/detail.tsx",
      "fe/src/pages/orders/list.tsx",
    ]);
    expect(pages.get("fe/src/pages/orders/list.tsx")).not.toContain("orders-list-create");
    const detail = pages.get("fe/src/pages/orders/detail.tsx")!;
    expect(detail).toContain("orders-op-update");
    expect(detail).not.toContain("orders-op-ship");
    expect(detail).not.toContain("orders-destroy");
    // `Note`, whose routes are its own, has the page, the button and the delete.
    expect(pages.has("fe/src/pages/notes/new.tsx")).toBe(true);
    expect(pages.get("fe/src/pages/notes/list.tsx")).toContain("notes-list-create");
    expect(pages.get("fe/src/pages/notes/detail.tsx")).toContain("notes-destroy");
  });

  it("keeps its form where the author's route sends the operation's own record", async () => {
    const own = system(PAGES).replace(
      "routes(of: Sales)",
      'routes(of: Sales) { route POST "/orders/{id}/ship" send Ordering.ShipOrder }',
    );
    const pages = pagesOf(await generateSystemFiles(own));
    expect(pages.get("fe/src/pages/orders/detail.tsx")).toContain("orders-op-ship");
  });
});
