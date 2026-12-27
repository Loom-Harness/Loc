// A value object never changes: an assignment into one is refused, with the
// replacement that does it (`loom.assign-into-value-object`).

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const model = (op: string, fold = "label := e.t") => `
valueObject Geo { lat: int  tags: string[] }
system S {
  subdomain D {
    context C {
      valueObject Addr { street: string  tags: string[]  geo: Geo }
      aggregate Order has crud {
        addr: Addr
        maybe: Addr?
        tags: string[]
        contains bill: Bill?
        entity Bill { city: string  addr: Addr }
        operation go(t: string, n: int) { ${op} }
      }
      event Opened { log: Log id }
      event Tagged { log: Log id, t: string }
      aggregate Log persistedAs: eventLog {
        label: string
        addr: Addr
        create open() { emit Opened { log: id } }
        operation tag(t: string) { emit Tagged { log: id, t: t } }
        apply(e: Opened) {
          label := ""
          addr := Addr { street: "", tags: [], geo: Geo { lat: 0, tags: [] } }
        }
        apply(e: Tagged) { ${fold} }
      }
      projection Folded keyed by log {
        log: Log id
        addr: Addr
        on(e: Tagged) { ${fold.startsWith("addr") ? fold : ""} }
      }
    }
  }
  ui W {
    page P {
      route: "/"
      state { addr: Geo = Geo { lat: 1, tags: [] } }
      action move() { addr.lat := 2 }
      body: Text { "x" }
    }
  }
}
language Domain { term Order { plural: Orders } term Log { plural: Logs } }`;

const errors = async (op: string, fold?: string) =>
  (await parseString(model(op, fold), { validate: true })).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => ({ code: d.code, message: d.message }));

describe("an assignment into a value object", () => {
  it.each([
    ["addr.street := t", "addr := addr with { street: t }"],
    ["this.addr.street := t", "addr := addr with { street: t }"],
    ["maybe.street := t", "maybe := maybe with { street: t }"],
    ["addr.tags += t", "addr := addr with { tags: addr.tags + t }"],
    ["addr.tags -= t", "addr := addr with { tags: addr.tags.where(x => x != t) }"],
    ["addr.geo.lat := n", "addr := addr with { geo: addr.geo with { lat: n } }"],
    ["addr.geo.tags += t", "addr := addr with { geo: addr.geo with { tags: addr.geo.tags + t } }"],
  ])("is refused, with the replacement: %s", async (op, whole) => {
    const found = await errors(op);
    expect(found.map((e) => e.code)).toEqual(["loom.assign-into-value-object"]);
    expect(found[0]!.message).toContain(`\`${whole}\``);
  });

  it("is refused in every fold that writes state", async () => {
    const found = await errors("tags += t", "addr.street := e.t");
    expect(found.map((e) => e.code)).toEqual([
      "loom.assign-into-value-object", // the `apply`
      "loom.assign-into-value-object", // the projection's `on`
    ]);
  });
});

it("is refused in a part too, which keeps its id", async () => {
  const found = await errors("precondition bill != null  bill.addr.street := t");
  expect(found.map((e) => e.code)).toEqual(["loom.assign-into-value-object"]);
  expect(found[0]!.message).toContain("`bill.addr := bill.addr with { street: t }`");
});

it("a write to a member, and into a page's state, stays legal", async () => {
  expect(await errors("tags += t")).toEqual([]);
});
