// Behavioural test for the emitted `moneySchema` — the money primitive's
// zod schema accepts BOTH of its real inbound shapes:
//
//   - wire JSON: a decimal-formatted string, parsed to a Decimal;
//   - form state: an already-constructed Decimal instance, passed
//     through unchanged.  The money input control converts on change
//     (`field.onChange(new Decimal(...))`), so the zodResolver sees the
//     instance — under the previous `z.string()`-only schema every
//     money-primitive form failed validation on submit with
//     "Expected string, received object".
//
// The template string is transpiled and EXECUTED here (same harness as
// frontend-acl-emit.test.ts) so the fix is pinned by semantics, not text.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { formTextModuleTs } from "../../../src/generator/_frontend/form-text-runtime.js";
import { withExactSchemas } from "../../../src/generator/_frontend/money-schema.js";
import { REACT_LIB_SCHEMAS_MONEY_TS } from "../../../src/generator/react/emit-templates.js";
import { TYPED_AMOUNT_TS } from "../../../src/generator/react/money-draft.js";
import { SVELTE_LIB_SCHEMAS_MONEY } from "../../../src/generator/svelte/emit-templates.js";
import { FORM_TEXT_CASES, parseFormText } from "../../../src/ir/plan/form-text.js";

/** Stand-in for decimal.js (not a dependency of the toolchain repo).  It
 *  reproduces the two behaviours the schema depends on: `toString` NORMALISES
 *  trailing zeros away (decimal.js prints `new Decimal("98.7600")` as
 *  "98.76"), and `toFixed(n)` pads to exactly n fraction digits. */
class FakeDecimal {
  static readonly ROUND_HALF_EVEN = 6;
  static set(): void {}
  readonly value: string;
  constructor(from: string | number | FakeDecimal) {
    const s = from instanceof FakeDecimal ? from.value : String(from);
    if (!/^-?\d+(\.\d+)?$/.test(s)) throw new Error(`bad decimal ${s}`);
    this.value = s;
  }
  decimalPlaces(): number {
    return FakeDecimal.prototype.toString.call(this).split(".")[1]?.length ?? 0;
  }
  toString(): string {
    return this.value.includes(".") ? this.value.replace(/\.?0+$/, "") : this.value;
  }
  toJSON(): string {
    return this.toString();
  }
  toFixed(n: number): string {
    // Like decimal.js, formats from the digits, never through `toString`.
    const [int, frac = ""] = this.value.split(".");
    return n === 0 ? int! : `${int}.${frac.padEnd(n, "0").slice(0, n)}`;
  }
}

type MoneySchema = z.ZodType<FakeDecimal, unknown>;

/** The emitted `src/lib/typed-amount.ts`, one instance as in a page. */
let typedAmounts: Record<string, unknown>;

/** Transpile `src` to CommonJS and evaluate it with `zod`, the Decimal
 *  stand-in and the emitted form text module (`./form-text`) resolvable. */
function loadModule(src: string): Record<string, unknown> {
  const js = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const require = (id: string): unknown => {
    if (id === "zod") return { z };
    if (id === "decimal.js") return { default: FakeDecimal, __esModule: true };
    if (id === "./typed-amount") return typedAmounts;
    if (id === "./form-text") return loadModule(formTextModuleTs("zod"));
    throw new Error(`unexpected import ${id}`);
  };
  const mod = { exports: {} as Record<string, unknown> };
  new Function("exports", "module", "require", js)(mod.exports, mod, require);
  return mod.exports;
}

/** The template's `moneySchema`. */
function loadMoneySchema(src: string): MoneySchema {
  return loadModule(src).moneySchema as MoneySchema;
}

