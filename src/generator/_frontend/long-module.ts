// `src/lib/long.ts` — a `long` at the edges of a React app.
//
// A page holds a `long` as a `bigint`; the wire spells it as its decimal
// digits (`src/ir/util/codec.ts`).  A response schema and a form's request
// schema both parse through this module, and it gives a `bigint` the JSON form
// it does not have by itself, so a request body, a query key and a persisted
// store all carry the digits.

/** The module, framework-neutral TypeScript over zod. */
export const LONG_MODULE_TS = `// Auto-generated.  Do not edit by hand.
import { z } from "zod";
import { parseFormText, refuseFormText } from "./form-text";

// A 64-bit integer is its decimal digits in JSON: a JSON number is exact only
// to 2^53.
Object.defineProperty(BigInt.prototype, "toJSON", {
  value(this: bigint): string {
    return this.toString();
  },
  configurable: true,
  writable: true,
});

/** A 64-bit integer: its digits in a response, read into a \`bigint\`.  A value
 *  object's schema is the form's too, which holds the \`bigint\` already read. */
export const longSchema = z
  .union([z.bigint(), z.string().regex(/^-?[0-9]+$/)])
  .transform((v): bigint => BigInt(v));

const held = z.union([z.bigint(), z.string()]);

/** A required 64-bit form field: its text, parsed by the form text rule.  A
 *  \`bigint\` (a seed, a caller's value) passes through. */
export const longText = held.transform((v, ctx): bigint => {
  const parsed = parseFormText("long", v, false);
  return parsed.ok ? BigInt(parsed.value as string) : refuseFormText(ctx, parsed.refusal);
});

/** An optional 64-bit form field: a blank is \`null\`, a key the form does not
 *  carry stays absent. */
export const longTextOpt = z
  .union([held, z.null()])
  .transform((v, ctx): bigint | null => {
    const parsed = parseFormText("long", v, true);
    if (!parsed.ok) return refuseFormText(ctx, parsed.refusal);
    return parsed.value === null ? null : BigInt(parsed.value as string);
  })
  .optional();

/** A list of 64-bit integers typed as comma-separated text, refused at its own
 *  field when one item does not parse. */
export const longTextList = z.array(held).transform((items, ctx): bigint[] => {
  const parsedItems: bigint[] = [];
  for (const item of items) {
    const parsed = parseFormText("long", item, false);
    if (!parsed.ok) return refuseFormText(ctx, parsed.refusal);
    parsedItems.push(BigInt(parsed.value as string));
  }
  return parsedItems;
});
`;

/** The names a schema module imports from it. */
export const LONG_SCHEMAS = ["longSchema", "longText", "longTextOpt", "longTextList"] as const;
