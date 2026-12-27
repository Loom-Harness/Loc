import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

// ---------------------------------------------------------------------------
// The `extern` ↔ body pairing on commandHandler / queryHandler
// (extern-handler Phase 1; `checkHandlerBodies`).  The grammar admits BOTH a
// braced `{ … }` body and a bodyless `;` for either prefix, so the validator
// enforces the pairing:
//   - loom.extern-handler-has-body — an `extern` handler's body holds only
//                                    `requires` gates.
//   - loom.handler-missing-body    — a non-extern handler must have a body.
// ---------------------------------------------------------------------------

const wrap = (handlers: string) => `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Order { code: string }
        ${handlers}
      }
    }
    storage pg { type: postgres }
    resource st { for: Ordering, kind: state, use: pg }
    deployable api { platform: node, contexts: [Ordering], dataSources: [st], port: 4000, serves: none }
  }
`;

const codes = async (src: string): Promise<string[]> =>
  (await parseString(src)).diagnostics.map((d) => String(d.code ?? "")).filter(Boolean);

describe("validator: extern handler ↔ body pairing", () => {
  it("accepts a bodyless extern commandHandler / queryHandler", async () => {
    const { errors } = await parseString(
      wrap(`
        command PlaceOrder { code: string }
        commandHandler PlaceOrder(cmd: PlaceOrder): Order id extern;
        query GetQuote { orderId: Order id }
        queryHandler   GetQuote(q: GetQuote): string extern;
      `),
    );
    expect(errors, errors.join("\n")).toEqual([]);
  });

  it("accepts a normal (bodied) commandHandler / queryHandler", async () => {
    const { errors } = await parseString(
      wrap(`
        command Touch { orderId: Order id }
        commandHandler Touch(cmd: Touch) { let o = Order.get(cmd.orderId) }
        query Get { orderId: Order id }
        queryHandler   Get(q: Get): Order { let o = Order.get(q.orderId)  return o }
      `),
    );
    expect(errors, errors.join("\n")).toEqual([]);
  });

  it("accepts an extern handler whose gates are in its header", async () => {
    const { errors } = await parseString(
      wrap(`
        command PlaceOrder { code: string }
        commandHandler PlaceOrder(cmd: PlaceOrder): Order id extern requires cmd.code != "";
        query GetQuote { orderId: Order id }
        queryHandler   GetQuote(q: GetQuote): string extern requires true requires true;
      `),
    );
    expect(errors, errors.join("\n")).toEqual([]);
  });

  it("accepts a `T or E` result on an extern handler", async () => {
    const { errors } = await parseString(
      wrap(`
        error OutOfStock { code: string }
        command Reserve { code: string }
        commandHandler Reserve(cmd: Reserve): Order id or OutOfStock extern;
        query Peek { code: string }
        queryHandler   Peek(q: Peek): string or OutOfStock extern requires true;
      `),
    );
    expect(errors, errors.join("\n")).toEqual([]);
  });

  it("rejects any other statement in an extern handler's body (loom.extern-handler-has-body)", async () => {
    const found = await codes(
      wrap(
        `command PlaceOrder { code: string }  commandHandler PlaceOrder(cmd: PlaceOrder): Order id extern requires true { let o = Order.get(cmd.code) }`,
      ),
    );
    expect(found.filter((c) => c === "loom.extern-handler-has-body")).toHaveLength(1);
  });

  it("rejects a non-extern handler that is bodyless (loom.handler-missing-body)", async () => {
    const found = await codes(
      wrap(
        `command PlaceOrder { code: string }  commandHandler PlaceOrder(cmd: PlaceOrder): Order id;`,
      ),
    );
    expect(found).toContain("loom.handler-missing-body");
  });

  it("rejects a bodyless non-extern queryHandler (loom.handler-missing-body)", async () => {
    const found = await codes(
      wrap(`query GetQuote { orderId: Order id }  queryHandler GetQuote(q: GetQuote): string;`),
    );
    expect(found).toContain("loom.handler-missing-body");
  });
});
