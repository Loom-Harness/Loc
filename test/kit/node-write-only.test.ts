// The node kit's write-only marks (`kit/node/platform/write-only`).  What must
// NOT compile is stated with `@ts-expect-error`: `npm run test:typecheck`
// (project `kit/node/tsconfig.json`) fails when one of those lines starts to
// compile.
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import { serve } from "~/platform/route";
import { answer, type Wire, wire } from "~/platform/wire";
import { answers, writeOnly } from "~/platform/write-only";

const Pin = z.object({ slot: z.number(), code: writeOnly(z.string().min(2)) }).openapi("Pin");
const Contact = z
  .object({
    city: z.string(),
    since: z.coerce.date().optional(),
    phone: writeOnly(z.string()),
    pin: Pin,
    backups: z.array(Pin),
  })
  .openapi("Contact");
const Account = z
  .object({ id: z.string(), contact: Contact, other: Contact.nullish() })
  .openapi("Account");

const create = createRoute({
  method: "post",
  path: "/accounts",
  request: { body: { content: { "application/json": { schema: Contact } }, required: true } },
  responses: {
    200: { description: "OK", content: { "application/json": { schema: answers(Account) } } },
  },
});

const contact = { city: "Oslo", pin: { slot: 1 }, backups: [{ slot: 2 }] };
const row = (id: string): Wire<{ id: string; contact: typeof contact; other: null }> =>
  wire({ id, contact, other: null });

describe("node kit: write-only members", () => {
  it("a request must send them, and an answer leaves them out", async () => {
    const api = new OpenAPIHono();
    serve(api, create, async (c) => {
      const body = c.req.valid("json");
      // The request's type still holds the member, as its own type.
      const phone: string = body.phone;
      return answer(c, row(phone), 200);
    });
    const post = (body: unknown) =>
      api.request("/accounts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const sent = { city: "Oslo", phone: "123", pin: { slot: 1, code: "ab" }, backups: [] };
    expect(await (await post(sent)).json()).toEqual({ id: "123", contact, other: null });
    expect((await post({ ...sent, phone: undefined })).status).toBe(400);
    expect((await post({ ...sent, pin: { slot: 1, code: "a" } })).status).toBe(400);
  });

  it("requests and responses share the one component, the member marked", () => {
    const api = new OpenAPIHono();
    serve(api, create, async (c) => answer(c, row("a"), 200));
    const schemas = api.getOpenAPIDocument({ openapi: "3.1.0", info: { title: "t", version: "1" } })
      .components?.schemas;
    expect(Object.keys(schemas ?? {}).sort()).toEqual(["Account", "Contact", "Pin"]);
    expect(schemas?.Contact).toMatchObject({
      properties: { phone: { type: "string", writeOnly: true } },
      required: ["city", "phone", "pin", "backups"],
    });
  });

  it("every other member is still checked", () => {
    const api = new OpenAPIHono();
    serve(api, create, async (c) =>
      // @ts-expect-error `contact.city` is missing.
      answer(c, wire({ id: "a", contact: { pin: { slot: 1 }, backups: [] } }), 200),
    );
    serve(api, create, async (c) =>
      // @ts-expect-error a nested `slot` is text.
      answer(c, wire({ id: "a", contact: { city: "Oslo", pin: { slot: "1" }, backups: [] } }), 200),
    );
    expect(api).toBeDefined();
  });
});
