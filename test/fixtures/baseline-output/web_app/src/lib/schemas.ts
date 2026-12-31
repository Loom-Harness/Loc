// Auto-generated.  Do not edit by hand.
import Decimal from "decimal.js";
import { z } from "zod";
import { parseFormText, refuseFormText } from "./form-text";

/**
 * A money form field: the text the user typed, parsed by the form text rule
 * (`./form-text`) — a blank is `"0"` when required and `null` when
 * optional, a text outside the money grammar is refused in its field, and an
 * accepted text keeps its own digits on the wire.  A `Decimal` (a seed, a
 * caller's value) passes through.
 */
export const moneyText = z.union([z.instanceof(Decimal), z.string()]).transform((v, ctx): Decimal => {
  if (v instanceof Decimal) return v;
  const parsed = parseFormText("money", v, false);
  return parsed.ok ? asTyped(new Decimal(parsed.value as string), parsed.value as string) : refuseFormText(ctx, parsed.refusal);
});

/** Pin a typed amount's rendering to the text the user typed: the form sends
 *  exactly that text (P-UI-5). */
function asTyped(d: Decimal, text: string): Decimal {
  Object.defineProperty(d, "toString", { value: () => text });
  Object.defineProperty(d, "toJSON", { value: () => text });
  return d;
}
