// What an api route's published answer says.  No booted tier reads the served
// `/openapi.json` against the model, and a schema that says nothing (`z.unknown()`)
// answers the same bytes as one that does, so the declared schema is read here.
// That each answer fits its schema is the corpus compile tier's
// (`corpus-tsc-build.test.ts`): hono types the handler against it.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SOURCE = `system Answers {
  subdomain Sales { context Shop has handlers {
    enum Tone { Warm, Cold }
    valueObject Fee { amount: money  tone: Tone }
    aggregate Order has crud { code: string  fee: Fee  contains lines: Line[]  entity Line { sku: string } }
    event Paid { order: Order id  amount: money }
    projection Due keyed by order { order: Order id  paid: money  on(p: Paid) { paid := paid + p.amount } }
    projection Codes { code: string  fee: Fee  from Order as o  select code = o.code, fee = o.fee }
    payload Quote { fee: Fee  note: string?  tones: Tone[] }
    criterion Coded(c: string) of Order = code == c

    queryHandler Texts(): string[] extern;
    queryHandler MaybeText(n: int): string? { return n > 0 ? "a" : null }
    queryHandler MaybeQuote(n: int): Quote? extern;
    queryHandler Quotes(): Quote[] extern;
    queryHandler QuotePage(n: int): Quote paged extern;
    queryHandler OrderPage(n: int): Order paged extern;
    queryHandler Orders(c: string): Order[] { let os = Order.all(Coded(c))  return os }
    queryHandler OneOf(n: int): int or Quote extern;
    queryHandler Dues(): Due paged { let ds = Due.all()  return ds }
    queryHandler AllCodes(): Codes paged { let cs = Codes.all()  return cs }
  } }
  api ShopApi has routes(of: Sales) {
    route GET "/texts" -> Shop.Texts
    route GET "/maybe-text/{n}" -> Shop.MaybeText
    route GET "/maybe-quote/{n}" -> Shop.MaybeQuote
    route GET "/quotes" -> Shop.Quotes
    route GET "/quote-page/{n}" -> Shop.QuotePage
    route GET "/order-page/{n}" -> Shop.OrderPage
    route GET "/coded/{c}" -> Shop.Orders
    route GET "/one-of/{n}" -> Shop.OneOf
    route GET "/dues" -> Shop.Dues
    route GET "/all-codes" -> Shop.AllCodes
  }
  storage pg { type: postgres }
  resource state { for: Shop, kind: state, use: pg }
  deployable d { platform: node contexts: [Shop] dataSources: [state] serves: ShopApi port: 4000 }
}`;

const QUOTE =
  "z.object({ fee: FeeSchema, note: z.string().nullish(), tones: z.array(ToneSchema) })";
const page = (items: string): string =>
  `z.object({ items: z.array(${items}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() })`;

describe("the schema a route publishes for its answer (node)", async () => {
  const files = await generateSystemFiles(SOURCE);
  const text = (path: string): string => {
    const hit = [...files].find(([p]) => p.endsWith(path));
    if (!hit) throw new Error(`no ${path}`);
    return hit[1];
  };
  const routes = text("shop-api/routes.ts");
  const answerOf = (operation: string): string | undefined =>
    new RegExp(
      `operationId: "${operation}",[\\s\\S]*?200: \\{ description: "OK", content: \\{ "application/json": \\{ schema: (.*) \\} \\} \\},\\n`,
    ).exec(routes)?.[1];

  it.each([
    ["texts", "z.array(z.string())"],
    ["maybeText", "z.string().nullish()"],
    ["maybeQuote", `${QUOTE}.nullish()`],
    ["quotes", `z.array(${QUOTE})`],
    ["quotePage", page(QUOTE)],
    ["orderPage", page("OrderResponse")],
    ["orders", "z.array(OrderResponse)"],
    ["dues", page("DueResponse")],
    ["allCodes", page("CodesRow")],
  ])("%s", (operation, schema) => {
    expect(answerOf(operation)).toBe(schema);
  });

  it("names each arm of a union", () => {
    expect(answerOf("oneOf")).toMatch(
      /^z\.discriminatedUnion\("type", \[z\.object\(\{ type: z\.literal\("int"\), value: .*\}\), z\.object\(\{ type: z\.literal\("Quote"\), fee: FeeSchema, /,
    );
  });

  it("names a projection row's value object", () => {
    expect(text("host/query-projections.ts")).toMatch(
      /CodesRow = z\.object\(\{[^}]*fee: FeeSchema/,
    );
  });

  it("says something of every success", () => {
    expect(routes).not.toMatch(/200: .*z\.unknown\(\)/);
  });
});
