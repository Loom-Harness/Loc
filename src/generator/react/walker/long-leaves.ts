// The expression leaves of a page that holds a `long` as a `bigint`, laid over
// the shared JavaScript ones (`_walker/js-expr-leaves.ts`).

import type { ExprIR, LiteralKind, TypeIR } from "../../../ir/types/loom-ir.js";
import { intrinsicKey } from "../../../util/intrinsics.js";
import { jsCollectionRenderers } from "../../_expr/js-collection-ops.js";
import {
  JS_LONG_INTRINSICS,
  jsLongConvert,
  jsLongLiteral,
  jsLongOperands,
  withLongSums,
} from "../../_expr/js-long.js";
import { type ExprLeaves, jsExprLeavesFor } from "../../_walker/js-expr-leaves.js";
import type { WalkerTarget } from "../../_walker/target.js";

/** A `datetime` on a page is its ISO text, where the server holds a `Date`: the
 *  operations that answer another instant answer text here. */
const TEXT_INSTANTS: Readonly<Record<string, (recv: string) => string>> = {
  "datetime.startOfDay": (recv) =>
    `(new Date(${recv}).toISOString().slice(0, 10) + "T00:00:00.000Z")`,
};

/** The leaves of a live page, whose code names decimal.js's class `decimal`. */
export function reactLeavesFor(decimal: string) {
  const leaves = jsExprLeavesFor(decimal);
  const collections = withLongSums(jsCollectionRenderers(decimal));
  return {
    ...leaves,
    exprLiteral: (lit: LiteralKind, value: string): string =>
      lit === "long" ? jsLongLiteral(value) : leaves.exprLiteral(lit, value),
    exprNumericBinary(
      left: string,
      right: string,
      e: Extract<ExprIR, { kind: "binary" }>,
    ): string | null {
      const [l, r] = jsLongOperands(left, right, e);
      return l === left && r === right ? null : leaves.exprBinary(l, r, e.op);
    },
    exprConvert: (value: string, target: string, from: string | undefined, optional?: boolean) =>
      jsLongConvert(value, {
        kind: "convert",
        target,
        from,
        ...(optional ? { optional } : {}),
      } as Extract<ExprIR, { kind: "convert" }>) ?? leaves.exprConvert(value, target, from),
    renderIntrinsic: (
      receiverType: TypeIR,
      member: string,
      recv: string,
      args: readonly string[],
    ) =>
      (receiverType.kind === "primitive"
        ? (JS_LONG_INTRINSICS[intrinsicKey(receiverType.name, member)]?.(recv, [...args]) ??
          TEXT_INSTANTS[intrinsicKey(receiverType.name, member)]?.(recv))
        : undefined) ?? leaves.renderIntrinsic?.(receiverType, member, recv, args),
    renderCollectionOp: (spec: Parameters<NonNullable<ExprLeaves["renderCollectionOp"]>>[0]) =>
      spec.op === "sum"
        ? collections.sum!(`(${spec.recv})`, [...spec.args], spec.call)
        : leaves.renderCollectionOp?.(spec),
  } satisfies Partial<WalkerTarget>;
}
