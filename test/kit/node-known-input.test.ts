// The node kit's check of what a request may carry (`kit/node/platform/known-input`),
// on the zod schemas a generated route declares.  The booted app is asked by
// `test/behavioral/unknown-input.mjs`.
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import { type InputSchema, unknownKeys } from "~/platform/known-input";
import { serve } from "~/platform/route";
import { answerEmpty } from "~/platform/wire";
import { READ_ONLY_INPUT, UNKNOWN_INPUT } from "../../src/ir/plan/unknown-input.js";

const unknown = (schema: z.ZodType, value: unknown): string[] =>
  unknownKeys(schema as unknown as InputSchema, value).map((k) => k.path.join("."));

const Address = z.object({ street: z.string() }).openapi("Address");

describe("node kit: known input", () => {
  it("looks through every wrapper a request schema uses", () => {
    const wrapped = z
      .object({
        a: Address.nullish(),
        b: z.array(Address).default([]),
        c: Address.refine((v) => v.street !== ""),
        d: z.preprocess((v) => v, Address),
        e: Address.transform((v) => v.street),
      })
      .refine(() => true);
    const bad = { street: "s", zip: 1 };
    expect(unknown(wrapped, { a: bad, b: [bad], c: bad, d: bad, e: bad })).toEqual([
      "a.zip",
      "b.0.zip",
      "c.zip",
      "d.zip",
      "e.zip",
    ]);
    expect(unknown(wrapped, { a: null })).toEqual([]);
  });

  it("reads a union by its tag, and a value of no declared shape not at all", () => {
    const union = z.object({
      paid: z.discriminatedUnion("type", [
        z.object({ type: z.literal("card"), last4: z.string() }),
        z.object({ type: z.literal("cash") }),
      ]),
      any: z.unknown(),
      map: z.record(z.string(), z.number()),
    });
    const value = { any: { x: 1 }, map: { x: 1 } };
    expect(unknown(union, { ...value, paid: { type: "card", last4: "1" } })).toEqual([]);
    expect(unknown(union, { ...value, paid: { type: "cash", last4: "1" } })).toEqual([
      "paid.last4",
    ]);
    // An unknown tag is the schema's own refusal.
    expect(unknown(union, { ...value, paid: { type: "cheque", no: 1 } })).toEqual([]);
  });

  it("answers the code the clients word", () => {
    const [key] = unknownKeys(Address as unknown as InputSchema, { x: 1 });
    expect(key?.params.code).toBe(UNKNOWN_INPUT.code);
    expect(key?.message).toBe("x is unknown; accepted: street");
  });

  it("says a top-level field of the record cannot be set, and accepts it where it is declared", () => {
    const schema = z.object({ code: z.string(), ship: Address }) as unknown as InputSchema;
    const value = { code: "A", id: "1", ship: { street: "s", id: "1" } };
    const found = unknownKeys(schema, value, [], ["id", "code"]);
    expect(found.map((k) => [k.path.join("."), k.params.code])).toEqual([
      ["id", READ_ONLY_INPUT.code],
      ["ship.id", UNKNOWN_INPUT.code],
    ]);
    expect(found[0]?.message).toBe("id cannot be set here; accepted: code, ship");
  });

  it("accepts a runtime key only on a route that names it", async () => {
    const app = new OpenAPIHono({
      defaultHook: (r, c) => (r.success ? undefined : c.json({}, 422)),
    });
    const route = (path: string) =>
      createRoute({ method: "get", path, responses: { 204: { description: "None" } } });
    serve(app, route("/link"), async (c) => answerEmpty(c, 204), { query: ["tenant"] });
    serve(app, route("/plain"), async (c) => answerEmpty(c, 204));
    expect((await app.request("/link?tenant=a")).status).toBe(204);
    expect((await app.request("/link?tenant=a&x=1")).status).toBe(422);
    expect((await app.request("/plain?tenant=a")).status).toBe(422);
    // The two keys Hono's own query reader loses.
    expect((await app.request("/plain?__proto__=1")).status).toBe(422);
    expect((await app.request("/plain?=1")).status).toBe(422);
  });
});
