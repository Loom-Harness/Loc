// A built-in `Money { … }` literal is checked like any declared value object:
// each entry against its slot (row 676 — a `Currency` is never a string), and
// unknown or missing fields refused.  The built-in lives in its own library
// document, so a record lookup that walks only the context's authored members
// skips every one of these checks.

import { describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";

const model = (op: string): string => `
system S { subdomain A { context One {
  aggregate X with crudish {
    p: Money
    ${op}
  }
  repository Xs for X { }
} } }`;

const errors = async (src: string): Promise<string[]> =>
  (await validate(src)).diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");

describe("a built-in Money literal is checked against its slots", () => {
  it("refuses a string for its currency", async () => {
    const src = model(`operation a() { p := Money { amount: money("1"), currency: "USD" } }`);
    expect(await errors(src)).toContain("loom.construction-field-type");
  });

  it("refuses a string-typed value for its currency", async () => {
    const src = model(`operation a(c: string) { p := Money { amount: money("1"), currency: c } }`);
    expect(await errors(src)).toContain("loom.construction-field-type");
  });

  it("refuses a field it does not declare", async () => {
    const src = model(
      `operation a() { p := Money { amount: money("1"), currency: USD, rate: 2 } }`,
    );
    expect(await errors(src)).toContain("loom.unknown-construction-field");
  });

  it("accepts a bare code and a literal amount, negated or not", async () => {
    const src = model(`operation a() { p := Money { amount: -1.5, currency: USD } }`);
    expect(await errors(src)).toEqual([]);
  });
});
