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
      context Ordering {
        aggregate Order { code: string }
        repository Orders for Order { }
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
        commandHandler PlaceOrder(code: string): Order id extern;
        queryHandler   GetQuote(orderId: Order id): string extern;
      `),
    );
    expect(errors, errors.join("\n")).toEqual([]);
  });

  it("accepts a normal (bodied) commandHandler / queryHandler", async () => {
    const { errors } = await parseString(
      wrap(`
        commandHandler Touch(orderId: Order id) { let o = Orders.get(orderId) }
        queryHandler   Get(orderId: Order id): Order { let o = Orders.get(orderId)  return o }
      `),
    );
    expect(errors, errors.join("\n")).toEqual([]);
  });

  it("accepts an extern handler whose body holds only `requires` gates", async () => {
    const { errors } = await parseString(
      wrap(`
        commandHandler PlaceOrder(code: string): Order id extern { requires code != "" }
        queryHandler   GetQuote(orderId: Order id): string extern { requires true  requires true }
      `),
    );
    expect(errors, errors.join("\n")).toEqual([]);
  });

  it("accepts a `T or E` result on an extern handler", async () => {
    const { errors } = await parseString(
      wrap(`
        error OutOfStock { code: string }
        commandHandler Reserve(code: string): Order id or OutOfStock extern;
        queryHandler   Peek(code: string): string or OutOfStock extern { requires true }
      `),
    );
    expect(errors, errors.join("\n")).toEqual([]);
  });

  it("rejects any other statement in an extern handler's body (loom.extern-handler-has-body)", async () => {
    const found = await codes(
      wrap(
        `commandHandler PlaceOrder(code: string): Order id extern { requires true  let o = Orders.get(code) }`,
      ),
    );
    expect(found.filter((c) => c === "loom.extern-handler-has-body")).toHaveLength(1);
  });

  it("rejects a non-extern handler that is bodyless (loom.handler-missing-body)", async () => {
    const found = await codes(wrap(`commandHandler PlaceOrder(code: string): Order id;`));
    expect(found).toContain("loom.handler-missing-body");
  });

  it("rejects a bodyless non-extern queryHandler (loom.handler-missing-body)", async () => {
    const found = await codes(wrap(`queryHandler GetQuote(orderId: Order id): string;`));
    expect(found).toContain("loom.handler-missing-body");
  });
});
