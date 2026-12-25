// Holds D-TYPED-EXITS (docs/decisions/D-TYPED-EXITS.md).
// The node kit's answer door (`kit/node/platform/wire`).  What must NOT compile
// is stated with `@ts-expect-error`: `npm run test:typecheck` (project
// `kit/node/tsconfig.json`) fails when one of those lines starts to compile.
import { Decimal } from "decimal.js";
import { type Context, Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  answer,
  answerBytes,
  answerEmpty,
  answerProblem,
  noValue,
  release,
  type Snapshot,
  snapshot,
  type Wire,
  wire,
  wireArm,
  wireList,
  wirePage,
} from "~/platform/wire";

class Employee {
  readonly id: string;
  private readonly _salary: number;
  constructor(id: string, salary: number) {
    this.id = id;
    this._salary = salary;
  }
  get salary(): number {
    return this._salary;
  }
}

type Row = { id: string; salary: number | null };

const employeeWire = (e: Employee, sees: boolean): Wire<Row> =>
  wire({ id: e.id, salary: sees ? e.salary : null });
const employeeSnapshot = (e: Employee): Snapshot<Row> => snapshot({ id: e.id, salary: e.salary });

const ada = new Employee("1", 92000);

async function reply(handler: (c: Context) => Response | Promise<Response>): Promise<Response> {
  const app = new Hono();
  app.get("/x/1", (c) => handler(c));
  return app.request("/x/1");
}

describe("node kit: answer", () => {
  it("sends a serialized value and a scalar at the given status", async () => {
    const row = await reply((c) => answer(c, employeeWire(ada, false), 201) as never);
    expect(row.status).toBe(201);
    expect(row.headers.get("content-type")).toContain("application/json");
    expect(await row.json()).toEqual({ id: "1", salary: null });
    expect(await (await reply((c) => answer(c, 7, 200) as never)).json()).toBe(7);
    expect(await (await reply((c) => answer(c, null, 200) as never)).json()).toBeNull();
  });

  it("takes a value that is serialized or absent", async () => {
    const maybe = employeeWire(ada, true) as Wire<Row> | null;
    expect(await (await reply((c) => answer(c, maybe, 200) as never)).json()).toEqual({
      id: "1",
      salary: 92000,
    });
  });

  it("answerEmpty sends the status and nothing else", async () => {
    for (const status of [201, 202, 204] as const) {
      const res = await reply((c) => answerEmpty(c, status));
      expect(res.status).toBe(status);
      expect(await res.text()).toBe("");
      expect(res.headers.get("content-type")).toBeNull();
    }
    // @ts-expect-error a 200 has a body
    const rejected = (c: Context) => answerEmpty(c, 200);
    expect(rejected).toBeTypeOf("function");
  });

  it("does not compile for a value no serializer made for the caller", () => {
    const row = employeeWire(ada, false);
    const rejected = (c: Context) => [
      // @ts-expect-error the domain object
      answer(c, ada, 200),
      // @ts-expect-error the unredacted projection
      answer(c, employeeSnapshot(ada), 200),
      // @ts-expect-error a value whose type was cast away
      answer(c, row as unknown, 200),
      // @ts-expect-error a serialized row with a raw field spread over it
      answer(c, { ...row, salary: ada.salary }, 200),
      // @ts-expect-error a list of raw rows
      answer(c, [ada], 200),
      // @ts-expect-error raw or absent
      answer(c, ada as Employee | null, 200),
    ];
    expect(rejected).toBeTypeOf("function");
  });
});

describe("node kit: answerBytes", () => {
  const bytes = new Uint8Array([9, 0, 255, 128, 9]).subarray(1, 4);
  const stored = (contentType: string) =>
    reply((c) => answerBytes(c, release({ body: bytes, contentType })));

  it("sends the bytes of a view, not of the buffer behind it, and lets nothing keep them", async () => {
    const res = await stored("image/png");
    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0, 255, 128]);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it.each([
    ["image/png", "inline"],
    ["IMAGE/JPEG", "inline"],
    ["text/plain;charset=utf-8", "inline"],
    ["application/pdf", "inline"],
    ["video/mp4", "inline"],
    ["text/html", "attachment"],
    ["Text/HTML; charset=utf-8", "attachment"],
    ["image/svg+xml", "attachment"],
    ["Image/SVG+xml", "attachment"],
    ["application/xhtml+xml", "attachment"],
    ["text/xml", "attachment"],
    ["text/plainish", "attachment"],
    ["application/octet-stream", "attachment"],
  ])("%s is answered %s", async (contentType, disposition) => {
    const res = await stored(contentType);
    expect(res.headers.get("content-type")).toBe(contentType);
    expect(res.headers.get("content-disposition")).toBe(disposition);
  });

  it.each([
    "",
    "png",
    "image/png\u20ac",
    "image/png, text/html",
    "text/html\r\nx: y",
  ])("a recorded type that is none is answered as bytes: %j", async (contentType) => {
    const res = await stored(contentType);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });

  it("does not compile for an object the files store did not release", () => {
    const rejected = (c: Context) => [
      // @ts-expect-error an object read from the store, and no more
      answerBytes(c, { body: bytes, contentType: "text/plain" }),
      // @ts-expect-error a released object with other bytes spread over it
      answerBytes(c, { ...release({ body: bytes, contentType: "text/plain" }), body: bytes }),
    ];
    expect(rejected).toBeTypeOf("function");
  });
});

