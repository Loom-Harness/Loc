// The one owner of the `money` zod schema the decimal.js frontends (React, Vue,
// Svelte) emit into `src/lib/schemas.ts`.  Request forms and read responses
// both parse through it, so it decides what a page holds for a money field.
//
// The wire spells money as a fixed-scale decimal STRING (RS-12: "98.7600").
// decimal.js normalises trailing zeros away — `new Decimal("98.7600")`
// stringifies as "98.76" — so a parsed value handed to the verbatim money
// display (`money-format.ts`, M-T1.25) would print a different number of digits
// than the database stores.  The parsed instance therefore keeps the wire
// string's scale in its own `toString`/`toJSON`: the value a page renders is
// the value the backend sent, digit for digit.  Arithmetic still yields plain
// decimal.js instances (a computed sum has no stored scale to keep), and a form
// value the money input built is passed through untouched.

import { fieldCode } from "../../ir/util/wire-policy.js";
import { MAX_NUMBER_DIGITS, MAX_PRECISION } from "../../util/exact-decimal.js";
import { wireErrorMessage } from "../_i18n/wire-error-text.js";

/** `src/lib/schemas.ts` money block — framework-neutral TypeScript. */
export const MONEY_SCHEMA_TS = `// Auto-generated.  Do not edit by hand.
import Decimal from "decimal.js";
import { z } from "zod";
import { parseFormText, refuseFormText } from "./form-text";

/**
 * Schema for the \`money\` primitive, on both of its inbound shapes:
 *
 *   - Wire JSON: a decimal-formatted string (\`"123.4500"\`) — parsed
 *     to a \`decimal.js\` Decimal instance that still renders the wire's
 *     own digits (\`"123.4500"\`, not decimal.js's normalised
 *     \`"123.45"\`), so the screen shows what the database stores.
 *   - Form state: an already-constructed Decimal — the money input
 *     control converts on change, so the zod resolver sees the
 *     instance, not a string.  Passed through unchanged.
 *
 * Format violations and parse failures both surface as typed Zod
 * issues — invalid input becomes a form-level error attached to the
 * field, not an uncaught throw.
 */
export const moneySchema = z.union([z.instanceof(Decimal), z.string()]).transform((s, ctx) => {
  if (s instanceof Decimal) return s;
  if (!/^-?\\d+(\\.\\d+)?$/.test(s)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: \`Invalid decimal: \${JSON.stringify(s)}\`,
    });
    return z.NEVER;
  }
  try {
    return keepScale(new Decimal(s), s);
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: \`Invalid decimal: \${JSON.stringify(s)}\`,
    });
    return z.NEVER;
  }
});

/**
 * A money form field: the text the user typed, parsed by the form text rule
 * (\`./form-text\`) — a blank is \`"0"\` when required and \`null\` when
 * optional, a text outside the money grammar is refused in its field, and an
 * accepted text keeps its own digits on the wire.  A \`Decimal\` (a seed, a
 * caller's value) passes through.
 */
export const moneyText = z.union([z.instanceof(Decimal), z.string()]).transform((v, ctx): Decimal => {
  if (v instanceof Decimal) return v;
  const parsed = parseFormText("money", v, false);
  return parsed.ok ? asTyped(new Decimal(parsed.value as string), parsed.value as string) : refuseFormText(ctx, parsed.refusal);
});

/** An optional money form field: a blank is \`null\`, a key the form does
 *  not carry stays absent. */
export const moneyTextOpt = z
  .union([z.instanceof(Decimal), z.string(), z.null()])
  .transform((v, ctx): Decimal | null => {
    if (v instanceof Decimal) return v;
    const parsed = parseFormText("money", v, true);
    if (!parsed.ok) return refuseFormText(ctx, parsed.refusal);
    return parsed.value === null ? null : asTyped(new Decimal(parsed.value as string), parsed.value as string);
  })
  .optional();

/** Pin a typed amount's rendering to the text the user typed: the form sends
 *  exactly that text (P-UI-5). */
function asTyped(d: Decimal, text: string): Decimal {
  Object.defineProperty(d, "toString", { value: () => text });
  Object.defineProperty(d, "toJSON", { value: () => text });
  return d;
}

/** Pin a parsed Decimal's rendering to the scale of the string it was parsed
 *  from: decimal.js drops trailing zeros, the wire's fixed scale keeps them. */
function keepScale(d: Decimal, wire: string): Decimal {
  const dot = wire.indexOf(".");
  const scale = dot < 0 ? 0 : wire.length - dot - 1;
  const text = (): string => d.toFixed(scale);
  Object.defineProperty(d, "toString", { value: text });
  Object.defineProperty(d, "toJSON", { value: text });
  return d;
}
`;

