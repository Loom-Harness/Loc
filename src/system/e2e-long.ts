// A `long` in a generated `test e2e` body.  The author reads and writes it as an
// integer; the suite holds the wire value, its decimal digits, so an equality
// compares text and an ordering or a sum goes through `BigInt`, which takes the
// digits and loses none.

import type { ExprIR, TypeIR } from "../ir/types/loom-ir.js";
import { bodyTypeOf } from "../util/expr-body-type.js";

const isLong = (t: TypeIR | undefined): boolean => {
  const p = t?.kind === "optional" ? t.inner : t;
  return p?.kind === "primitive" && p.name === "long";
};

const ORDER: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);
const ARITHMETIC: ReadonlySet<string> = new Set(["+", "-", "*", "%"]);

/** `left op right` where a side is a `long`, or null. */
export function e2eLongBinary(
  left: string,
  right: string,
  e: Extract<ExprIR, { kind: "binary" }>,
  /** The suite's reader of any wire number. */
  num = "__num",
): string | null {
  if (!isLong(e.leftType) && !isLong(e.rightType ?? bodyTypeOf(e.right))) return null;
  const isNull = (x: ExprIR): boolean => x.kind === "literal" && x.lit === "null";
  if (isNull(e.left) || isNull(e.right)) return null;
  if (ORDER.has(e.op)) return `BigInt(${left}) ${e.op} BigInt(${right})`;
  if (e.op === "==" || e.op === "!=") return `String(${left}) ${e.op}= String(${right})`;
  if (ARITHMETIC.has(e.op) && isLong(e.resultType))
    return `String(BigInt(${left}) ${e.op} BigInt(${right}))`;
  return `${num}(${left}) ${e.op} ${num}(${right})`;
}

/** `-value` of a `long`, or null for any other operand. */
export const e2eLongNegation = (
  value: string,
  e: Extract<ExprIR, { kind: "unary" }>,
): string | null =>
  e.op === "-" && isLong(bodyTypeOf(e.operand)) ? `String(-BigInt(${value}))` : null;

/** `convert` to `long`: the digits. */
export const e2eLongConvert = (
  value: string,
  e: Extract<ExprIR, { kind: "convert" }>,
): string | null =>
  e.target !== "long"
    ? null
    : e.optional
      ? `((${value}) == null ? null : String(${value}))`
      : `String(${value})`;

/** The matchers that order their operands: `expect(v).toBeGreaterThan(5)`. */
const ORDERING_MATCHERS: ReadonlySet<string> = new Set([
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
  "toBeLessThan",
  "toBeLessThanOrEqual",
]);

/** How the operands of matcher `e` are spelled over `render`. */
export function e2eMatcherOperands(
  e: ExprIR,
  render: (x: ExprIR) => string,
): (x: ExprIR) => string {
  return e.kind === "method-call" && ORDERING_MATCHERS.has(e.member) && isLong(e.receiverType)
    ? (x) => `BigInt(${render(x)})`
    : render;
}

/** `xs.sum(λ)` over `long`s: its digits, or null for any other sum. */
export function e2eLongSum(
  recv: string,
  args: readonly string[],
  e: Extract<ExprIR, { kind: "method-call" }>,
): string | null {
  if (e.member !== "sum" || !isLong(e.resultType)) return null;
  const item = args.length === 1 ? `(${args[0]})(__x)` : "__x";
  return `String(${recv}.reduce((__acc: bigint, __x: any) => __acc + BigInt(${item}), 0n))`;
}