describe("node kit: serialized shapes", () => {
  it("wireList, wirePage and wireArm keep the mark and the data", async () => {
    const list = await reply((c) => answer(c, wireList([employeeWire(ada, true)]), 200) as never);
    expect(await list.json()).toEqual([{ id: "1", salary: 92000 }]);

    const page = { items: [ada], page: 1, total: 1 };
    const paged = await reply(
      (c) =>
        answer(
          c,
          wirePage(page, (e: Employee) => employeeWire(e, false)),
          200,
        ) as never,
    );
    expect(await paged.json()).toEqual({ items: [{ id: "1", salary: null }], page: 1, total: 1 });
    expect(page.items[0]).toBe(ada);

    const arm = await reply(
      (c) => answer(c, wireArm("Employee", employeeWire(ada, false)), 200) as never,
    );
    expect(await arm.text()).toBe('{"type":"Employee","id":"1","salary":null}');
  });

  it("do not compile over raw rows", () => {
    const rejected = () => [
      // @ts-expect-error raw rows
      wireList([ada]),
      // @ts-expect-error a row function that serializes nothing
      wirePage({ items: [ada] }, (e: Employee) => e),
      // @ts-expect-error a raw arm
      wireArm("Employee", ada),
    ];
    expect(rejected).toBeTypeOf("function");
  });
});

describe("node kit: answerProblem", () => {
  it("writes the standard members, params, errors and headers", async () => {
    const res = await reply((c) =>
      answerProblem(
        c,
        422,
        {
          title: "Unprocessable Entity",
          detail: "Too few",
          code: "Shop.Order.rule.min",
          params: { min: 1, price: { amount: "2.5000" } },
          errors: [{ pointer: "/qty", message: "Too few", params: { min: 1 } }],
        },
        { "x-request-id": "r1" },
      ),
    );
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(res.headers.get("x-request-id")).toBe("r1");
    expect(await res.json()).toEqual({
      type: "about:blank",
      title: "Unprocessable Entity",
      status: 422,
      detail: "Too few",
      instance: "/x/1",
      code: "Shop.Order.rule.min",
      params: { min: 1, price: { amount: "2.5000" } },
      errors: [{ pointer: "/qty", message: "Too few", params: { min: 1 } }],
    });
  });

  it("sends a declared error's fields, which cannot replace a standard member", async () => {
    const res = await reply((c) =>
      answerProblem(c, 409, {
        type: "/errors/declined",
        title: "Declined",
        detail: "Declined",
        code: "Bank.Declined.message",
        fields: { available: 3, status: 200, instance: "/elsewhere" },
      }),
    );
    expect(await res.json()).toEqual({
      available: 3,
      type: "/errors/declined",
      title: "Declined",
      status: 409,
      detail: "Declined",
      instance: "/x/1",
      code: "Bank.Declined.message",
    });
  });

  it("does not compile for a class instance in params or fields", () => {
    const head = { title: "t", detail: "d", code: "c" };
    const rejected = (c: Context) => [
      // @ts-expect-error a domain object
      answerProblem(c, 422, { ...head, params: { who: ada } }),
      // @ts-expect-error a decimal, which has no wire form of its own
      answerProblem(c, 422, { ...head, params: { price: new Decimal(1) } }),
      // @ts-expect-error a date
      answerProblem(c, 422, { ...head, fields: { at: new Date() } }),
    ];
    expect(rejected).toBeTypeOf("function");
  });
});

describe("noValue()", () => {
  it("refuses to serialize, naming the member", () => {
    const row: { at: string | null } = { at: null };
    expect(() => wire({ at: row.at == null ? noValue("at") : row.at })).toThrow(/'at'.*required/);
  });
});
