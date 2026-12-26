// The node kit's `json` request value (`kit/node/platform/json-value`): any value,
// present, and nested no deeper than the limit the reference states.  A model cannot
// write a value this deep, so the depth is judged here rather than in a corpus fixture.
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import { JsonValue, MAX_JSON_DEPTH } from "~/platform/json-value";

const lists = (depth: number): unknown => JSON.parse("[".repeat(depth) + "]".repeat(depth));
const objects = (depth: number): unknown =>
  JSON.parse(`${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`);

const Note = z.object({ body: JsonValue, extra: JsonValue.nullish() });

describe("a `json` value of a request", () => {
  it.each([
    ["lists", lists],
    ["objects", objects],
  ])("nests %s up to the limit and no deeper", (_kind, nested) => {
    expect(Note.safeParse({ body: nested(MAX_JSON_DEPTH) }).success).toBe(true);
    const refused = Note.safeParse({ body: 1, extra: { a: nested(MAX_JSON_DEPTH) } });
    expect(refused.error?.issues.map((i) => i.path)).toEqual([["extra"]]);
  });

  it("refuses a value deep enough to exhaust the stack that writes it out", () => {
    const deep = lists(200_000);
    expect(() => JSON.stringify(deep)).toThrow(RangeError);
    expect(JsonValue.safeParse(deep).success).toBe(false);
  });

  it("is any value, and present unless the field is optional", () => {
    for (const body of [null, 0, "", false, [], { a: [{ b: 1 }] }])
      expect(Note.safeParse({ body }).success).toBe(true);
    expect(Note.safeParse({}).success).toBe(false);
  });

  it("is published as an unconstrained, required value", () => {
    const app = new OpenAPIHono();
    app.openapi(
      createRoute({
        method: "post",
        path: "/notes",
        request: { body: { content: { "application/json": { schema: Note } } } },
        responses: { 204: { description: "No content" } },
      }),
      (c) => c.body(null, 204),
    );
    const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "1" } });
    const body = doc.paths?.["/notes"]?.post?.requestBody as {
      content: Record<string, { schema: { properties: object; required: string[] } }>;
    };
    const { properties, required } = body.content["application/json"]!.schema;
    expect(properties).toEqual({ body: {}, extra: {} });
    expect(required).toEqual(["body"]);
  });
});
