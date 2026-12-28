// A `long` as a JavaScript `bigint` — the arms the node backend and React lay
// over the shared JavaScript tables, whose `long` is a `number` (the frozen
// JavaScript frontends', which refuse a `long` at their wire).
//
// `bigint` and `number` never meet by themselves: `1n + 1` throws and
// `1n === 1` is false.  A value that flows into a `long` slot is converted by
// the `convert` nodes of `src/ir/plan/long-widening.ts`; the two operands of
// one operator are brought together here, off the types on the node.

import type { BinOp, ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import { bodyTypeOf } from "../../util/expr-body-type.js";
import type { IntegralKind } from "./checked-int.js";
import { DECLARED_INT_RANGE } from "./checked-int.js";
import type { JsCollectionRenderers } from "./js-collection-ops.js";
import type { JsIntrinsicRenderers } from "./js-intrinsics.js";

const primitive = (t: TypeIR | undefined): string | undefined => {
  const p = t?.kind === "optional" ? t.inner : t;
  return p?.kind === "primitive" ? p.name : undefined;
};

/** Whether `t` is `long` or `long?`. */
export const isLong = (t: TypeIR | undefined): boolean => primitive(t) === "long";

/** A `long` literal. */
export const jsLongLiteral = (value: string): string => `${value}n`;

/** `convert` from or to `long`, or null when the pair is another one's. */
export function jsLongConvert(
  value: string,
  e: Extract<ExprIR, { kind: "convert" }>,
): string | null {
  const to = e.target === "long" && e.from !== "long" ? "BigInt" : undefined;
  const from = e.from === "long" && e.target === "decimal" ? "Number" : undefined;
  const fn = to ?? from;
  if (!fn) return e.from === "long" && e.target === "long" ? value : null;
  return e.optional ? `((${value}) == null ? null : ${fn}(${value}))` : `${fn}(${value})`;
}

const MEET: ReadonlySet<BinOp> = new Set<BinOp>(["+", "-", "*", "%", "==", "!="]);

/** The operands of `e` with an `int` beside a `long` made a `bigint`, and a
 *  `long` beside a `decimal` compared for equality made a `number`.  An
 *  ordering compares the two as they are. */
export function jsLongOperands(
  left: string,
  right: string,
  e: Extract<ExprIR, { kind: "binary" }>,
): [string, string] {
  if (!MEET.has(e.op)) return [left, right];
  const l = primitive(e.leftType);
  const r = primitive(e.rightType ?? bodyTypeOf(e.right));
  const as = (fn: string, text: string, t: TypeIR | undefined): string =>
    t?.kind === "optional" ? `((${text}) == null ? null : ${fn}(${text}))` : `${fn}(${text})`;
  const rightType = e.rightType ?? bodyTypeOf(e.right);
  if (l === "long" && r === "int") return [left, as("BigInt", right, rightType)];
  if (l === "int" && r === "long") return [as("BigInt", left, e.leftType), right];
  if (e.op !== "==" && e.op !== "!=") return [left, right];
  if (l === "long" && r === "decimal") return [as("Number", left, e.leftType), right];
  if (l === "decimal" && r === "long") return [left, as("Number", right, rightType)];
  return [left, right];
}

/** `expr`, an integer `+ - *` result, refused by `overflow` outside its type's
 *  range (RS-48).  An inline arrow, so no module needs a helper import. */
export function jsCheckedInt(expr: string, kind: IntegralKind, overflow: string): string {
  const { min, max } = DECLARED_INT_RANGE[kind];
  const [type, unit] = kind === "long" ? ["bigint", "n"] : ["number", ""];
  return `((__v: ${type}): ${type} => { if (__v < ${min}${unit} || __v > ${max}${unit}) throw ${overflow}; return __v; })(${expr})`;
}

/** The intrinsics whose receiver or result is a `long`. */
export const JS_LONG_INTRINSICS: JsIntrinsicRenderers = {
  "string.uncheckedLong": (recv) => `BigInt(${recv})`,
  "long.abs": (recv) => `((__v: bigint): bigint => (__v < 0n ? -__v : __v))(${recv})`,
  // `bigint` division truncates toward zero, the catalogue contract.
  "long.divTrunc": (recv, args) => `(${recv} / (${args[0]}))`,
  "long.min": (recv, args) =>
    `((__a: bigint, __b: bigint): bigint => (__b < __a ? __b : __a))(${recv}, ${args[0]})`,
  "long.max": (recv, args) =>
    `((__a: bigint, __b: bigint): bigint => (__b > __a ? __b : __a))(${recv}, ${args[0]})`,
  "duration.toDays": (recv) => `BigInt(Math.trunc((${recv}) / 86400000))`,
  "duration.toHours": (recv) => `BigInt(Math.trunc((${recv}) / 3600000))`,
  "duration.toMinutes": (recv) => `BigInt(Math.trunc((${recv}) / 60000))`,
};

/** The type a `sum` adds up: its lambda's, or a bare list's element. */
function summed(e: Extract<ExprIR, { kind: "method-call" }> | undefined): TypeIR | undefined {
  const lam = e?.args[0];
  if (lam?.kind === "lambda" && lam.body) return bodyTypeOf(lam.body);
  const recv = e?.receiverType.kind === "optional" ? e.receiverType.inner : e?.receiverType;
  return recv?.kind === "array" ? recv.element : undefined;
}

/** Whether a `sum` adds up `long`s. */
export const isLongSum = (e: Extract<ExprIR, { kind: "method-call" }> | undefined): boolean =>
  isLong(summed(e));

/** A sum of `long`s, folded from `0n`. */
const jsLongSum = (recv: string, args: readonly string[]): string =>
  args.length === 1
    ? `${recv}.reduce((acc, x) => acc + (${args[0]})(x), 0n)`
    : `${recv}.reduce((acc, x) => acc + x, 0n)`;

/** `base` with a sum of `long` folded from `0n`. */
export function withLongSums(base: JsCollectionRenderers): JsCollectionRenderers {
  return {
    ...base,
    sum: (recv, args, e) => (isLongSum(e) ? jsLongSum(recv, args) : base.sum!(recv, args, e)),
  };
}

/** The claims that hold a `long`, or a list of them. */
export function longClaimNames(
  fields: readonly { readonly name: string; readonly type: TypeIR }[],
): string[] {
  const element = (t: TypeIR): TypeIR =>
    t.kind === "optional" ? element(t.inner) : t.kind === "array" ? element(t.element) : t;
  return fields.filter((f) => isLong(element(f.type))).map((f) => f.name);
}
