// A page primitive written without a part it cannot render without is refused
// at validation on a ui that takes new rendering, at the page that wrote it.

import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

const model = (body: string, root = "", design = "shadcn") => `${root}
system S {
  subdomain D { context C has handlers {
    aggregate Customer has crud { name: string  operation activate() { name := "on" } }
  } }
  api A has routes(of: D)
  ui W { page M(id: Customer id) { route: "/m/:id" state { rows: Customer[] = [] } body: Stack { ${body} } } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
  deployable w { platform: web targets: d ui: W${/\bA\./.test(body) ? " { A: d }" : ""} design: ${design} port: 3000 }
}
language Domain { term Customer { plural: Customers } }`;

async function refused(source: string): Promise<string[]> {
  const { diagnostics } = await validate(source);
  return diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);
}

const MISSING = "loom.page-primitive-arg-missing";
const INVALID = "loom.page-primitive-arg-invalid";

describe("a page primitive without a part it needs", () => {
  it.each([
    [`Icon { size: "md" }`, "`Icon` needs `name:` or `svg:`."],
    [`IdLink { id }`, "`IdLink` needs `of:`, the aggregate the id belongs to."],
    [`KeyValueRow { "A" }`, "`KeyValueRow` needs a value after its label."],
    [`Table { rows: rows, Column { "A" } }`, "`Column` needs a cell, `row => …`."],
    [`Tabs { Tab { "A" } }`, "`Tab` needs content after its label."],
    ["Timeline {}", "`Timeline` needs `of:`, the entries it lists."],
    ["For { each: rows }", "`For` needs an item, `row => …`."],
    ["CreateForm {}", "`CreateForm` needs the create it sends."],
    ["WorkflowForm {}", "`WorkflowForm` needs the workflow it starts."],
    ["Action {}", "`Action` needs the operation it runs, `row.confirm`."],
  ])("refuses %s", async (body, message) => {
    expect(await refused(model(body))).toContain(`${MISSING} ${message}`);
  });

  it("names both parts of a `ProvenanceInfo`", async () => {
    expect(await refused(model("ProvenanceInfo {}"))).toEqual([
      `${MISSING} \`ProvenanceInfo\` needs \`of:\`, the record.`,
      `${MISSING} \`ProvenanceInfo\` needs \`field:\`.`,
    ]);
  });

  it("refuses an icon that is not in the set, and takes one with its own `svg:`", async () => {
    expect(await refused(model(`Icon { name: "bolt" }`))).toEqual([
      `${INVALID} There is no icon \`bolt\`. Pass your own with \`svg:\`.`,
    ]);
    expect(await refused(model(`Icon { name: "check" }, Icon { svg: "<svg/>" }`))).toEqual([]);
  });

  it("refuses `single:` over a list read, and takes it over a read by id", async () => {
    const view = (read: string) =>
      `QueryView { of: ${read}, single: true, data: r => Text { r.name } }`;
    expect(await refused(model(view("A.listCustomers()")))).toEqual([
      `${INVALID} \`single: true\` shows one record, and this read answers a list. Read one record by id.`,
    ]);
    expect(await refused(model(view("A.getCustomerById(id: id)")))).toEqual([]);
  });

  it("leaves a complete page, and a frozen pack, alone", async () => {
    const whole = `KeyValueRow { "A", Text { "b" } }, For { each: rows, r => Text { r.name } },
      For { rows, r => Action { r.activate } }, CreateForm { A.createCustomer }`;
    expect(await refused(model(whole))).toEqual([]);
    expect(await refused(model("Timeline {}", "", "mantine"))).toEqual([]);
  });
});

describe("an icon chosen at run time", () => {
  const row = `component Row(glyph: string) { body: Icon { name: glyph } }`;
  const message =
    "loom.page-primitive-arg-form `Icon` reads `name:` as a string, written out. To let the " +
    "caller choose the icon, take it as a `slot`: `component Row(icon: slot)`, " +
    '`Row { icon: Icon { name: "check" } }`.';

  it("is refused in a component of the ui and in one shared by every ui", async () => {
    expect(await refused(model(`Row { glyph: "check" }`, row))).toEqual([message]);
    const own = model(`Row { glyph: "check" }`).replace("ui W { ", `ui W { ${row} `);
    expect(await refused(own)).toEqual([message]);
  });

  it("the `slot` the message shows is taken", async () => {
    const shown = `component Row(icon: slot) { body: Group { icon, Text { "x" } } }`;
    expect(await refused(model(`Row { icon: Icon { name: "check" } }`, shown))).toEqual([]);
  });
});
