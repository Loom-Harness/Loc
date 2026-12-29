// `decimal(p, s)` read off its written arguments, and the one name rule beside it:
// `money` is `decimal(19, 4)`.  The typing pass, lowering, the printer and the
// validator all ask here.  Pure, zero dependencies.

/** Significant digits and the digits behind the point. */
export interface DecimalSize {
  readonly precision: number;
  readonly scale: number;
}

/** What `money` names. */
export const MONEY_SIZE: DecimalSize = { precision: 19, scale: 4 };

/** The largest precision: what every supported database column holds. */
export const MAX_PRECISION = 38;

/** Up to this many digits a JSON number carries a decimal exactly; above it the
 *  wire is a string. */
export const MAX_NUMBER_DIGITS = 15;

const NAMES = ["precision", "scale"] as const;

/** The size `decimal(…)` declares, or why its arguments name none. */
export function readDecimalSize(
  args: readonly { readonly name?: string; readonly value: number }[],
): DecimalSize | "arguments" | "bounds" {
  // Named or by position, not half of each, as in every call.
  if (args.length !== 2 || (args[0]!.name === undefined) !== (args[1]!.name === undefined))
    return "arguments";
  const read: Partial<Record<(typeof NAMES)[number], number>> = {};
  for (const [i, arg] of args.entries()) {
    const name = arg.name === undefined ? NAMES[i] : NAMES.find((n) => n === arg.name);
    if (name === undefined || read[name] !== undefined) return "arguments";
    read[name] = arg.value;
  }
  const { precision, scale } = read;
  if (precision === undefined || scale === undefined) return "arguments";
  if (precision < 1 || precision > MAX_PRECISION || scale > precision) return "bounds";
  return { precision, scale };
}

/** The part of a primitive type node that says it is an exact decimal: the name
 *  `money` for every one, with its size when that is not `money`'s own.  `{ name }`
 *  for any other primitive. */
export function exactDecimalType<N extends string>(base: {
  readonly name: N;
  readonly size?: readonly { readonly name?: string; readonly value: number }[];
}): { name: N | "money"; precision?: number; scale?: number } {
  if (base.name !== "decimal" || !base.size?.length) return { name: base.name };
  const size = readDecimalSize(base.size);
  // A refused size still reads as an exact decimal, so its uses raise no error of their own.
  if (typeof size === "string") return { name: "money" };
  return size.precision === MONEY_SIZE.precision && size.scale === MONEY_SIZE.scale
    ? { name: "money" }
    : { name: "money", ...size };
}

/** What the OpenAPI document says about a declared size. */
export const sizeDescription = (size: {
  readonly precision: number | string;
  readonly scale: number | string;
}): string => `At most ${size.precision} digits, ${size.scale} of them behind the point.`;

/** The type as the author writes it. */
export function exactDecimalText(t: {
  readonly precision?: number;
  readonly scale?: number;
}): string {
  return t.precision === undefined ? "money" : `decimal(${t.precision}, ${t.scale})`;
}

/** A rendered operand of exact arithmetic: a numeric literal with more digits than a
 *  JavaScript number holds is handed to decimal.js as text, every other one as it is. */
export function exactOperandText(rendered: string): string {
  if (!/^-?[0-9]+(\.[0-9]+)?$/.test(rendered)) return rendered;
  const digits = rendered.replace(/[-.]/g, "").replace(/^0+/, "");
  return digits.length > MAX_NUMBER_DIGITS ? `"${rendered}"` : rendered;
}
