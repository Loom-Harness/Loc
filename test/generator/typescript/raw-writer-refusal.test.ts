// A generated module that writes a response with hono's own writers fails the
// generation (`raw-writers.ts`): a value on the wire that no serializer made is one
// nothing masked or encoded.  Every generated project runs through the refusal, so
// the corpus suites prove that no emitter needs it lifted; this file proves that it
// fires, and that a model's own names do not trip it.
import { describe, expect, it } from "vitest";
import { kitFile } from "../../../src/generator/_kit/kit.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";

const write = (path: string, text: string) => () => new TsOutputMap("raw").set(path, text);
const route = (body: string) => `export function api(app: OpenAPIHono) {
  serve(app,
    createRoute({ method: "get", path: "/x" }),
    async (__c) => {
      const row = await repo.getById(__c.req.valid("param").id);
      ${body}
    },
  );
}
`;

describe("raw response writers are refused as the module is written", () => {
  it.each([
    ["json", "return __c.json(row, 200);"],
    ["json behind a cast", "return __c.json(row as never, 200) as never;"],
    ["body", "return __c.body(JSON.stringify(row), 200);"],
    ["text", "return __c.text(row.name);"],
    ["html", "return __c.html(row.name);"],
    ["redirect", "return __c.redirect(row.url);"],
    ["newResponse", "return __c.newResponse(row.name);"],
    ["new Response", "return new Response(JSON.stringify(row));"],
    ["Response.json", "return Response.json(row);"],
  ])("a route that writes %s", (_, body) => {
    expect(write("sales-api/order.routes.ts", route(body))).toThrow(
      /^internal: sales-api\/order\.routes\.ts writes a response with /,
    );
  });

  it.each([
    [
      "a route handler with a name of its own",
      route("").replaceAll("__c", "ctx").replace("      \n", "      return ctx.json(row);\n"),
    ],
    [
      "a route registered past serve()",
      route("return answer(__c, orderWire(row), 200);").replace("serve(app,", "app.openapi("),
    ],
    [
      "an error handler",
      "app.onError((err, c) => {\n  if (err) { log(err); }\n  return c.json({ detail: String(err) }, 500);\n});",
    ],
    ["a not-found handler", 'app.notFound((c) => c.text("no"));'],
    [
      "a middleware",
      'export const m = createMiddleware(async (c, next) => {\n  if (x) return c.body("no", 403);\n  await next();\n});',
    ],
    ["a plain hono route", 'app.get("/x", async (c) => {\n  return c.json(rows);\n});'],
    [
      "a helper that takes the context",
      "function refuse(c: Context, why: string) {\n  return c.json({ why }, 403);\n}",
    ],
    [
      "an event stream",
      'app.get("/e", (c) =>\n  streamSSE(c, async (stream) => {\n    await stream.writeSSE({ data: JSON.stringify(row) });\n  }));',
    ],
  ])("%s", (_, text) => {
    expect(write("host/workflows.ts", text)).toThrow(
      /^internal: host\/workflows\.ts writes a response with /,
    );
  });

  it.each([
    ["an answer through the kit", route("return answer(__c, orderWire(row), 200);")],
    [
      "a fetch's own body reader",
      route(
        "const sent = await __c.req.raw.json();\n      return answer(__c, orderWire(row), 200);",
      ),
    ],
    [
      "a model operation and a model local that share the names",
      route(
        'const c = row;\n      c.json("draft");\n      c.redirect(row.url);\n      return answerEmpty(__c, 204);',
      ),
    ],
    [
      "the words in a string or a comment",
      route(
        '// return __c.json(row)\n      log("new Response(__c.json(row))");\n      return answerEmpty(__c, 204);',
      ),
    ],
    [
      "the keep-alive of a stream",
      'app.get("/e", (c) =>\n  streamSSE(c, async (stream) => {\n    await stream.writeSSE({ data: "", event: "ping" });\n  }));',
    ],
    [
      "an error handler that ends before the model's own `c`",
      "app.onError((err, c) => {\n  return answerProblem(c, 500, internal);\n});\nfunction f(c: Card) {\n  c.json(1);\n}",
    ],
  ])("lets %s through", (_, text) => {
    expect(write("sales-api/order.routes.ts", text)).not.toThrow();
  });

  it("only the kit's own door writes", () => {
    for (const file of ["platform/wire.ts", "platform/reply.ts"]) {
      const text = kitFile("node", file);
      expect(write(file, text), file).not.toThrow();
      expect(
        write("sales-api/order.routes.ts", `${text}\nexport const x = new Response("");`),
        file,
      ).toThrow();
    }
  });
});