/** The block of `src/lib/schemas.ts` a page with a `decimal(p, s)` adds: the same
 *  parse as `money`'s, held to the declared size, so a form refuses the digits the
 *  server would refuse.  A size a JSON number carries is sent as one. */
const EXACT_DECIMAL_SCHEMAS_TS = `
// A product of two exact decimals has up to ${2 * MAX_PRECISION} digits; decimal.js keeps 20 by default.
Decimal.set({ precision: ${2 * MAX_PRECISION} });

/** Why \`text\` is no \`decimal(precision, scale)\`, as the server refuses it, or
 *  undefined when it is one. */
function misfit(text: string, precision: number, scale: number): FormTextRefusal | undefined {
  const [whole = "", fraction = ""] = text.replace(/^-/, "").split(".");
  if (whole.replace(/^0+/, "").length > precision - scale)
    return { code: ${JSON.stringify(fieldCode("decimal-range"))}, message: ${JSON.stringify(wireErrorMessage(fieldCode("decimal-range")))}, params: { value: text } };
  if (fraction.replace(/0+$/, "").length > scale)
    return { code: ${JSON.stringify(fieldCode("decimal-scale"))}, message: \`${wireErrorMessage(fieldCode("decimal-scale")).replace("{scale}", "${scale}")}\`, params: { value: text, scale } };
  return undefined;
}

/** A value that renders as \`text\` and is sent as that text, or as the number the text
 *  spells when \`precision\` fits a JSON number. */
const asSized = (text: string, precision: number): Decimal =>
  precision <= ${MAX_NUMBER_DIGITS} ? asNumber(text) : asTyped(new Decimal(text), text);

function asNumber(text: string): Decimal {
  const d = new Decimal(text);
  Object.defineProperty(d, "toString", { value: () => text });
  Object.defineProperty(d, "toJSON", { value: () => Number(text) });
  return d;
}

/** A value a page sends for a \`decimal(precision, scale)\`, \`money\` included: a computed
 *  one is rounded half-even here, once, since the server refuses the digits the type
 *  does not hold.  An amount the user typed goes as typed, so too many decimals are
 *  refused and never rounded; every other value goes as it is. */
export function sentDecimal<T>(v: T, precision: number, scale: number): T {
  if (!(v instanceof Decimal)) return v;
  const own = v.toString();
  const keep = isTypedAmount(v) || v.decimalPlaces() <= scale;
  const text = keep ? (/e/i.test(own) ? v.toFixed() : own) : v.toFixed(scale, Decimal.ROUND_HALF_EVEN);
  return asSized(text, precision) as T;
}

function readSized(
  v: Decimal | string | number,
  precision: number,
  scale: number,
  ctx: z.RefinementCtx,
): Decimal {
  if (typeof v !== "string") return sentDecimal(new Decimal(v), precision, scale);
  const parsed = parseFormText("money", v, false);
  if (!parsed.ok) return refuseFormText(ctx, parsed.refusal);
  const text = parsed.value as string;
  const why = misfit(text, precision, scale);
  if (why === undefined) return asSized(text, precision);
  return refuseFormText(ctx, why);
}

/** A form field of a \`decimal(precision, scale)\`: the text the user typed. */
export const exactText = (precision: number, scale: number) =>
  z
    .union([z.instanceof(Decimal), z.string(), z.number()])
    .transform((v, ctx): Decimal => readSized(v, precision, scale, ctx));

/** An optional one: a blank is \`null\`, a key the form does not carry stays absent. */
export const exactTextOpt = (precision: number, scale: number) =>
  z
    .union([z.instanceof(Decimal), z.string(), z.number(), z.null()])
    .transform((v, ctx): Decimal | null =>
      v === null || (typeof v === "string" && v.trim() === "") ? null : readSized(v, precision, scale, ctx),
    )
    .optional();

/** A \`decimal(p, scale)\` the server answers as a number, shown with its own digits. */
export const exactValue = (scale: number) =>
  z.number().transform((n) => asNumber(new Decimal(n).toFixed(scale)));
`;

/** `src/lib/schemas.ts` of a page that sends or reads a `decimal(p, s)`: `money`'s
 *  block and the one for the declared sizes. */
export const withExactSchemas = (moneyTs: string): string =>
  `${moneyTs.replace(
    'from "./form-text";\n',
    'from "./form-text";\nimport type { FormTextRefusal } from "./form-text";\nimport { isTypedAmount } from "./typed-amount";\n',
  )}${EXACT_DECIMAL_SCHEMAS_TS}`;
