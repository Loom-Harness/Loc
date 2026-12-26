// The expression leaves of a page that holds a `long` as a `bigint`, laid over
// the shared JavaScript ones (`_walker/js-expr-leaves.ts`).

import type { ExprIR, LiteralKind, TypeIR } from "../../../ir/types/loom-ir.js";
import { intrinsicKey } from "../../../util/intrinsics.js";
import { JS_COLLECTION_RENDERERS } from "../../_expr/js-collection-ops.js";
import {
  JS_LONG_INTRINSICS,
  jsLongConvert,
  jsLongLiteral,
  jsLongOperands,
  withLongSums,
} from "../../_expr/js-long.js";
import { jsExprLeaves, renderJsCollectionOp } from "../../_walker/js-expr-leaves.js";
import type { WalkerTarget } from "../../_walker/target.js";

const COLLECTIONS = withLongSums(JS_COLLECTION_RENDERERS);

export const reactLongLeaves = {
  exprLiteral: (lit: LiteralKind, value: string): string =>
    lit === "long" ? jsLongLiteral(value) : jsExprLeaves.exprLiteral(lit, value),
  exprNumericBinary(
    left: string,
    right: string,
    e: Extract<ExprIR, { kind: "binary" }>,
  ): string | null {
    const [l, r] = jsLongOperands(left, right, e);
    return l === left && r === right ? null : jsExprLeaves.exprBinary(l, r, e.op);
  },
  exprConvert: (value: string, target: string, from: string | undefined, optional?: boolean) =>
    jsLongConvert(value, {
      kind: "convert",
      target,
      from,
      ...(optional ? { optional } : {}),
    } as Extract<ExprIR, { kind: "convert" }>) ?? jsExprLeaves.exprConvert(value, target, from),
  renderIntrinsic: (receiverType: TypeIR, member: string, recv: string, args: readonly string[]) =>
    (receiverType.kind === "primitive"
      ? JS_LONG_INTRINSICS[intrinsicKey(receiverType.name, member)]?.(recv, [...args])
      : undefined) ?? jsExprLeaves.renderIntrinsic?.(receiverType, member, recv, args),
  renderCollectionOp: (spec: Parameters<typeof renderJsCollectionOp>[0]) =>
    spec.op === "sum"
      ? COLLECTIONS.sum!(`(${spec.recv})`, [...spec.args], spec.call)
      : renderJsCollectionOp(spec),
} satisfies Partial<WalkerTarget>;
