// What the reference contract of a live backend says an answer or a paging
// control may be, where the model decides it: the refusals of a `unique` key,
// the miss of a `T?` read, the paging keys and the null of an optional column.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

type Schema = { type?: unknown; enum?: string[]; $ref?: string; anyOf?: Schema[] } & {
  properties?: Record<string, Schema>;
  required?: string[];
};
type Operation = {
  parameters?: { name: string; schema: Schema }[];
  responses: Record<string, { content?: Record<string, { schema: Schema }> }>;
};

const SRC = `
system S {
  roles { buyer }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context Shop has handlers {
      enum Size { Small, Large }
      aggregate Item has crud {
        code: string
        note: string
        size: Size?
        unique (code)
        operation recode(c: string) { code := c }
        operation jot(n: string) { note := n }
      }
      valueObject Contact { name: string }
      aggregate Vendor has crud { contact: Contact mask unless currentUser.role == buyer }
      aggregate Bin has crud { label: string }
      criterion From(c: string) of Item = this.code >= c
      projection BySize { size: Size?  n: int  from Item as i  group by i.size  select size = i.size, n = count() }
      event Binned { bin: Bin id }
      projection Fill keyed by bin {
        bin: Bin id  times: int  note: string?  cost: int mask unless currentUser.role == buyer
        on(e: Binned) { times += 1 }
      }
      query Some { c: string }
      queryHandler Some(q: Some): Item paged { let r = Item.all(From(q.c)) return r }
      query One { code: string }
      queryHandler One(q: One): Item? { return Item.findBy(code: q.code) }
      command Stock { code: string }
      commandHandler Take(cmd: Stock): Item id {
        let i = Item.create(code: cmd.code, note: "")
        return i.id
      }
      command Recode { item: Item id  to: string }
      commandHandler Recode(cmd: Recode) { let i = Item.get(cmd.item)  i.recode(cmd.to) }
      command Jot { item: Item id  n: string }
      commandHandler Jot(cmd: Jot) { let i = Item.get(cmd.item)  i.jot(cmd.n) }
      command Refill { code: string }
      workflow Refilling { create(r: Refill) { send Stock { code: r.code } } }
      aggregate Crate is optimisticallyConcurrent, has crud {
        label: string
        operation mark(l: string) { label := l }
      }
      command Mark { crate: Crate id  l: string }
      commandHandler Mark(cmd: Mark) { let c = Crate.get(cmd.crate)  c.mark(cmd.l) }
      command Packed { l: string }
      commandHandler Packed(cmd: Packed): Crate id { let c = Crate.create(label: cmd.l)  c.mark("x")  return c.id }
      command Handled { crate: Crate id }
      commandHandler HandledHandler(cmd: Handled) extern;
      workflow Marking { create(crate: Crate id) { send MarkCrate { id: crate, l: "x" } } }
      workflow Handling { create(crate: Crate id) { send Handled { crate: crate } } }
      workflow Packing { create(l: string) { send CreateCrate { label: l } } }
    }
  }
  api A has routes(of: D) {
    route GET "/some" send Shop.Some
    route GET "/one/{code}" send Shop.One
    route POST "/stock" send Shop.Stock
    route POST "/recode/{item}" send Shop.Recode
    route POST "/jot/{item}" send Shop.Jot
    route POST "/mark/{crate}" send Shop.Mark
    route POST "/packed" send Shop.Packed
    route POST "/handled" send Shop.Handled
  }
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg }
  deployable d { platform: node, contexts: [Shop], dataSources: [st], serves: A, port: 4000, auth: required }
}
language Domain {
  term Item { plural: Items }
  term Bin { plural: Bins }
  term Vendor { plural: Vendors }
  term Crate { plural: Crates }
}
`;

const document = (async () => {
  const files = await generateSystemFiles(SRC);
  return JSON.parse(files.get("contracts/d.openapi.json")!) as {
    paths: Record<string, Record<string, Operation>>;
    components: { schemas: Record<string, Schema> };
  };
})();

