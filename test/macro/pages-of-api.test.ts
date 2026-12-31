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

  const uiOf = async (src: string): Promise<string> => {
    const { model } = await parseString(src);
    const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
    return printStructural(sys.members.find((m): m is Ui => m.$type === "Ui") as Ui).replace(
      /\s+/g,
      " ",
    );
  };
  const errorsOf = async (src: string): Promise<string[]> => {
    const { model } = await parseString(src);
    return validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.severity === "error")
      .map((d) => d.message);
  };

  // Spelling of the macro's own output, the source `unfold` ejects.
  it("keeps the write's place, with the form of the command", async () => {
    const printed = await uiOf(replaced);
    expect(await errorsOf(replaced)).toEqual([]);
    const orders = printed.slice(printed.indexOf("area Orders"), printed.indexOf("area Notes"));
    expect(orders).toContain('CreateForm { SalesApi.placeOrder, testid: "orders-new" }');
    expect(orders).toContain("OperationForm { SalesApi.shipOrderByPost(id: id), testid:");
    expect(orders).toContain(
      "OperationForm { SalesApi.hideOrder(id: id), then: navigate(Orders.List()), testid:",
    );
    expect(orders).not.toMatch(/SalesApi\.(createOrder|shipOrder|destroyOrder)\b/);
    expect(orders).toContain("SalesApi.updateOrder(id: id)");
    // `Note`, whose routes are its own, has the page, the button and the delete.
    expect(printed).toContain("CreateForm { SalesApi.createNote");
    expect(printed).toContain("DestroyForm { SalesApi.destroyNote(id: id)");
  });

  const command = (o: { record: string; route?: string; answer?: string; body?: string }) =>
    system(PAGES)
      .replace(
        "      aggregate Note has crud",
        `      error Refused { reason: string }
      command Tag ${o.record}
      commandHandler Tag(cmd: Tag)${o.answer ?? ""} { ${o.body ?? ""} }
      aggregate Note has crud`,
      )
      .replace(
        "routes(of: Sales)",
        `routes(of: Sales) { route POST ${o.route ?? '"/orders/{id}/tag" send Ordering.Tag'} }`,
      );

  it("offers a routed command on the page of the record its `id` names", async () => {
    const src = command({ record: "{ id: Order id, text: string }" });
    expect(await errorsOf(src)).toEqual([]);
    const printed = await uiOf(src);
    expect(printed).toMatch(
      /Modal \{ OperationForm \{ SalesApi\.tag\(id: id\), testid: "orders-op-tag" \}, title: "Tag"/,
    );
    expect(printed.match(/SalesApi\.tag\b/g)).toHaveLength(1);
  });

  // `Order`'s own writes are internal, so the commands are its only forms.
  it("offers the commands over internal writes, from every api the pages call", async () => {
    const src = `system S {
  subdomain Sales { context Ordering has handlers {
    aggregate Order {
      code: string
      internal create(code: string) { code := code }
      internal operation addLine(code: string) { code := code }
      internal destroy { }
    }
    command PlaceOrder { code: string }
    commandHandler PlaceOrder(cmd: PlaceOrder): Order id { let o = Order.create(code: cmd.code) return o.id }
    command AddLine { id: Order id, code: string }
    commandHandler AddLine(cmd: AddLine) { let o = Order.get(cmd.id)  o.addLine(cmd.code) }
    command RemoveOrder { id: Order id }
    commandHandler RemoveOrder(cmd: RemoveOrder) { let o = Order.get(cmd.id)  o.destroy() }
    command Audit { id: Order id, code: string }
    commandHandler Audit(cmd: Audit) { let o = Order.get(cmd.id)  o.addLine(cmd.code) }
  } }
  api SalesApi has routes(of: Sales) {
    route POST "/orders" send Ordering.PlaceOrder
    route POST "/orders/{id}/line" send Ordering.AddLine
    route DELETE "/orders/{id}" send Ordering.RemoveOrder
  }
  api AdminApi { route POST "/admin/orders/{id}/audit" send Ordering.Audit }
  storage db { type: postgres }
  resource st { for: Ordering, kind: state, use: db }
  deployable api { platform: node, contexts: [Ordering], resources: [st], serves: [SalesApi, AdminApi], port: 3000 }
  ui Web has pages(of: [SalesApi, AdminApi]), home { framework: react }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web { SalesApi: api, AdminApi: api }, port: 3001 }
}
language Domain { term Order { plural: Orders } }`;
    expect(await errorsOf(src)).toEqual([]);
    const printed = await uiOf(src);
    expect(printed.match(/\w+Form \{ [^,}]+/g)).toEqual([
      "CreateForm { SalesApi.placeOrder",
      "OperationForm { SalesApi.addLine(id: id)",
      "OperationForm { AdminApi.audit(id: id)",
      "OperationForm { SalesApi.removeOrder(id: id)",
    ]);
  });

  it("offers the same forms whatever a written-out create or destroy handler does", async () => {
    const src = (extra: string) => `system S {
  subdomain Yard { context Dock {
    aggregate Crate {
      label: string
      create(label: string) { label := label }
      operation moved() { }
      destroy { }
    }
    response CrateResponse { label: string }
    query GetCrateById { id: Crate id }
    queryHandler GetCrateById(q: GetCrateById): CrateResponse { let c = Crate.get(q.id) return c }
    query ListCrates {}
    queryHandler ListCrates(q: ListCrates): Crate paged { let r = Crate.all() return r }
    command CreateCrate { label: string }
    commandHandler CreateCrate(cmd: CreateCrate): Crate id { let c = Crate.create(label: cmd.label) ${extra} return c.id }
    command DestroyCrate { id: Crate id }
    commandHandler DestroyCrate(cmd: DestroyCrate) { let c = Crate.get(cmd.id) ${extra} c.destroy() }
    command MovedCrate { id: Crate id }
    commandHandler MovedCrate(cmd: MovedCrate) { let c = Crate.get(cmd.id) ${extra} c.moved() }
  } }
  api YardApi has routes(of: Yard) {
    route GET "/crates" send Dock.ListCrates
    route GET "/crates/{id}" send Dock.GetCrateById
    route POST "/crates" send Dock.CreateCrate
    route DELETE "/crates/{id}" send Dock.DestroyCrate
    route POST "/crates/{id}/moved" send Dock.MovedCrate
  }
  storage db { type: postgres }
  resource st { for: Dock, kind: state, use: db }
  deployable api { platform: node, contexts: [Dock], resources: [st], serves: YardApi, port: 3000 }
  ui Web has pages(of: [YardApi]), home { framework: react }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web { YardApi: api }, port: 3001 }
}
language Domain { term Crate { plural: Crates } }`;
    expect(await errorsOf(src(""))).toEqual([]);
    expect(await errorsOf(src("c.moved()"))).toEqual([]);
    const printed = await uiOf(src(""));
    expect(await uiOf(src("c.moved()"))).toBe(printed);
    expect(printed.match(/\w+Form \{ [^,}]+/g)).toEqual([
      "CreateForm { YardApi.createCrate",
      "OperationForm { YardApi.movedCrate(id: id)",
      "DestroyForm { YardApi.destroyCrate(id: id)",
    ]);
  });

  // What the New page holds when the create's route answers `T or E`, and why
  // there is none when no form can send what stands there.
  const createdBy = (o: { fields?: string; answer?: string; binds?: string }) =>
    system(PAGES)
      .replace(
        "      aggregate Note has crud",
        `      error Refused { reason: string }
      command PlaceOrder { ${o.fields ?? "code: string"} }
      commandHandler PlaceOrder(cmd: PlaceOrder): Order id${o.answer ?? ""} {
        let o = Order.create(code: cmd.code, total: 0)
        return o.id
      }
      aggregate Note has crud`,
      )
      .replace(
        "routes(of: Sales)",
        `routes(of: Sales) { route POST "/orders" send Ordering.PlaceOrder ${o.binds ?? ""} }`,
      );

  it("opens a create that answers an error in a dialog on the New page", async () => {
    const src = createdBy({ answer: " or Refused" });
    expect(await errorsOf(src)).toEqual([]);
    const printed = await uiOf(src);
    const page = printed.slice(printed.indexOf("page New"), printed.indexOf("page Detail"));
    expect(page).toContain("OperationForm { SalesApi.placeOrder, onResult:");
    expect(page).toContain("then: navigate(Orders.List())");
  });

  it("warns that a create only a header can feed has no New page", async () => {
    const src = createdBy({
      fields: "code: string, key: string",
      binds: '{ key: header "X-Key" }',
    });
    expect(await errorsOf(src)).toEqual([]);
    const { warnings } = await parseString(src);
    expect(warnings.filter((w) => w.includes("New page"))).toEqual([
      expect.stringContaining("reads 'key' from the request's header \"X-Key\""),
    ]);
    const printed = await uiOf(src);
    const orders = printed.slice(printed.indexOf("area Orders"), printed.indexOf("area Notes"));
    expect(orders).not.toMatch(/page New|orders-list-create|SalesApi\.placeOrder/);
  });

  // The author answers the warning with a page of their own.
  it("says nothing where the author wrote the New page, and links it from the list", async () => {
    const own = createdBy({
      fields: "code: string, key: string",
      binds: '{ key: header "X-Key" }',
    }).replace(
      PAGES,
      'ui Web has pages(of: [SalesApi]), home { framework: react page OrderNew { route: "/orders/new" body: Text { "By phone" } } }',
    );
    const { warnings } = await parseString(own);
    expect(warnings.filter((w) => w.includes("New page"))).toEqual([]);
    expect(await uiOf(own)).toContain("orders-list-create");
  });

  it("does not warn of an api that lists the routes of `has handlers`", async () => {
    const listed = system(PAGES).replace(
      "routes(of: Sales)",
      'routes(of: Sales) { route POST "/orders" send Ordering.CreateOrder }',
    );
    const { warnings } = await parseString(listed);
    expect(warnings.filter((w) => w.includes("New page"))).toEqual([]);
    expect(await uiOf(listed)).toContain("CreateForm { SalesApi.createOrder");
  });

  it("renders the same app once `handlers` is unfolded", async () => {
    const written = system(PAGES).replace(
      "routes(of: Sales)",
      `routes(of: Sales) {
    route GET "/orders" send Ordering.ListOrders
    route GET "/orders/{id}" send Ordering.GetOrderById
    route POST "/orders" send Ordering.CreateOrder
    route POST "/orders/{id}/ship" send Ordering.ShipOrder
    route POST "/orders/{id}/update" send Ordering.UpdateOrder
    route DELETE "/orders/{id}" send Ordering.DestroyOrder
    route GET "/notes" send Ordering.ListNotes
    route GET "/notes/{id}" send Ordering.GetNoteById
    route POST "/notes" send Ordering.CreateNote
    route POST "/notes/{id}/update" send Ordering.UpdateNote
    route DELETE "/notes/{id}" send Ordering.DestroyNote
  }`,
    );
    const r = await unfoldMacro(written, "handlers", "Ordering");
    if (!("edits" in r)) throw new Error(JSON.stringify(r));
    const lines = written.split("\n");
    const offset = (p: { line: number; character: number }) =>
      lines.slice(0, p.line).join("\n").length + (p.line > 0 ? 1 : 0) + p.character;
    const unfolded = [...r.edits]
      .sort((a, b) => offset(b.range.start) - offset(a.range.start))
      .reduce(
        (s, e) => s.slice(0, offset(e.range.start)) + e.newText + s.slice(offset(e.range.end)),
        written,
      );
    expect(unfolded).toContain("commandHandler DestroyOrder");
    const web = async (src: string) =>
      [...(await generateSystemFiles(src))].filter(([path]) => path.startsWith("fe/"));
    expect(await web(unfolded)).toEqual(await web(written));
  });

  it("writes the arms of a command that answers an error", async () => {
    const src = command({
      record: "{ id: Order id }",
      answer: ": Order id or Refused",
      body: "let o = Order.get(cmd.id) return o.id",
    });
    expect(await errorsOf(src)).toEqual([]);
    expect(await uiOf(src)).toContain('Refused => toast("Tag failed: Refused")');
  });

  it.each([
    ["names no record", { record: "{ order: Order id }", route: '"/tags" send Ordering.Tag' }],
    [
      "names its record in the body",
      { record: "{ id: Order id }", route: '"/tags" send Ordering.Tag' },
    ],
    [
      "reads a header",
      {
        record: "{ id: Order id, sig: string }",
        route: '"/orders/{id}/tag" send Ordering.Tag { sig: header "X-Sig" }',
      },
    ],
  ])("offers no command that %s", async (_, o) => {
    const src = command(o);
    expect(await errorsOf(src)).toEqual([]);
    expect(await uiOf(src)).not.toContain("SalesApi.tag");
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
