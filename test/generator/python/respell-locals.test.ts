// `respellPy` gives an emitter's reserved locals the words a person would write.
import { describe, expect, it } from "vitest";
import { respellPy } from "../../../src/generator/_symbols/py-locals.js";

const spell = (...lines: string[]): string => respellPy(lines.join("\n")).text;

describe("respellPy", () => {
  it("uses the plain word when the scope leaves it free", () => {
    expect(spell("def f(rows):", "    return [__order__0.id for __order__0 in rows]")).toBe(
      "def f(rows):\n    return [order.id for order in rows]",
    );
  });

  it("numbers the word where the function already uses it", () => {
    expect(spell("def f(order):", "    __order__0 = load(order)", "    return __order__0")).toBe(
      "def f(order):\n    order2 = load(order)\n    return order2",
    );
  });

  it("numbers the word where the module imports it", () => {
    expect(
      spell(
        "from app import event",
        "def f(rows):",
        "    for __ev in rows:",
        "        print(__ev)",
      ),
    ).toContain("    for event2 in rows:\n        print(event2)");
  });

  it("keeps two bindings of one word apart, and reuses the word in another function", () => {
    expect(spell("def f():", "    __row__0 = 1", "    __row__1 = 2", "    return __row__0")).toBe(
      "def f():\n    row = 1\n    row2 = 2\n    return row",
    );
    expect(spell("def f():", "    __row = 1", "def g():", "    __row = 2")).toBe(
      "def f():\n    row = 1\ndef g():\n    row = 2",
    );
  });

  it("does not take an attribute or a keyword argument for a use of the word", () => {
    expect(spell("def f():", "    __order__0 = make(order=1)", "    return __order__0.order")).toBe(
      "def f():\n    order = make(order=1)\n    return order.order",
    );
  });

  it("renames inside an f-string's braces and leaves its text", () => {
    expect(spell("def f():", "    __key = 1", '    return f"__key {__key} {{__key}}"')).toBe(
      'def f():\n    key = 1\n    return f"__key {key} {{__key}}"',
    );
  });

  it("leaves dunders, strings and names it does not declare", () => {
    const src = 'def f(a):\n    return a.__class__.__name__ + "__row" + __file__';
    expect(respellPy(src).text).toBe(src);
  });

  it("escapes a word that is a Python keyword", () => {
    expect(spell("def f(rows):", "    return [__class__0 for __class__0 in rows]")).not.toMatch(
      /\bclass\b/,
    );
  });
});
