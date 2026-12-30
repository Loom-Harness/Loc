// The operation parameters an operation's gates read, read off the AST.
//
// The gates are the signature `requires`, each `requires` the body starts
// with, and the `when`.  Two readers ask before the IR exists: the permission
// query's argument check (`can o.op(args)` may leave out a parameter no gate
// reads — `loom.can-args`) and the scaffold, which writes a permission query
// only for an operation whose `requires` gates read no parameter.  The IR
// settles the same question through `gateReadsParam` (`src/ir/util/op-gates.ts`);
// `test/system/gate-param-twin-census.test.ts` holds the two to the same answer
// over the whole corpus.

import { AstUtils } from "langium";
import {
  type Expression,
  isExistsExpr,
  isLambda,
  isNameRef,
  isRequiresStmt,
  type Operation,
} from "./generated/ast.js";
import { isServedOperation } from "./served-operation.js";

/** The operation's `requires` gate expressions: the header gates, then each
 *  `requires` the body starts with. */
export function requiresGateExprs(op: Operation): Expression[] {
  const out: Expression[] = [...op.gates];
  for (const st of op.body) {
    if (!isRequiresStmt(st)) break;
    out.push(st.expr);
  }
  return out;
}

/** The names of `op`'s parameters that `exprs` read. */
function paramsRead(op: Operation, exprs: readonly Expression[]): Set<string> {
  const names = new Set(op.params.map((p) => p.name));
  const read = new Set<string>();
  for (const e of exprs) {
    for (const n of AstUtils.streamAst(e)) {
      if (!isNameRef(n) || !names.has(n.name)) continue;
      // A lambda parameter of the same name shadows the operation's.
      const lambda = AstUtils.getContainerOfType(n, isLambda);
      if (lambda && lambda.param === n.name) continue;
      read.add(n.name);
    }
  }
  return read;
}

/** The parameters any of the operation's gates read: its `requires` gates and
 *  its `when`. */
export function gateReadParams(op: Operation): Set<string> {
  return paramsRead(op, [...requiresGateExprs(op), ...(op.when ? [op.when] : [])]);
}

/** True when `op` gets a permission query: a public, `when`-gated operation
 *  none of whose gates reads a parameter, so the query answers it from the row
 *  alone.  The AST twin of `isPermissionQueryOp` (`src/ir/util/op-gates.ts`),
 *  read by the scaffold, which expands before the IR exists. */
export function hasPermissionQuery(op: Operation): boolean {
  return isServedOperation(op) && op.when !== undefined && gateReadParams(op).size === 0;
}

/** True when the api's scaffold writes `op`'s permission query, which a page may
 *  ask: the query answers from the row alone, so a gate that reads other rows
 *  leaves the operation without one and its submit decides. */
export function hasWrittenPermissionQuery(op: Operation): boolean {
  return hasPermissionQuery(op) && !gatesReadRepository(op);
}

/** True when one of `op`'s gates (its `requires` gates and its `when`) holds an
 *  `exists` quantifier: the operation's own HTTP handler reads the quantified
 *  repository to evaluate it, so no other body may call the operation.  The AST
 *  twin of the IR's in-app `exists` read, for the scaffold, which expands before
 *  the IR exists. */
function gatesReadRepository(op: Operation): boolean {
  return [...requiresGateExprs(op), ...(op.when ? [op.when] : [])].some((e) =>
    AstUtils.streamAst(e).some(isExistsExpr),
  );
}
