import { describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";

// A `ui` calls on an aggregate only what its api serves.  `create`, `update`
// and `delete` exist only where the aggregate declares them, whichever way the
// call is spelled.

const model = (agg: string, ui: string) => `
system S { subdomain D { context C has handlers {
  aggregate Order ${agg} { code: string  operation confirm() { } }
} }
api A has routes(of: D)
ui W { api Shop: A  ${ui} }
storage pg { type: postgres }
resource st { for: C, kind: state, use: pg }
deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
deployable w { platform: web targets: d ui: W { Shop: d } design: shadcn port: 3000 } }`;

const page = (body: string, extra = "") => `page Home { route: "/"  ${extra} body: ${body} }`;
const onClick = (stmt: string) => page('Button { "Go", onClick: go }', `action go() { ${stmt} }`);

/** Every place a page can call `verb`, keyed by how it is written. */
const PLACES: [string, string, string][] = [
  ["a statement through a handle", "create", onClick('Shop.Order.create(code: "x")')],
  ["a statement by name", "delete", onClick('Order.delete("x")')],
  ["a lambda", "delete", page('Button { "Go", onClick: e => { Shop.Order.delete("x") } }')],
  [
    "a store action",
    "create",
    `store S { action go() { Shop.Order.create(code: "x") } }  ${page('Button { "Go", onClick: S.go }')}`,
  ],
  [
    "a component action",
    "delete",
    `component K() { action go() { Shop.Order.delete("x") }  body: Button { "Go", onClick: go } }  ${page("K {}")}`,
  ],
  [
    "an operation form",
    "update",
    `page D { route: "/o/:id"  body: OperationForm { of: Order, op: update } }`,
  ],
];

async function codes(src: string): Promise<{ code: string; message: string }[]> {
  const report = await validate(src);
  return report.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: String(d.code), message: d.message }));
}

const UNKNOWN = "loom.ui-api-operation-unknown";

describe("a ui calls only what an aggregate's api serves", () => {
  it.each(PLACES)("refuses %s calling a missing `%s`", async (_, verb, ui) => {
    const refused = (await codes(model("", ui))).filter((e) => e.code === UNKNOWN);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.message).toContain(`'Order' has no '${verb}'`);
    expect(refused[0]!.message).toContain("has crud");
  });

  it.each(PLACES)("accepts %s once the aggregate has `%s`", async (_, __, ui) => {
    const after = (await codes(model("has crud", ui))).map((e) => e.code);
    expect(after).not.toContain(UNKNOWN);
  });

  it("refuses a workflow or a domain service called by name", async () => {
    const src = model("", onClick("Flow.run()")).replace(
      "aggregate Order",
      "workflow Flow { create(x: int) { let y = x } }\n  aggregate Order",
    );
    expect((await codes(src)).map((e) => e.code)).toContain("loom.statement-receiver");
  });

  it("refuses a call on a plain state value", async () => {
    const errs = await codes(
      model(
        "",
        page(
          'Button { "Go", onClick: go }',
          'state { k: string = "a" }  action go() { k.bogus() }',
        ),
      ),
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.unresolved-member"]);
  });
});
