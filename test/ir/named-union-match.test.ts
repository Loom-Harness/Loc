// A `match` on a parameter typed by a named union (`payload Change = Add or
// Drop`) takes the variants the union lists, in its value and statement forms.
// A request record cannot hold a named union, so the parameter is a workflow
// create's.  Only the live backends render it.  What it answers on the wire is asserted in
// `test/behavioral/node-data-safety.ddd`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (body: string, platform = "node") => `
system S {
  subdomain D { context C has handlers {
    payload Add { n: int }
    payload Drop { m: int }
    payload Change = Add or Drop
    aggregate Item has crud { qty: int  operation add(n: int) { qty := qty + n } }
    ${body}
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: ${platform}, contexts: [C], dataSources: [st], serves: A, port: 3000 }
}`;

/** The distinct codes: a value in a workflow create is visited through the
 *  create and through the workflow, and reported from each. */
const codes = async (src: string) => [
  ...new Set(
    validateLoomModel(await buildLoomModel(src))
      .map((d) => d.code)
      .filter((c) => c?.startsWith("loom.match-") || c === "loom.target-frozen-unsupported"),
  ),
];

const VALUE = `workflow Size { create(item: Item id, c: Change) {
  send AddItem { id: item, n: match c { Add a => a.n, Drop d => d.m } }
} }`;
const STATEMENT = `workflow Apply { create(item: Item id, c: Change) {
  let i = Item.get(item)
  match c { Add a => { i.add(a.n) } Drop d => { i.add(0 - d.m) } }
} }`;
const WORKFLOW = `workflow W { create(item: Item id, c: Change) {
  match c { Add a => { send AddItem { id: item, n: a.n } } Drop d => { send AddItem { id: item, n: 0 - d.m } } }
} }`;

describe("match on a named union", () => {
  it.each([
    ["a value", VALUE],
    ["a statement", STATEMENT],
    ["a statement that sends", WORKFLOW],
  ])("sees the listed variants in %s", async (_name, body) => {
    expect(await codes(model(body))).toEqual([]);
  });

  it("is checked against the listed variants", async () => {
    expect(await codes(model(VALUE.replace(", Drop d => d.m", "")))).toEqual([
      "loom.match-non-exhaustive",
    ]);
    expect(await codes(model(VALUE.replace("Drop d => d.m", "Item d => d.qty")))).toContain(
      "loom.match-unknown-variant",
    );
  });

  it("still refuses a record that is no union", async () => {
    expect(await codes(model(VALUE.replace("c: Change)", "c: Add)")))).toEqual([
      "loom.match-non-union-subject",
    ]);
  });

  it.each([VALUE, STATEMENT, WORKFLOW])("is refused on a frozen backend (%#)", async (body) => {
    expect(await codes(model(body, "java"))).toEqual(["loom.target-frozen-unsupported"]);
  });
});
