import { describe, expect, it } from "vitest";
import { isBoundedContext } from "../../src/language/generated/ast.js";
import { parseString } from "../_helpers/index.js";

/** The names of the handlers `has handlers` writes into the context named `C`. */
async function handlerNames(body: string): Promise<string[]> {
  const { model, errors } = await parseString(`context C has handlers { ${body} }`);
  expect(errors).toEqual([]);
  const ctx = model.members.find(isBoundedContext)!;
  return ctx.members
    .filter((m) => m.$type === "CommandHandler")
    .map((m) => (m as { name: string }).name);
}

const agg = (name: string, ops: string) => `aggregate ${name} { n: int  ${ops} }`;
const op = (name: string) => `operation ${name}() { n := 1 }`;

describe("the base name of an operation's handler", () => {
  it("is the operation alone for an unambiguous multi-word operation", async () => {
    expect(await handlerNames(agg("Order", op("addLine")))).toContain("AddLine");
  });

  it("keeps the aggregate for a one-word operation", async () => {
    expect(await handlerNames(agg("Order", op("confirm")))).toContain("ConfirmOrder");
  });

  it("keeps the aggregate when two aggregates have the operation", async () => {
    const names = await handlerNames(
      `${agg("Order", op("addLine"))} ${agg("Cart", op("addLine"))}`,
    );
    expect(names).toContain("AddLineOrder");
    expect(names).toContain("AddLineCart");
    expect(names).not.toContain("AddLine");
  });

  it("keeps the aggregate when another declaration holds the short name", async () => {
    const names = await handlerNames(`event AddLine { n: int } ${agg("Order", op("addLine"))}`);
    expect(names).toContain("AddLineOrder");
  });

  it("keeps the aggregate when the short name is a create's handler", async () => {
    const names = await handlerNames(
      `${agg("Order", `create(n: int) { }`)} ${agg("Cart", op("createOrder"))}`,
    );
    expect(names).toContain("CreateOrderCart");
  });

  // Models put a capability on several aggregates, so its short name would not
  // last; the hand-written twin of its operation is named the same.
  it("keeps the aggregate for an operation named like a built-in macro's", async () => {
    const written = await handlerNames(
      "aggregate Order is softDeletable has softDelete { n: int }",
    );
    expect(written).toContain("SoftDeleteOrder");
    expect(await handlerNames(agg("Order", op("softDelete")))).toContain("SoftDeleteOrder");
  });
});
