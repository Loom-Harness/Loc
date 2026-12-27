// `Ok => …`: the success arm of an operation that answers nothing
// (target-language.md §9).  It names no type and binds no value; a value
// operation keeps its arms by type.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { buildLoomModel, generateSystemFiles } from "../_helpers/index.js";

const model = (body: string, opts: { result?: string; frontend?: string } = {}) =>
  bindUiApis(`
system S {
  subdomain Sales {
    context SalesCtx has handlers {
      aggregate Order has crud {
        status: string
        operation cancel(reason: string)${opts.result ?? ""} { status := reason ${opts.result ? "return this " : ""}}
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], dataSources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: ${opts.frontend ?? "react"}
    page Board(id: Order id) {
      route: "/board/:id"
      state { note: string = "" }
      ${body}
    }
  }
  deployable web { platform: web, design: ${opts.frontend === "vue" ? "vuetify" : "shadcn"}, targets: api, ui: Web, port: 3001 }
}
language Domain { term Order { plural: Orders } }
`);

const action = (arms: string) => `
      action cancel(id: Order id) { match await SalesApi.cancelOrder(id: id, reason: "r") { ${arms} } }
      body: Stack { Text { note }, Button { "Cancel", onClick: cancel("o-1") } }`;
const form = (arms: string) => `
      body: Stack { OperationForm { SalesApi.cancelOrder, onResult: r => match r { ${arms} } } }`;

async function errors(source: string): Promise<string[]> {
  return validateLoomModel(await buildLoomModel(source))
    .filter((d) => d.severity === "error")
    .map((d) => d.message);
}

describe("the `Ok` arm of an operation that answers nothing", () => {
  it("is accepted in an action and in a form's onResult", async () => {
    expect(await errors(model(action('Ok => { note := "y" } else => { note := "n" }')))).toEqual(
      [],
    );
    expect(await errors(model(form('Ok => toast("done")')))).toEqual([]);
  });

  it.each([
    ["an action", action('Order o => { note := "y" }')],
    ["a form", form('Order o => toast("done")')],
  ])("refuses an arm naming the aggregate in %s", async (_where, body) => {
    expect((await errors(model(body))).join("\n")).toContain("Write its success arm `Ok => …`");
  });

  it("refuses a binding on `Ok`", async () => {
    expect((await errors(model(action('Ok o => { note := "y" }')))).join("\n")).toContain(
      "binds 'o'",
    );
  });

  it("refuses `Ok` on an operation that answers a value", async () => {
    const source = model(action('Ok => { note := "y" }'), { result: ": Order" });
    expect((await errors(source)).join("\n")).toContain("name each arm by its type");
  });

  it("is refused on a frozen frontend", async () => {
    const source = model(action('Ok => { note := "y" }'), { frontend: "vue" });
    expect((await errors(source)).join("\n")).toContain("an `Ok => …` arm");
  });

  // Emitted source: no booted tier drives a page action, and `tsc` over a
  // response type that does not exist is what failed.
  it("reads no response on React", async () => {
    const files = await generateSystemFiles(
      model(action('Ok => { note := "y" } else => { note := "n" }')),
    );
    const page = [...files].find(([p]) => p.endsWith("pages/board.tsx"))![1];
    expect(page).toContain("refused = true;");
    expect(page).not.toContain("CancelOrderResponse");
    expect(page).not.toContain("result.type");
  });
});