const operation = async (method: string, path: string): Promise<Operation> => {
  const op = (await document).paths[path]?.[method];
  expect(op, `${method} ${path}`).toBeDefined();
  return op!;
};
const statuses = async (method: string, path: string): Promise<string[]> =>
  Object.keys((await operation(method, path)).responses);

describe("a write under a `unique` key", () => {
  it.each([
    ["the create", "post", "/api/items"],
    ["an operation that writes the key", "post", "/api/items/{id}/recode"],
    ["a handler that creates the row", "post", "/api/stock"],
    ["a handler that calls such an operation", "post", "/api/recode/{item}"],
    ["a workflow that sends to such a handler", "post", "/api/workflows/refilling"],
  ])("%s declares the 409", async (_what, method, path) => {
    expect(await statuses(method, path)).toContain("409");
  });

  it.each([
    ["a create with no key", "post", "/api/bins"],
    ["an operation that leaves the key alone", "post", "/api/items/{id}/jot"],
    ["a handler that calls such an operation", "post", "/api/jot/{item}"],
  ])("%s declares none", async (_what, method, path) => {
    expect(await statuses(method, path)).not.toContain("409");
  });
});

describe("a routed `T?` read", () => {
  it("declares the 404 its miss answers, and a 200 that is never null", async () => {
    const op = await operation("get", "/api/one/{code}");
    expect(Object.keys(op.responses)).toContain("404");
    expect(op.responses["200"]!.content!["application/json"]!.schema).toEqual({
      $ref: "#/components/schemas/ItemResponse",
    });
  });
});

describe("the controls of a paged read", () => {
  it.each([
    "/api/some",
    "/api/items",
  ])("%s names the keys and directions it takes", async (path) => {
    const params = (await operation("get", path)).parameters!;
    const values = (name: string) => params.find((p) => p.name === name)!.schema.enum;
    expect(values("dir")).toEqual(["asc", "desc", ""]);
    expect(values("sort")).toEqual(["id", "code", "note", ""]);
  });
});

describe("a query-time projection's row", () => {
  it("allows null for an optional enum column", async () => {
    const row = (await document).components.schemas.BySizeRow!;
    expect(row.properties!.size).toEqual({
      type: ["string", "null"],
      enum: ["Small", "Large", null],
    });
    expect(row.properties!.n!.type).toBe("integer");
  });
});

describe("a masked value object", () => {
  it("may be null, as the answer to a refused caller is", async () => {
    const item = (await document).components.schemas.VendorResponse!;
    expect(item.properties!.contact).toEqual({
      anyOf: [{ $ref: "#/components/schemas/Contact" }, { type: "null" }],
    });
  });
});

describe("a route whose body changes a row another request may have changed", () => {
  it.each([
    ["a handler that loads it", "/api/mark/{crate}"],
    ["a hand-written handler", "/api/handled"],
    ["a workflow that sends to such a handler", "/api/workflows/marking"],
    ["a workflow that sends to a hand-written one", "/api/workflows/handling"],
  ])("declares the 409 of %s", async (_who, path) => {
    expect(await statuses("post", path)).toContain("409");
  });

  it.each([
    ["creates the row", "/api/packed"],
    ["sends the create of one", "/api/workflows/packing"],
    ["changes a row that keeps no version", "/api/jot/{item}"],
  ])("declares none where the body %s", async (_what, path) => {
    expect(await statuses("post", path)).not.toContain("409");
  });
});

describe("a row of a folded projection", () => {
  it("requires each field a fold seeds, and answers null for an optional or masked one", async () => {
    const row = (await document).components.schemas.FillResponse!;
    expect(row.required).toEqual(["bin", "times"]);
    expect(row.properties?.times?.type).toBe("integer");
    expect(row.properties?.note?.type).toEqual(["string", "null"]);
    expect(row.properties?.cost?.type).toEqual(["integer", "null"]);
  });
});
