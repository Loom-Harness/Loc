// A list of a stored row belongs to the row.  A body that holds the row cannot change
// one, a value object's and a part's included, and a list a body hands in stays the
// body's: changing it afterwards would pass the invariants by.  Only hand-written code
// can do either; what a model can do is `row-lists.ddd`.

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { errorsIn } from "../../_helpers/generated-tsc.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const source = (persistence: string, shape: string) => `
system S {
  subdomain D {
    context C has handlers {
      valueObject Addr { street: string  tags: string[]  more: string[]?  derived all: string[] = tags }
      aggregate Order {
        status: string = "new"
        addr: Addr
        notes: string[]
        maybe: string[]?
        contains lines: Line[]
        entity Line { sku: string  tags: string[]  opt: string[]?  addr: Addr
          derived own: string[] = tags
          function held(): string[] = tags }
        invariant notes.count <= 2
        create(addr: Addr, notes: string[]) { addr := addr  notes := notes }
        operation note(notes: string[]) { notes := notes }
        operation hold(maybe: string[]?) { maybe := maybe }
        operation line(tags: string[]) { lines += Line { sku: "s", tags: tags, opt: tags, addr: addr } }
        operation tag(t: string) { addr := Addr { street: addr.street, tags: addr.tags + t, more: addr.more } }
        operation take() { notes := addr.tags }
        function held(): string[] = notes
        function block(): string[] { return notes }
        derived same: string[] = notes
      }
    }
  }
  api A has routes(of: D) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg${shape} }
  deployable d { platform: node ${persistence} contexts: [C] dataSources: [st] serves: A port: 4000 }
}
language Domain { term Order { plural: Orders } term Line { plural: Lines } }`;

const app = async (persistence = "", shape = ""): Promise<Map<string, string>> => {
  const files = await generateSystemFiles(source(persistence, shape));
  return new Map([...files].filter(([p]) => p.startsWith("d/")).map(([p, t]) => [p.slice(2), t]));
};

describe.each(["", "{ persistence: mikroorm }"])("a row's lists %s", (persistence) => {
  it.each([
    "",
    ", shape: { Order: embedded }",
    ", shape: { Order: document }",
  ])("compile in the row's own modules%s", async (shape) => {
    const files = await app(persistence, shape);
    // The stores need the driver's types, which only the corpus compile has
    // (`row-lists.ddd`).
    const own = ["order.ts", "value-objects.ts", "order.gates.ts", "order.wire.ts"];
    expect(
      errorsIn(
        files,
        own.map((f) => `c/${f}`),
      ),
    ).toEqual([]);
  });
});

describe("a body that holds a row", () => {
  it.each([
    ["the row's own", "order.notes.push('x')"],
    ["a value object's", "order.addr.tags.push('x')"],
    ["a part's", "order.lines[0]!.tags.push('x')"],
    ["a part's that may be absent", "order.lines[0]!.opt?.push('x')"],
    ["a part's value object's", "order.lines[0]!.addr.tags.push('x')"],
  ])("cannot change %s list", async (_what, act) => {
    const files = await app();
    const body = (line: string) =>
      new Map(files).set(
        "c/body.ts",
        `import type { LoadedOrder } from "./order.gates";\nexport const act = (order: LoadedOrder) => ${line};\n`,
      );
    expect(errorsIn(body(act), ["c/body.ts"]).join()).toMatch(/TS2339 Property 'push'/);
    const read = act.replace(/push\('x'\)/, "at(0)");
    expect(errorsIn(body(read), ["c/body.ts"])).toEqual([]);
  });
});

// biome-ignore lint/suspicious/noExplicitAny: the emitted classes, as a caller without types holds them.
type Emitted = any;

describe("the emitted classes", () => {
  let Order: Emitted;
  let Addr: Emitted;
  beforeAll(async () => {
    const files = await app();
    const loaded = new Map<string, Emitted>();
    const load = (path: string): Emitted => {
      const known = loaded.get(path);
      if (known) return known;
      const exports: Emitted = {};
      loaded.set(path, exports);
      const text = files.get(`${path}.ts`);
      if (text === undefined) return { uuidv7: () => crypto.randomUUID() };
      const js = ts.transpileModule(text, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const from = path.split("/").slice(0, -1);
      new Function("exports", "require", js)(exports, (spec: string) =>
        load(
          spec.startsWith(".")
            ? new URL(spec, `file:///${from.join("/")}/`).pathname.slice(1)
            : spec,
        ),
      );
      return exports;
    };
    Order = load("c/order").Order;
    Addr = load("c/value-objects").Addr;
  });
  const fresh = () => Order.create({ addr: new Addr("s", ["t"], null), notes: ["n"] });

  it("keep no list their caller holds", () => {
    const tags = ["t"];
    const notes = ["n"];
    const order = Order.create({ addr: new Addr("s", tags, tags), notes });
    tags.push("late");
    notes.push("late", "late");
    expect(order.addr.tags).toEqual(["t"]);
    expect(order.addr.more).toEqual(["t"]);
    expect(order.notes).toEqual(["n"]);

    const later = ["a"];
    order.note(later);
    order.hold(later);
    order.line(later);
    later.push("b", "c", "d");
    expect(order.notes).toEqual(["a"]);
    expect(order.maybe).toEqual(["a"]);
    expect(order.lines[0].tags).toEqual(["a"]);
    expect(order.lines[0].opt).toEqual(["a"]);
    order.hold(null);
    expect(order.maybe).toBeNull();
  });

  it("compare a list that may be absent", () => {
    const addr = (more: string[] | null) => new Addr("s", [], more);
    expect(addr(["a"]).equals(addr(["a"]))).toBe(true);
    expect(addr(null).equals(addr(null))).toBe(true);
    expect(addr(["a"]).equals(addr(["b"]))).toBe(false);
    expect(addr(["a"]).equals(addr(null))).toBe(false);
    expect(addr(null).equals(addr(["a"]))).toBe(false);
  });

  it("hand out no list of their own from a function or a derived member", () => {
    const order = fresh();
    order.line(["l"]);
    const line = order.lines[0];
    for (const list of [
      order.held(),
      order.block(),
      order.same,
      order.addr.all,
      line.own,
      line.held(),
    ])
      list.push("x");
    expect(order.notes).toEqual(["n"]);
    expect(order.addr.tags).toEqual(["t"]);
    expect(line.tags).toEqual(["l"]);
  });

  it("share no list between two of their fields, or two values of one", () => {
    const order = fresh();
    const before = order.addr;
    order.take();
    order.tag("u");
    expect(order.notes).toEqual(["t"]);
    expect(before.tags).toEqual(["t"]);
    expect(order.addr.tags).toEqual(["t", "u"]);
  });
});