for (const [label, template] of [
  ["react", REACT_LIB_SCHEMAS_MONEY_TS],
  ["svelte", SVELTE_LIB_SCHEMAS_MONEY],
] as const) {
  describe(`moneySchema runtime — ${label} template`, () => {
    const schema = loadMoneySchema(template);

    it("parses a wire decimal string to a Decimal", () => {
      const out = schema.parse("123.4500");
      expect(out).toBeInstanceOf(FakeDecimal);
      expect((out as FakeDecimal).value).toBe("123.4500");
    });

    it("passes an existing Decimal instance through unchanged (form-state shape)", () => {
      const d = new FakeDecimal("42.10");
      expect(schema.parse(d)).toBe(d);
    });

    it("rejects a malformed string with a typed issue, not a throw", () => {
      const r = schema.safeParse("not-a-number");
      expect(r.success).toBe(false);
    });

    // decimal.js drops trailing zeros; the wire's fixed scale (RS-12) keeps
    // them, and the verbatim money display prints whatever the value
    // stringifies to — so the parsed value must stringify to the WIRE digits.
    it("a parsed wire value renders the wire's own digits (scale kept)", () => {
      const out = schema.parse("98.7600");
      expect(String(out)).toBe("98.7600");
      expect(JSON.stringify({ v: out })).toBe('{"v":"98.7600"}');
      expect(String(schema.parse("12"))).toBe("12");
      expect(String(schema.parse("-0.5000"))).toBe("-0.5000");
    });

    it("a form-built Decimal keeps decimal.js's own rendering", () => {
      expect(String(schema.parse(new FakeDecimal("42.10")))).toBe("42.1");
    });

    it("rejects non-string non-Decimal input", () => {
      expect(schema.safeParse(42).success).toBe(false);
      expect(schema.safeParse(null).success).toBe(false);
    });

    // A money FORM field holds the typed text and parses it by the form text
    // rule: every money case of the rule's conformance table, executed.
    const mod = loadModule(template);
    for (const c of FORM_TEXT_CASES.filter((x) => x.kind === "money")) {
      it(`moneyText${c.optional ? "Opt" : ""} ${JSON.stringify(c.text)} follows the form text rule`, () => {
        const field = (c.optional ? mod.moneyTextOpt : mod.moneyText) as MoneySchema;
        const want = parseFormText("money", c.text, c.optional);
        const got = field.safeParse(c.text);
        if (!want.ok) {
          expect(got.success).toBe(false);
          const issue = got.error?.issues[0] as { params?: { code?: string } } | undefined;
          expect(issue?.params?.code).toBe(want.refusal.code);
          return;
        }
        expect(got.success).toBe(true);
        // Sent as typed: the parsed value serializes to the trimmed text.
        expect(got.data === null ? null : JSON.parse(JSON.stringify(got.data))).toBe(want.value);
      });
    }

    it("moneyTextOpt leaves a key the form does not carry absent", () => {
      expect((mod.moneyTextOpt as MoneySchema).safeParse(undefined)).toEqual({
        success: true,
        data: undefined,
      });
    });
  });
}

// A `decimal(p, s)` form field and the value the server answers for one.
describe("the schemas of a decimal(p, s)", () => {
  type Sized = (precision: number, scale: number) => MoneySchema;
  typedAmounts = loadModule(TYPED_AMOUNT_TS);
  const mod = loadModule(withExactSchemas(REACT_LIB_SCHEMAS_MONEY_TS));
  const text = mod.exactText as Sized;
  const optional = mod.exactTextOpt as Sized;
  const value = mod.exactValue as (scale: number) => MoneySchema;
  const sent = (v: unknown): unknown => JSON.parse(JSON.stringify({ v })).v;

  it("sends a typed value as text, or as a number when the size fits one", () => {
    expect(sent(text(28, 10).parse("1.0000000001"))).toBe("1.0000000001");
    expect(sent(text(15, 2).parse("0.25"))).toBe(0.25);
    expect(sent(text(16, 2).parse("0.25"))).toBe("0.25");
  });

  it("refuses the digits the server would refuse, and none that say nothing", () => {
    // The server's own code, so the page shows its text in the visitor's language.
    const why = (r: { error?: { issues: object[] } }) => {
      const issue = r.error?.issues[0] as { message: string; params?: { code: string } };
      return [issue.params?.code, issue.message];
    };
    expect(why(text(5, 2).safeParse("0.255"))).toEqual([
      "field.decimal-scale",
      "At most 2 digits after the point",
    ]);
    expect(why(text(5, 2).safeParse("1234"))).toEqual([
      "field.decimal-range",
      "Number out of range",
    ]);
    expect(sent(text(5, 2).parse("-0123.4500"))).toBe(-123.45);
  });

  it("shows an answered number with its own decimals and sends it back as a number", () => {
    const answered = value(2).parse(0.5);
    expect(String(answered)).toBe("0.50");
    expect(sent(answered)).toBe(0.5);
    expect(sent(text(5, 2).parse(answered))).toBe(0.5);
    expect(sent(text(5, 2).parse(0.5))).toBe(0.5);
  });

  it("cuts a computed value to its type once, where the page sends it", () => {
    const send = mod.sentDecimal as (v: unknown, precision: number, scale: number) => unknown;
    expect(sent(send(new FakeDecimal("0.123456"), 19, 4))).toBe("0.1234");
    expect(sent(send(new FakeDecimal("0.255"), 5, 2))).toBe(0.25);
    // decimal.js spells a small value `1e-10`, which is no wire text.
    const small = new FakeDecimal("0.0000000001");
    small.toString = () => "1e-10";
    expect(sent(send(small, 28, 10))).toBe("0.0000000001");
    expect(send("1.23456", 19, 4)).toBe("1.23456");
    // What the user typed goes as typed: the server refuses it.
    const typed = typedAmounts.typedAmount as (text: string) => FakeDecimal;
    expect(sent(send(typed("0.123456"), 19, 4))).toBe("0.123456");
    expect(sent(send(typed("0.255"), 5, 2))).toBe(0.255);
    expect(send(null, 19, 4)).toBeNull();
  });

  it("reads a blank optional field as none", () => {
    expect(optional(5, 2).parse(" ")).toBeNull();
    expect(optional(5, 2).parse(null)).toBeNull();
    expect(optional(5, 2).parse(undefined)).toBeUndefined();
    expect(sent(optional(5, 2).parse("1.5"))).toBe(1.5);
  });
});
