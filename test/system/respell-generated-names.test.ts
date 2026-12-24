// `scripts/respell-generated-names.mjs` renames only what the received output
// proves: a frozen target's spelling and a real failure stay as they are.
import { describe, expect, it } from "vitest";
import {
  receivedOf,
  renamesFor,
  respellAt,
  respellFailure,
} from "../../scripts/respell-generated-names.mjs";

const answer = (expected: string | RegExp, received: string) => {
  const names = renamesFor(expected, received);
  return names && Object.fromEntries(names);
};

describe("respell-generated-names", () => {
  it("reads the new names off the received output", () => {
    expect(answer("await orders.save(o);", "x\nawait orders.save(order);")).toEqual({ o: "order" });
    expect(answer(/const o = \w+;\s*f\(o\)/, "const order = a;\n f(order)")).toEqual({
      o: "order",
    });
  });

  it("reads a hook's new name, and a file's with its dashes", () => {
    expect(answer("const { data } = useAllOrders();", "const { data } = useOrderList();")).toEqual({
      useAllOrders: "useOrderList",
    });
    expect(answer('from "./pages/order_list"', 'from "./pages/order-list"')).toEqual({
      order_list: "order-list",
    });
    // A subtraction is not a dashed name.
    expect(answer("total - o", "total - order")).toEqual({ o: "order" });
  });

  it("reads a list hook among the other hooks of its file", () => {
    const file = "function useOrderOptions() {} function useOrderList() {}";
    expect(answer("function useAllOrders", file)).toEqual({ useAllOrders: "useOrderList" });
  });

  it("unquotes the text a toMatch assertion reports", () => {
    expect(receivedOf(String.raw`"import(\"./a\")"`)).toBe('import("./a")');
    expect(receivedOf("f(order)")).toBe("f(order)");
  });

  it("answers nothing for a word that is not a renamed one", () => {
    expect(answer("await orders.save(o);", "await orders.keep(order);")).toBeUndefined();
    expect(answer("count(total)", "count(sum)")).toBeUndefined();
  });

  it("answers nothing when one old name would need two, or two answers fit", () => {
    expect(answer("f(o, o)", "f(order, cart)")).toBeUndefined();
    expect(answer("save(o)", "save(order); save(cart)")).toBeUndefined();
  });

  it("leaves the file alone when the assertion received nothing", () => {
    const source = 'expect(page).toContain("useAllOrders(");';
    const failure = { expected: "useAllOrders(", line: 1 };
    expect(respellFailure(source, { ...failure, received: "" })).toBeUndefined();
    expect(respellFailure(source, failure)).toBeUndefined();
    expect(respellFailure(source, { ...failure, received: "useOrderList();" })).toBe(
      'expect(page).toContain("useOrderList(");',
    );
  });

  it("rewrites the failed statement alone, and no escape in it", () => {
    const source =
      'expect(a).toContain("o.x");\nexpect(b).toContain(\n  "\\n  n.y(o)",\n);\nf("o");';
    const names = new Map([
      ["o", "order"],
      ["n", "note"],
    ]);
    expect(respellAt(source, 2, names)).toBe(
      'expect(a).toContain("o.x");\nexpect(b).toContain(\n  "\\n  note.y(order)",\n);\nf("o");',
    );
    expect(respellAt('f("total");', 1, names)).toBeUndefined();
  });

  it("keeps the test's own variable, which `expect` takes", () => {
    const names = new Map([["r", "row"]]);
    expect(respellAt('expect(r).toContain("map((r) => r.id)");', 1, names)).toBe(
      'expect(r).toContain("map((row) => row.id)");',
    );
  });
});
