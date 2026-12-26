// The permission-query library: `payload CanResult { allowed: bool }`, what a
// `can<Op><Agg>` query answers.  Seen by a context that names it, as every
// context does whose `handlers` macro writes such a query.

import { type AstNode, AstUtils } from "langium";
import { field, payload, primType } from "../macros/api/index.js";
import { CAN_RESULT } from "../util/builtin-type-names.js";
import { type BoundedContext, isBuilderCall } from "./generated/ast.js";

/** Does `ctx` name `CanResult`? */
export function namesCanResult(ctx: BoundedContext): boolean {
  return AstUtils.streamAllContents(ctx).some(
    (n) =>
      (isBuilderCall(n) && n.type === CAN_RESULT) ||
      AstUtils.streamReferences(n).some((r) => r.reference.$refText === CAN_RESULT),
  );
}

/** The library's declarations, built fresh. */
export const permissionQueryMembers = (): AstNode[] => [
  payload(CAN_RESULT, [field("allowed", primType("bool"))]),
];
