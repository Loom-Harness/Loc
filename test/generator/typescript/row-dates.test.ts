// A JavaScript date can be changed in place.  A date of a stored row belongs to the row:
// changing one a body read off it, or one it handed in, changes no row, a value object's
// and a part's included.  Only hand-written code can try; the generated code calls no
// `Date` setter, so no booted tier reaches this.

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { errorsIn } from "../../_helpers/generated-tsc.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const source = `
system S {
  subdomain D {
    context C has handlers {
      valueObject Span { from: datetime  until: datetime?  marks: datetime[]
        invariant from != until
        derived begin: datetime = from
        function start(): datetime = from }
      valueObject Point { at: datetime }
      event Moved { order: Order id  at: datetime }
      aggregate Order {
        n: string
        at: datetime
        due: datetime?
        days: datetime[]
        span: Span
        point: Point
        contains lines: Line[]
        entity Line { sku: string  day: datetime }
        derived same: datetime = at
        derived later: datetime? = n == "x" ? at : null
        function held(): datetime = at
        function block(): datetime { let d = at  return d }
        create(n: string, at: datetime, due: datetime?, days: datetime[], span: Span, point: Point) {
          n := n  at := at  due := due  days := days  span := span  point := point
        }
        operation move(to: datetime): datetime { at := to  due := at  emit Moved { order: id, at: to }  return at }
        operation line(day: datetime) { lines += Line { sku: "s", day: day }  days += day }
      }
    }
  }
  api A has routes(of: D) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
}
language Domain { term Order { plural: Orders } term Line { plural: Lines } }`;

// biome-ignore lint/suspicious/noExplicitAny: the emitted classes, as a caller without types holds them.
type Emitted = any;

const DAY = "2026-05-04T00:00:00.000Z";
const day = () => new Date(DAY);
/** Changes every date `value` holds, in place. */
const spoil = (value: Date | readonly Date[]): void => {
  for (const d of [value].flat()) d.setUTCFullYear(1990);
};

describe("a row's dates", () => {
  let files: Map<string, string>;
  let Order: Emitted;
  let values: Emitted;
  beforeAll(async () => {
    files = new Map(
      [...(await generateSystemFiles(source))]
        .filter(([p]) => p.startsWith("d/"))
        .map(([p, t]) => [p.slice(2), t]),
    );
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
    values = load("c/value-objects");
  });

  const fresh = () =>
    Order.create({
      n: "x",
      at: day(),
      due: day(),
      days: [day()],
      span: new values.Span(day(), null, [day()]),
      point: new values.Point(day()),
    });
  const stored = (order: Emitted): string =>
    JSON.stringify([order.at, order.due, order.days, order.span, order.point, order.lines[0]?.day]);

  it("compile in the row's own modules", () => {
    const own = ["c/order.ts", "c/value-objects.ts", "c/order.gates.ts", "c/order.wire.ts"];
    expect(errorsIn(files, own)).toEqual([]);
  });

  it("keep their value when one read off the row is changed", () => {
    const order = fresh();
    order.line(day());
    const before = stored(order);
    expect(before).not.toContain("1990");
    for (const read of [
      order.at,
      order.due,
      order.days,
      order.same,
      order.later,
      order.held(),
      order.block(),
      order.span.from,
      order.span.marks,
      order.span.begin,
      order.span.start(),
      order.point.at,
      order.lines[0].day,
    ])
      spoil(read);
    expect(stored(order)).toBe(before);
  });

  it("keep their value when one handed in is changed afterwards", () => {
    const given = day();
    const order = Order.create({
      n: "x",
      at: given,
      due: given,
      days: [given],
      span: new values.Span(given, null, [given]),
      point: new values.Point(given),
    });
    order.line(given);
    const before = stored(order);
    const to = day();
    spoil(given);
    expect(stored(order)).toBe(before);

    const answered = order.move(to);
    spoil(to);
    spoil(answered);
    expect(order.at.toISOString()).toBe(DAY);
    expect(order.pullEvents().at(-1).at.toISOString()).toBe(DAY);
  });

  it("of a value object rebuilt from the store are its own, and it reads like any other", () => {
    const span = values.Span._fromStored(day(), day(), [day()]);
    spoil(span.from);
    spoil(span.until);
    expect(JSON.parse(JSON.stringify(span))).toEqual({ from: DAY, until: DAY, marks: [DAY] });
    expect({ ...span }.from).toEqual(day());
    const point = new values.Point(day());
    expect(point.equals(new values.Point(day()))).toBe(true);
    expect(point).toEqual(new values.Point(day()));
    expect(point).not.toEqual(new values.Point(new Date(0)));
  });
});
