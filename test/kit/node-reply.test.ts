// The node kit's writer of a `reply { … }` block (`kit/node/platform/reply`), run
// against the real hono a generated project pins.  What must NOT compile is stated
// with `@ts-expect-error`: `npm run test:typecheck` (project
// `kit/node/tsconfig.json`) fails when one of those lines starts to compile.
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import { answerReply, answerReplyBody, answerReplyRedirect } from "~/platform/reply";
import { serve } from "~/platform/route";
import { type Wire, wire } from "~/platform/wire";

interface Export {
  name: string;
  content: string;
  total: number | null;
}
const sent = (total: number | null = 3): Wire<Export> =>
  wire({ name: 'a"b.csv', content: "x,y", total });

const app = new OpenAPIHono();
const at = (path: string) =>
  createRoute({
    method: "get",
    path,
    responses: {
      200: {
        description: "OK",
        content: {
          "application/json": { schema: z.object({ name: z.string(), content: z.string() }) },
        },
      },
    },
  });
const TOTAL = { headers: [["total", "x-total-count"]] } as const;
serve(app, at("/json"), async (c) => answerReply(c, sent(), 200, TOTAL));
serve(app, at("/none"), async (c) => answerReply(c, sent(null), 200, TOTAL));
app.get("/csv", (c) =>
  answerReplyBody(c, sent(), 200, {
    field: "content",
    mediaType: "text/csv",
    bytes: false,
    headers: [],
    attachment: "name",
  }),
);
app.get("/png", (c) =>
  answerReplyBody(c, wire({ image: "AAEC/w==" }), 200, {
    field: "image",
    mediaType: "image/png",
    bytes: true,
    headers: [],
  }),
);
app.get("/go", (c) =>
  answerReplyRedirect(c, wire({ url: c.req.query("to") ?? null }), 302, {
    origins: ["https://shop.example"],
    headers: [["url", "location"]],
  }),
);

app.get("/line", (c) =>
  answerReplyBody(c, wire({ note: c.req.query("note") ?? "", text: "x" }), 200, {
    field: "text",
    mediaType: "text/plain",
    bytes: false,
    headers: [["note", "x-note"]],
  }),
);

describe("node kit: the reply writer", () => {
  it.each([
    "a\r\nset-cookie: s=1",
    "a\nb",
    "a\rb",
  ])("answers 500, and no header, for the line break in %j", async (note) => {
    const res = await app.request(`/line?note=${encodeURIComponent(note)}`);
    expect(res.status).toBe(500);
    expect(res.headers.has("x-note")).toBe(false);
    expect(res.headers.has("set-cookie")).toBe(false);
  });

  it("sends a bound field as a header, and the fields left over as the body", async () => {
    const res = await app.request("/json");
    expect(res.headers.get("x-total-count")).toBe("3");
    expect(await res.json()).toEqual({ name: 'a"b.csv', content: "x,y" });
  });

  it("sends no header for an absent field, and does not answer it either", async () => {
    const res = await app.request("/none");
    expect(res.headers.has("x-total-count")).toBe(false);
    expect(await res.json()).not.toHaveProperty("total");
  });

  it("sends one field as the whole body: text, and base64 as its bytes", async () => {
    const csv = await app.request("/csv");
    expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csv.headers.get("content-disposition")).toBe(
      "attachment; filename=\"a_b.csv\"; filename*=UTF-8''a%22b.csv",
    );
    expect(await csv.text()).toBe("x,y");
    const png = await app.request("/png");
    expect(png.headers.get("content-type")).toBe("image/png");
    expect([...new Uint8Array(await png.arrayBuffer())]).toEqual([0, 1, 2, 255]);
  });

  it.each([
    "/landing",
    "https://shop.example/x",
    "http://localhost/own",
  ])("redirects to %s", async (to) => {
    const res = await app.request(`/go?to=${encodeURIComponent(to)}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(to);
  });

  it.each([
    "https://evil.example/",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "",
  ])("refuses to redirect to '%s'", async (to) => {
    const res = await app.request(`/go?to=${encodeURIComponent(to)}`);
    expect(res.status).toBe(500);
    expect(res.headers.has("location")).toBe(false);
    expect(await res.json()).toMatchObject({
      code: "problem.redirect-not-allowed",
      detail: "internal",
    });
  });

  it("does not compile for a value no serializer made, a wrong field, or another body than declared", () => {
    const get = at("/x");
    const plain = { name: "n", content: "c" };
    const rejected = (api: OpenAPIHono) => {
      // @ts-expect-error a plain object is not serialized
      answerReply({} as never, plain, 200, TOTAL);
      // @ts-expect-error the record has no field `size`
      answerReply({} as never, sent(), 200, { headers: [["size", "x-size"]] });
      const taken = { headers: [["content", "x-content"]] } as const;
      // @ts-expect-error `content` went into a header, so the declared body lacks it
      serve(api, get, async (c) => answerReply(c, sent(), 200, taken));
    };
    expect(rejected).toBeTypeOf("function");
  });
});
