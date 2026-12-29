// -------------------------------------------------------------------------
// `patch(a, b)` — the statement that makes an `update` operation a partial
// update: each named parameter is written to the field of the same name, and a
// request may leave any of them out (the field keeps its value) or send `null`
// (which clears a `T?` field).  Read by the AST validator and by lowering, which
// expands it to the assignments it stands for.
//
// A `patch` the aggregate declares itself (an operation or function of that
// name) is an ordinary call, not this statement.
// -------------------------------------------------------------------------

import { AstUtils } from "langium";
import {
  type AssignOrCallStmt,
  isAggregate,
  isAssignOrCallStmt,
  isFunctionDecl,
  isOperation,
  type Operation,
} from "./generated/ast.js";

export const PATCH_STMT_NAME = "patch";

export function isPatchStmt(node: unknown): node is AssignOrCallStmt {
  if (!isAssignOrCallStmt(node) || node.op) return false;
  const lv = node.target;
  if (lv.head !== PATCH_STMT_NAME || !lv.call || lv.tail.length > 0) return false;
  const agg = AstUtils.getContainerOfType(node, isAggregate);
  return !agg?.members.some(
    (m) => (isOperation(m) || isFunctionDecl(m)) && m.name === PATCH_STMT_NAME,
  );
}

/** True when `op`'s body says `patch(…)`: its arguments may be left out of a
 *  call on a row (\`n.update(title: "x")\` keeps the rest), and a command
 *  handler may pass it the request record whole (\`n.update(cmd)\`). */
export function isPatchOperation(op: unknown): op is Operation {
  return isOperation(op) && op.body.some(isPatchStmt);
}
