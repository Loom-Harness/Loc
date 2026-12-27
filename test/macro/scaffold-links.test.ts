// The links the page macros write: typed page links.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isUi, type Ui } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";
import { validate } from "../_helpers/versioned.js";

const system = (o: { header?: string; body?: string; design?: string; aggregates?: string } = {}) =>
  bindUiApis(`system S {
  subdomain Sales {
    context Shop has handlers {
      ${o.aggregates ?? ""}
      aggregate Order has crud { code: string  derived display: string = code }
      event Placed { order: Order id }
      workflow Ship { order: Order id  create(order: Order id) { emit Placed { order: order } } }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg }
  ui Web ${o.header ?? "has pages(of: [SalesApi]), home"} { ${o.body ?? ""} }
  deployable svc { platform: node contexts: [Shop] dataSources: [st] serves: SalesApi port: 3000 }
  deployable fe { platform: web design: ${o.design ?? "shadcn"} targets: svc ui: Web port: 3001 }
}
language Domain { term Order { plural: Orders }  term Ship { plural: Ships } }`);

async function links(o: Parameters<typeof system>[0]) {
  const { model, errors } = await parseString(system(o));
  const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
  const ui = printStructural(sys.members.find((m): m is Ui => isUi(m as never)) as Ui);
  return { errors, ui };
}

describe("scaffolded links", () => {
  it("name the pages", async () => {
    const { errors, ui } = await links({});
    expect(errors).toEqual([]);
    expect(ui).not.toMatch(/\bto: "/);
    for (const link of [
      "Home()",
      "Orders.List()",
      "Orders.New()",
      "Orders.Detail(row.id)",
      "WorkflowsIndex()",
      "ShipWorkflow()",
      "ShipInstancesList()",
      "ShipInstanceDetail(i.order)",
    ])
      expect(ui, link).toContain(`to: ${link}`);
    expect(ui).toContain("page Detail(id: Order id)");
  });

  it("open no list of an abstract aggregate, which has no pages", async () => {
    const { errors, ui } = await links({
      aggregates: "abstract aggregate Party { code: string }",
    });
    expect(errors).toEqual([]);
    expect(ui).toContain("Open orders");
    expect(ui).not.toContain("Open party");
  });

  it("name the workflows index only where `home` or the author writes one", async () => {
    const bare = await links({ header: "has pages(of: [SalesApi])" });
    expect(bare.errors).toEqual([]);
    expect(bare.ui).toContain("page ShipWorkflow");
    expect(bare.ui).not.toContain("WorkflowsIndex");
    const own = await links({
      header: "has pages(of: [SalesApi])",
      body: 'page WorkflowsIndex { route: "/flows" body: Text { "Flows" } }',
    });
    expect(own.errors).toEqual([]);
    expect(own.ui).toContain("to: WorkflowsIndex()");
  });

  it("lead Home to the author's landing page, and nowhere without one", async () => {
    const own = await links({ body: 'page Start { route: "/" body: Text { "x" } }' });
    expect(own.errors).toEqual([]);
    expect(own.ui).toContain('Anchor { "Home", to: Start() }');
    const none = await links({ header: "has pages(of: [SalesApi])" });
    expect(none.errors).toEqual([]);
    expect(none.ui).toContain('Breadcrumbs { Text { "Home" }');
  });
});

describe("a path string in `to:`", () => {
  const found = async (to: string, design?: string) =>
    (
      await validate(
        system({
          design,
          body: `page Desk { route: "/desk" body: Stack { Anchor { "x", to: ${to} } } }`,
        }),
      )
    ).diagnostics
      .filter((d) => d.code === "loom.link-path-string")
      .map((d) => d.message);

  it("is refused, with the typed link to the page of that route", async () => {
    expect(await found('"/orders"')).toEqual([expect.stringContaining("`to: Orders.List()`")]);
    expect(await found('"/orders/" + "o1"')).toEqual([
      expect.stringContaining('`to: Orders.Detail("o1")`'),
    ]);
    expect(await found('"/zork"')).toEqual([expect.stringContaining("Name the page it opens")]);
    expect(await found('"zork"')).toHaveLength(1);
  });

  it("leaves an anchor, an absolute URL and a typed link alone", async () => {
    for (const to of ['"#top"', '"https://a.example/x"', '"mailto:a@b.example"', "Orders.List()"])
      expect(await found(to), to).toEqual([]);
  });

  it("stays on a frozen host", async () => {
    expect(await found('"/orders"', "mantine")).toEqual([]);
  });

  it("name no index of the workflows where the ui has none", async () => {
    const alone = await links({ header: "has pages(of: [SalesApi])" });
    expect(alone.ui).toContain('Breadcrumbs { Text { "Home" }, Text { "Workflows" }');
    expect(alone.ui).not.toContain("WorkflowsIndex");
    const own = await links({
      header: "has pages(of: [SalesApi])",
      body: 'page WorkflowsIndex { route: "/flows" body: Text { "x" } }',
    });
    expect(own.ui).toContain('Anchor { "Workflows", to: WorkflowsIndex() }');
    // A link to a page the ui lacks is refused only after lowering.
    const report = await validate(system({ header: "has pages(of: [SalesApi])" }));
    expect(report.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });
});

describe("a scaffolded detail page", () => {
  it("asks no permission query of an operation whose `when` looks up other rows", async () => {
    const source = system({
      header: "has pages(of: [SalesApi]), home",
      aggregates: `aggregate Badge has crud { name: string  uses: int = 0
        operation pair() when exists Badge as b where b.name == this.name and b.id != this.id { uses := uses + 1 }
        operation bump() when uses < 5 { uses := uses + 1 }
      }`,
    });
    // The api routes no `can_pair`, so asking for it is refused after lowering.
    const report = await validate(source);
    expect(report.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const ui = printStructural(
      AstUtils.streamAllContents((await parseString(source)).model).find(isUi) as Ui,
    );
    expect(ui).toContain("can SalesApi.bump");
    expect(ui).not.toContain("can SalesApi.pair");
  });
});
