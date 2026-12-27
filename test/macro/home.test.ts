// `ui Web has pages(of: [SalesApi]), home`: `home` writes the landing page and
// `pages` writes none.  Home links the list pages the ui has, so it says the
// same whether the pages come from the macro, from unfolded source, or by hand.

import { describe, expect, it } from "vitest";
import { headerCalls } from "../../src/language/decl-header.js";
import { isUi, type Page, type Ui } from "../../src/language/generated/ast.js";
import { unfoldMacro } from "../../src/language/lsp/unfold-macro.js";
import { printStructural } from "../../src/language/print/index.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/index.js";
import { asRoot } from "../_helpers/versioned.js";

const system = (ui: string) =>
  bindUiApis(`
system Shop {
  subdomain Sales {
    context Ordering has handlers, dashboard {
      aggregate Order has crud { code: string  total: int }
      aggregate Note has crud { text: string }
      command Ship { order: Order id }
      commandHandler ShipOrder(cmd: Ship) { let o = Order.get(cmd.order) o.update(code: "S", total: 1) }
      workflow Dispatch { create(order: Order id) { send Ship { order: order } } }
    }
  }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource orderState { for: Ordering, kind: state, use: primary }
  deployable svc { platform: node, contexts: [Ordering], dataSources: [orderState], serves: [SalesApi], port: 3000 }
  ${ui}
  deployable fe { platform: web, design: shadcn, targets: svc, ui: Web, port: 3001 }
}
language Domain { term Order { plural: Orders } term Note { plural: Notes } }
`);

async function parsed(ui: string) {
  const { model, errors } = await parseString(system(ui));
  const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
  const node = sys.members.find((m): m is Ui => isUi(m as never)) as Ui;
  const pages = node.members.filter((m): m is Page => m.$type === "Page");
  const home = pages.filter((p) => p.name === "Home").map((p) => printStructural(p));
  return { errors, ui: node, model, names: pages.map((p) => p.name), home };
}

describe("has home", () => {
  it("writes the landing page, and `pages` alone writes none", async () => {
    const alone = await parsed("ui Web has pages(of: [SalesApi]) { framework: react }");
    expect(alone.errors).toEqual([]);
    expect(alone.names).not.toContain("Home");
    const both = await parsed("ui Web has pages(of: [SalesApi]), home { framework: react }");
    expect(both.errors).toEqual([]);
    expect(both.home).toHaveLength(1);
    // Spelling of the macro's own output: the launcher links and the totals row.
    expect(both.home[0]).toContain("Orders.List()");
    expect(both.home[0]).toContain("Notes.List()");
    expect(both.home[0]).toContain("SalesApi.getOrderTotals()");
  });

  it("writes the same page wherever it stands in the header", async () => {
    const after = await parsed("ui Web has pages(of: [SalesApi]), home { framework: react }");
    const before = await parsed("ui Web has home, pages(of: [SalesApi]) { framework: react }");
    expect(before.home).toEqual(after.home);
  });

  it("writes the same page after `pages` is unfolded", async () => {
    const src = asRoot(system("ui Web has pages(of: [SalesApi]), home { framework: react }"));
    const { doc, ui, home } = await parsed(
      "ui Web has pages(of: [SalesApi]), home { framework: react }",
    ).then((r) => ({ ...r, doc: r.ui.$cstNode!.root.astNode.$document! }));
    const call = headerCalls(ui.header).find((c) => c.name === "pages")!;
    const edits = [...unfoldMacro(doc, call)!.edits].sort(
      (a, b) => doc.textDocument.offsetAt(b.range.start) - doc.textDocument.offsetAt(a.range.start),
    );
    let text = src;
    for (const e of edits)
      text =
        text.slice(0, doc.textDocument.offsetAt(e.range.start)) +
        e.newText +
        text.slice(doc.textDocument.offsetAt(e.range.end));
    const { model } = await parseString(text);
    const sys = model.members.find((m) => m.$type === "System") as { members: Ui[] };
    const web = sys.members.find((m) => m.$type === "Ui") as Ui;
    expect(headerCalls(web.header).map((c) => c.name)).toEqual(["home"]);
    const again = web.members.filter((m): m is Page => m.$type === "Page" && m.name === "Home");
    expect(again.map((p) => printStructural(p))).toEqual(home);
  });

  it("links a list page the author wrote", async () => {
    const { home } = await parsed(`ui Web has home {
    framework: react
    area Notes { page List { route: "/notes" body: Heading { "Notes" } } }
  }`);
    expect(home[0]).toContain("Notes.List()");
    expect(home[0]).not.toContain("Orders.List()");
  });

  it("adds the workflows index only when the ui has a page that starts a workflow", async () => {
    const none = await parsed(`ui Web has home {
    framework: react
    page Totals { route: "/totals" body: Heading { "Totals" } }
  }`);
    expect(none.names).not.toContain("WorkflowsIndex");
    const some = await parsed("ui Web has pages(of: [SalesApi]), home { framework: react }");
    expect(some.errors).toEqual([]);
    expect(some.names).toContain("WorkflowsIndex");
  });

  it("keeps the author's own page at `/`, and adds no second Home beside `scaffold`", async () => {
    const own = await parsed(`ui Web has pages(of: [SalesApi]), home {
    framework: react
    page Start { route: "/" body: Heading { "Start" } }
  }`);
    expect(own.home).toEqual([]);
    const both = await parsed(
      "ui Web has scaffold(subdomains: [Sales], api: [SalesApi]), home { framework: react }",
    );
    expect(both.home).toHaveLength(1);
  });
});

// The scaffolded frame is written before `home` runs, so it looks ahead.
describe("has home, and the scaffolded frame", () => {
  const frameOf = (ui: Ui): string =>
    ui.members
      .filter((m) => m.$type === "FrameClause")
      .map((m) => printStructural(m))
      .join("\n");

  it("links Home from the banner only when the ui has one", async () => {
    const without = await parsed("ui Web has pages(of: [SalesApi]) { framework: react }");
    expect(frameOf(without.ui)).not.toContain("Home()");
    for (const header of ["pages(of: [SalesApi]), home", "home, pages(of: [SalesApi])"]) {
      const { ui } = await parsed(`ui Web has ${header} { framework: react }`);
      expect(frameOf(ui), header).toContain("to: Home()");
    }
  });

  it("lists the workflows index `home` writes", async () => {
    const { ui, names } = await parsed(
      "ui Web has scaffoldWorkflow(of: Dispatch, api: [SalesApi]), pages(of: [SalesApi]), home { framework: react }",
    );
    expect(names).toContain("WorkflowsIndex");
    expect(frameOf(ui)).toContain("NavLink { WorkflowsIndex()");
  });
});
