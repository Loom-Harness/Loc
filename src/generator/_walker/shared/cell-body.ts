// The body of a `Column`'s accessor as the content of one cell.

import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { WALKER_PRIMITIVES } from "../registry.js";
import type { WalkContext } from "../walker-core.js";

/** Does `body` choose between elements (`match { … => Text { … } }`,
 *  `done ? Badge { … } : Text { … }`)?  Its branches are markup, so the cell is
 *  walked as the page body is; a choice between values stays an expression.
 *
 *  React only: on the other frameworks such a cell is a known gap, and their
 *  output is locked. */
export function choosesElements(body: ExprIR, ctx: WalkContext): boolean {
  if (ctx.target.framework !== "react") return false;
  return branchesOf(body).some((b) => isElement(b, ctx) || choosesElements(b, ctx));
}

function branchesOf(body: ExprIR): readonly ExprIR[] {
  if (body.kind === "match")
    return [...body.arms.map((a) => a.value), ...(body.otherwise ? [body.otherwise] : [])];
  if (body.kind === "ternary") return [body.then, body.otherwise];
  return [];
}

/** Is `e` a page primitive or a component, which renders as markup? */
export function isElement(e: ExprIR, ctx: WalkContext): boolean {
  return (
    e.kind === "call" &&
    e.callKind === "free" &&
    (WALKER_PRIMITIVES[e.name] !== undefined || ctx.userComponents.has(e.name))
  );
}
