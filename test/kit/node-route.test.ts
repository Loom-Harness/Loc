// The node kit's `serve()` (`kit/node/platform/route`), run against the real
// `@hono/zod-openapi` a generated project pins.  What must NOT compile is stated
// with `@ts-expect-error`: `npm run test:typecheck` (project
// `kit/node/tsconfig.json`) fails when one of those lines starts to compile.
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import { serve } from "~/platform/route";
import { answer, answerEmpty, answerProblem, type Wire, wire } from "~/platform/wire";

const Row = z.object({ id: z.string(), qty: z.number() }).openapi("Row");
const Problem = z.object({ title: z.string() });

const get = createRoute({
  method: "get",
  path: "/rows/{id}",
  request: { params: z.object({ id: z.string() }), query: z.object({ qty: z.coerce.number() }) },
  responses: {
    200: { description: "OK", content: { "application/json": { schema: Row } } },
    404: { description: "Gone", content: { "application/problem+json": { schema: Problem } } },
  },
});
const remove = createRoute({
  method: "delete",
  path: "/rows/{id}",
  request: { params: z.object({ id: z.string() }) },
  responses: { 204: { description: "No content" } },
});

const rowWire = (id: string, qty: number): Wire<{ id: string; qty: number }> => wire({ id, qty });

function app(): OpenAPIHono {
  const api = new OpenAPIHono();
  serve(api, get, async (c) => {
    const { id } = c.req.valid("param");
    const { qty } = c.req.valid("query");
    if (id === "none")
      return answerProblem(c, 404, { title: "Not Found", detail: "no row", code: "row.missing" });
    c.header("etag", '"1"');
    return answer(c, rowWire(id, qty), 200);
  });
  serve(api, remove, async (c) => answerEmpty(c, 204));
  return api;
}

describe("node kit: serve", () => {
  it("runs the route: validated inputs, headers, answers and refusals", async () => {
    const ok = await app().request("/rows/a?qty=2");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("etag")).toBe('"1"');
    expect(await ok.json()).toEqual({ id: "a", qty: 2 });

    const missing = await app().request("/rows/none?qty=2");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toBe("application/problem+json");

    expect((await app().request("/rows/a?qty=x")).status).toBe(400);
    expect((await app().request("/rows/a", { method: "DELETE" })).status).toBe(204);
  });

  it("registers the route in the served OpenAPI document", () => {
    const doc = app().getOpenAPIDocument({ openapi: "3.1.0", info: { title: "t", version: "1" } });
    expect(Object.keys(doc.paths ?? {})).toEqual(["/rows/{id}"]);
    expect(Object.keys(doc.paths?.["/rows/{id}"] ?? {}).sort()).toEqual(["delete", "get"]);
  });

  it("does not compile for a handler that writes its own response", () => {
    const rejected = (api: OpenAPIHono) => {
      // @ts-expect-error `json` is not on the context
      serve(api, get, async (c) => c.json({ id: "a", qty: 1 }, 200));
      // @ts-expect-error a cast of the value does not help
      serve(api, get, async (c) => c.json({} as never, 200) as never);
      // @ts-expect-error `body` is not on the context
      serve(api, remove, async (c) => c.body(null, 204));
      // @ts-expect-error `redirect` is not on the context
      serve(api, remove, async (c) => c.redirect("/"));
    };
    expect(rejected).toBeTypeOf("function");
  });

  it("does not compile for what `app.openapi()` refuses either", () => {
    const rejected = (api: OpenAPIHono) => {
      // @ts-expect-error the answer is not the declared 200 body
      serve(api, get, async (c) => answer(c, wire({ id: "a" }), 200));
      // @ts-expect-error a status the route does not declare
      serve(api, get, async (c) => answer(c, rowWire("a", 1), 201));
      serve(api, get, async (c) => {
        // @ts-expect-error an input the route does not declare
        const id: string = c.req.valid("param").key;
        return answer(c, rowWire(id, 1), 200);
      });
    };
    expect(rejected).toBeTypeOf("function");
  });
});
