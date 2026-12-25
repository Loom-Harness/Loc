// A queryHandler answers a workflow's instances or a projection's rows as a page
// where live targets alone serve the context; a frozen target reads the list.
// What the booted `paged-lists` fixture cannot show is here: the refusals, the
// list a frozen context keeps, and how a generated test reads each.

import { describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = (handlers = "", platform = "node") => `
system S {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order has crud { code: string  total: int  operation pay() { emit Paid { order: id } } }
      event Paid { order: Order id }
      workflow Ship {
        order: Order id
        parcels: int = 0
        create(p: Paid) by p.order { parcels := 1 }
      }
      projection Cheap { from Order as o where o.total < 100 }
      projection Book keyed by order { order: Order id  hits: int = 0  on(p: Paid) { hits := hits + 1 } }
      ${handlers}
    }
  }
  api A has routes(of: Sales) { }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable d { platform: ${platform} contexts: [Ordering] dataSources: [st] serves: A port: 4000 }
  test e2e "lists" against d {
    expect(A.listShipInstances().items.length).toBe(0)
    expect(A.listCheap().items.length).toBe(0)
  }
}
language Domain { term Order { plural: Orders } }`;

const errors = async (src: string) =>
  (await validate(src)).diagnostics.filter((d) => d.severity === "error").map((d) => d.code);

describe("a list read returned by a handler", () => {
  const lists = {
    "ShipInstance[] { let r = Ship.instances()  return r }": "loom.instance-read-unpaged",
    "Cheap[] { let r = Cheap.all()  return r }": "loom.projection-read-unpaged",
    "Book[] { let r = Book.all()  return r }": "loom.projection-read-unpaged",
  };
  for (const [body, code] of Object.entries(lists)) {
    it(`refuses ${body.split(" ")[0]} on node and admits its page`, async () => {
      const handler = `queryHandler Rows(): ${body}`;
      expect(await errors(SRC(handler))).toEqual([code]);
      expect(await errors(SRC(handler.replace("[]", " paged")))).toEqual([]);
    });
  }

  it.each([
    ["int { let r = Ship.instances()  return r.count }", "loom.instance-read-unpaged", "count()"],
    [
      "Cheap? { let r = Cheap.all()  return r.firstOrNull }",
      "loom.projection-read-unpaged",
      "load the aggregate it comes from",
    ],
    [
      "int { let b = Book.all()  let o = Book.get(id)  return o.hits + b.count }",
      "loom.projection-read-unpaged",
      "Book.get(key)",
    ],
  ])("refuses a handler that computes from every row: %s", async (body, code, fix) => {
    const src = SRC(`queryHandler Computed(id: Order id): ${body}`);
    expect(await errors(src)).toEqual([code]);
    const found = (await validate(src)).diagnostics.find((d) => d.code === code)!;
    expect(found.message).toContain("to compute its answer");
    expect(found.message).toContain(fix);
    // A frozen target, which has no page read, computes from the list.
    expect(await errors(src.replace("platform: node", "platform: python"))).not.toContain(code);
  });

  // A `keyed by` query-time projection is rows read with `all()`: the scaffold
  // writes its handler and route, and it has no read by key.
  it("reads a keyed query-time projection by `all()` and not by key", async () => {
    const open =
      "projection Open keyed by order { order: Order id  from Order as o  select order = o.id }";
    expect(
      await errors(
        SRC(`${open}
      queryHandler Rows(): Open paged { let r = Open.all()  return r }`),
      ),
    ).toEqual([]);
    expect(
      await errors(
        SRC(`${open}
      queryHandler One(id: Order id): Open { let r = Open.get(id)  return r }`),
      ),
    ).toEqual(["loom.projection-read-shape"]);
    const routed = [...(await generateSystemFiles(SRC(open)))].find(([path]) =>
      path.endsWith("a/routes.ts"),
    )![1];
    expect(routed).toContain('operationId: "listOpen"');
  });

  it("admits one row, and a count the database computes", async () => {
    expect(
      await errors(
        SRC(`projection Totals { ships: int  from Ship as s  select ships = count() }
      queryHandler Sum(id: Order id): int {
        let t = Totals.get()
        let b = Book.get(id)
        let s = Ship.instance(id)
        return t.ships + b.hits + s.parcels
      }`),
      ),
    ).toEqual([]);
  });

  it("checks the page's rows against the record it declares", async () => {
    expect(
      await errors(SRC("queryHandler Rows(): Book paged { let r = Cheap.all()  return r }")),
    ).toEqual(["loom.return-type-mismatch"]);
  });
});

describe("a hand-declared instance record", () => {
  it("answers the state fields it names and no others", async () => {
    const src = SRC(`response OrderResponse { code: string  total: int }
      response ShipInstance { order: Order id }
      queryHandler Ships(): ShipInstance paged { let r = Ship.instances()  return r }`)
      .replace(" has handlers", "")
      .replace("api A has routes(of: Sales) { }", 'api A { route GET "/ships" -> Ordering.Ships }')
      .replace(/ {2}test e2e[\s\S]*?\n {2}}\n/, "");
    expect(await errors(src)).toEqual([]);
    const files = await generateSystemFiles(src);
    const routes = [...files].find(([, text]) => text.includes('path: "/ships"'))![1];
    // Read off the text: no fixture hides a workflow's state on the wire.
    expect(routes).toContain("z.array(ShipInstanceResponse.pick({ order: true }))");
    // The page leaves through the record's serializer, which writes `order` alone.
    expect(routes).toMatch(
      /wirePage\(await readShipInstancePage\(.*\(item\) => shipInstanceWire\(/,
    );
    const serializer = files.get("d/ordering/record-wires.ts") ?? "";
    expect(/function shipInstanceWire[\s\S]*?\n}/.exec(serializer)?.[0]).toContain(
      "return wire({ order: r.order as string });",
    );
  });
});

describe("what `has handlers` writes", () => {
  // Read off the text: an untyped answer boots and answers the same body.
  it("declares the rows of every page, as the reference contract does", async () => {
    const files = await generateSystemFiles(SRC());
    const routes = [...files].find(([, text]) => text.includes('path: "/projections/cheap"'))![1];
    const doc = JSON.parse(files.get("contracts/d.openapi.json")!) as {
      components: { schemas: Record<string, unknown> };
    };
    for (const [page, row] of [
      ["CheapPaged", "CheapRow"],
      ["BookPaged", "BookResponse"],
    ]) {
      expect(doc.components.schemas).toHaveProperty(page!);
      expect(routes).toMatch(new RegExp(`z\\.array\\(${row}\\)[^\n]*\\.openapi\\("${page}"\\)`));
    }
  });

  it("answers pages on node, and lists where a frozen backend serves the context", async () => {
    const routes = async (platform: string) => {
      const files = await generateSystemFiles(SRC("", platform));
      const doc = JSON.parse(files.get("contracts/d.openapi.json")!) as {
        paths: Record<string, { get: { responses: Record<string, unknown> } }>;
      };
      return [
        "/api/workflows/ship/instances",
        "/api/projections/cheap",
        "/api/projections/book",
      ].map((p) => /"[^"]*Paged"/.test(JSON.stringify(doc.paths[p]!.get.responses["200"])));
    };
    expect(await routes("node")).toEqual([true, true, true]);
    expect(await routes("python")).toEqual([false, false, false]);
  });
});

describe("a generated test's list read", () => {
  const suite = async (platform: string): Promise<string> =>
    [...(await generateSystemFiles(SRC("", platform)))].find(([p]) =>
      p.endsWith(".e2e.test.ts"),
    )![1];

  it("reads the page a live backend answers, with no helper", async () => {
    const text = await suite("node");
    expect(text).toContain("await get(`${base}/api/workflows/ship/instances`)");
    expect(text).not.toContain("asPage");
  });

  // The frozen legs boot this; here is what they cannot show, that the page is
  // made of every row.
  it("reads a frozen backend's whole list as one page", async () => {
    const text = await suite("python");
    expect(text).toContain("await asPage(get(`${base}/api/workflows/ship/instances`))");
    const helper = /async function asPage[\s\S]*?\n}\n/
      .exec(text)![0]
      .replace(/: Promise<\w+>+/g, "");
    const asPage = new Function(`${helper}; return asPage;`)();
    const page = { items: [1, 2], page: 1, pageSize: 2, total: 2, totalPages: 1 };
    expect(await asPage(Promise.resolve([1, 2]))).toEqual(page);
    expect(await asPage(Promise.resolve(page))).toEqual(page);
  });
});
