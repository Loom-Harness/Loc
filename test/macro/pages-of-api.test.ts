// `ui Web has pages(of: [SalesApi])`: the pages a ui builds from the apis it
// calls.  Each aggregate the api routes gets List / New / Detail, read through
// the api's operations, and `home` writes the landing page.
//
// What this proves: the React pages equal the ones `scaffold` builds over the
// api's subdomain (the reads resolve to the same hooks), the expansion prints
// as api calls and re-parses to the same output, and a frozen ui refuses it.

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
  deployable svc { platform: node, contexts: [Ordering], dataSources: [orderState], serves: [SalesApi], port: 3000 }
  ${ui}
  deployable fe { platform: web, design: ${design}, targets: svc, ui: Web, port: 3001 }
}
language Domain { term Order { plural: Orders } term Note { plural: Notes } }
`);

const PAGES = "ui Web has pages(of: [SalesApi]), home { framework: react }";
const SCAFFOLD = "ui Web has scaffold(subdomains: [Sales], api: [SalesApi]) { framework: react }";

/** A Vue ui over the same backend, beside the React one. */
const withFrozenUi = (src: string): string =>
  src.replace(
    "  deployable fe",
    `  ui Old { framework: vue page P { route: "/" body: Text { "x" } } }
  deployable old { platform: web, design: shadcnVue, targets: svc, ui: Old, port: 3002 }
  deployable fe`,
  );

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
  it("renders the same whole ui as scaffold: start form, instances, index and frame", async () => {
    const viaApi = await generateSystemFiles(withWorkflows(system(PAGES)));
    const viaScaffold = await generateSystemFiles(withWorkflows(system(SCAFFOLD)));
    const ui = (files: Map<string, string>) =>
      [...files].filter(([path]) => path.startsWith("fe/") || path.startsWith("contracts/")).sort();
    expect(ui(viaApi)).toEqual(ui(viaScaffold));
    expect([...viaApi.keys()]).toContain("fe/src/pages/workflows/restock.tsx");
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
  it("renders the pages scaffold renders over the api's subdomain", async () => {
    const viaApi = pagesOf(await generateSystemFiles(system(PAGES)));
    const viaScaffold = pagesOf(await generateSystemFiles(system(SCAFFOLD)));
    expect([...viaApi.keys()].sort()).toEqual([...viaScaffold.keys()].sort());
    expect(viaApi.size).toBeGreaterThan(0);
    for (const [path, text] of viaApi) expect(text, path).toBe(viaScaffold.get(path));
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
      "shipped: bool = false\n        operation ship(carrier: string) when !shipped { shipped := true }",
    );
    const { model } = await parseString(gated);
    const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
    const printed = printStructural(sys.members.find((m): m is Ui => m.$type === "Ui") as Ui);
    // Spelling of the macro's own output: the form names the write, the trigger the probe.
    expect(printed).toContain("OperationForm(SalesApi.shipOrder");
    expect(printed).toContain("disabled: !can SalesApi.shipOrder(id)");
    expect(printed).not.toContain("disabled: !can SalesApi.updateOrder");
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
      /OperationForm\(\s*SalesApi\.shipOrder,\s*onResult: result => match result \{\s*Order => toast\("Ship succeeded"\),\s*Rejected => toast\("Ship failed: Rejected"\)\s*\}/,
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
  const audited = system(PAGES)
    .replace("context Ordering has handlers {", "context Ordering has handlers {")
    .replace("aggregate Order has crud {", "aggregate Order is changeAudited, has crud {");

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
    // A frozen ui over the same backend reads the list, so everyone does.
    expect(await unfolded(withFrozenUi(audited))).toContain(list);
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

describe("scaffold(...) reads through the api that routes the subdomain", () => {
  const wf = system(SCAFFOLD).replace(
    "aggregate Note has crud { text: string }",
    "aggregate Note has crud { text: string }\n      workflow Fulfillment {\n        orderId: Order id\n        create(orderId: Order id) { }\n      }",
  );

  it("writes the aggregate and workflow-instance reads as api route calls on React/shadcn", async () => {
    const files = await generateSystemFiles(wf);
    const list = files.get("fe/src/pages/workflows/fulfillment/instances.tsx");
    expect(list).toContain('useListFulfillmentInstances } from "../../../api/routes"');
    const detail = files.get("fe/src/pages/workflows/fulfillment/instance-detail.tsx");
    expect(detail).toContain("useGetFulfillmentInstance");
    expect(files.get("fe/src/api/workflows.ts")).toBeDefined();
  });

  it("keeps the aggregate-shaped reads on a frozen design pack", async () => {
    const files = await generateSystemFiles(system(SCAFFOLD, "mantine"));
    expect(files.get("fe/src/api/routes.ts")).toBeUndefined();
  });

  it("requires the api to be named on React/shadcn", async () => {
    const { errors } = await parseString(system(SCAFFOLD.replace(", api: [SalesApi]", "")));
    expect(errors.filter((e) => e.includes("`scaffold(...)` names none"))).toHaveLength(1);
  });

  it("takes the api on another target and ignores it", async () => {
    const files = await generateSystemFiles(system(SCAFFOLD, "mantine"));
    expect(files.get("fe/src/api/routes.ts")).toBeUndefined();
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

  it("is kept on another design pack", async () => {
    expect(await codes("mantine")).not.toContain("loom.ui-read-api-shaped");
  });
});

describe("scaffold(...) over an aggregate no listed api routes", () => {
  it("is an error at the scaffold call naming the aggregate", async () => {
    const src = system(SCAFFOLD)
      .replace(
        "api SalesApi has routes(of: Sales)",
        "api SalesApi has routes(of: Sales)\n  subdomain Other { context Extra has handlers { aggregate Item has crud { code: string } } }",
      )
      .replace("subdomains: [Sales]", "subdomains: [Sales, Other]");
    const { errors } = await parseString(src);
    expect(errors.filter((e) => e.includes("scaffolds 'Item'"))).toHaveLength(1);
  });
});
