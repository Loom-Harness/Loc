// RS-49 — `kernel/stored-numbers.ts`, run on its own: the bounds and the
// rounding a `money` / `decimal` column's text goes through.  The wire proof is
// the corpus fixture `stored-number-range`.

import { Decimal } from "decimal.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import {
  renderStoredNumbers,
  storedNumberFunctions,
} from "../../../src/generator/typescript/numeric-codec.js";

const ALL = new Set(["storedMoney", "storedDecimal", "finite", "sentExact", "sentNumber"]);

class DomainError extends Error {
  static arithmeticOverflow(): DomainError {
    return new DomainError("Value out of range");
  }
}

interface Emitted {
  storedMoney(v: Decimal): string;
  storedDecimal(v: number): string;
  finite<T>(v: T): T;
  sentExact(v: Decimal, precision: number, scale: number, field: string): string;
  sentNumber(v: Decimal, precision: number, scale: number, field: string): number;
}

function emitted(): Emitted {
  const code = ts.transpile(spellMarkers(renderStoredNumbers(ALL)), {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  });
  const module = { exports: {} as Emitted };
  new Function("module", "exports", "DomainError", "Decimal", code)(
    module,
    module.exports,
    DomainError,
    Decimal,
  );
  return module.exports;
}

describe("the text a stored number takes (RS-49)", () => {
  const m = emitted();
  const refused = "Value out of range";

  it("rounds money half-even to four digits", () => {
    expect(m.storedMoney(new Decimal("1.00005"))).toBe("1.0000");
    expect(m.storedMoney(new Decimal("1.00015"))).toBe("1.0002");
    expect(m.storedMoney(new Decimal("-3"))).toBe("-3.0000");
  });

  it("refuses money the column cannot hold, judged after rounding", () => {
    expect(m.storedMoney(new Decimal("999999999999999.9999"))).toBe("999999999999999.9999");
    expect(m.storedMoney(new Decimal("-999999999999999.9999"))).toBe("-999999999999999.9999");
    for (const v of ["999999999999999.99995", "1e15", "-1e15", "Infinity", "-Infinity", "NaN"])
      expect(() => m.storedMoney(new Decimal(v)), v).toThrow(refused);
  });

  it("answers a number in its declared size, and none outside it", () => {
    expect(m.sentExact(new Decimal("12.5"), 19, 4, "price")).toBe("12.5000");
    expect(m.sentNumber(new Decimal("0.125"), 5, 2, "share")).toBe(0.12);
    expect(m.sentNumber(new Decimal("-999.99"), 5, 2, "share")).toBe(-999.99);
    for (const v of ["999.995", "-1000", "Infinity", "NaN"])
      expect(() => m.sentNumber(new Decimal(v), 5, 2, "share"), v).toThrow(
        /field 'share': .*5 digits/,
      );
    // The JSON number would be 19999999999999.98 only by luck of its last digit.
    expect(() => m.sentNumber(new Decimal("19999999999999.98"), 15, 2, "sum")).toThrow(
      "field 'sum'",
    );
  });

  it("refuses a decimal that is not finite, and no finite one", () => {
    expect(m.storedDecimal(0.1)).toBe("0.1");
    expect(m.storedDecimal(Number.MAX_VALUE)).toBe("1.7976931348623157e+308");
    for (const v of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])
      expect(() => m.storedDecimal(v), String(v)).toThrow(refused);
  });

  it("a JSON-stored number keeps its value or is refused", () => {
    const v = new Decimal("1e20");
    expect(m.finite(v)).toBe(v);
    expect(m.finite(2)).toBe(2);
    expect(() => m.finite(Number.NaN)).toThrow(refused);
    expect(() => m.finite(new Decimal(Number.NaN))).toThrow(refused);
  });

  it("carries only what the project imports, so one without money needs no decimal.js", () => {
    const used = new Set(
      storedNumberFunctions('import { storedDecimal } from "../kernel/stored-numbers";'),
    );
    expect([...used]).toEqual(["storedDecimal"]);
    const text = renderStoredNumbers(used);
    expect(text).not.toContain("Decimal.");
    expect(text).not.toContain("storedMoney");
  });
});
