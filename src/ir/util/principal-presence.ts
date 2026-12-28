// Where `currentUser` may be nobody, and which reads of it are tested first.
//
// A public page and a handler answered without sign-in run for a caller who may
// not be signed in.  There `currentUser` is either the caller or null, and a
// read of it is safe only behind a test that decides it is not null:
//
//   currentUser != null ? currentUser.name : "Guest"
//   currentUser != null && currentUser.role == agent
//   match { currentUser == null => "Guest", else => currentUser.name }
//
// The test and the read sit in the same expression or in one `if`, and every
// live target renders both as the same guard in the same function, so the
// target's own compiler narrows the read too.

import type { ExprIR, StmtIR, WorkflowStmtIR } from "../types/loom-ir.js";
import {
  walkExprChildren,
  walkExprDeep,
  walkStmtChildren,
  walkWorkflowStmtChildren,
  walkWorkflowStmtOwnExprsDeep,
} from "./walk.js";

const isPrincipal = (e: ExprIR): boolean =>
  e.kind === "paren" ? isPrincipal(e.inner) : e.kind === "ref" && e.refKind === "current-user";

const isNull = (e: ExprIR): boolean =>
  e.kind === "paren" ? isNull(e.inner) : e.kind === "literal" && e.lit === "null";

/** The operator of `currentUser != null` / `currentUser == null`, whichever side
 *  the null is on; undefined for any other expression. */
function nullTest(e: ExprIR): "==" | "!=" | undefined {
  if (e.kind !== "binary" || (e.op !== "==" && e.op !== "!=")) return undefined;
  const tests =
    (isPrincipal(e.left) && isNull(e.right)) || (isNull(e.left) && isPrincipal(e.right));
  return tests ? e.op : undefined;
}

/** Does `cond` being `outcome` prove that somebody is signed in? */
function provesPresent(cond: ExprIR, outcome: boolean): boolean {
  if (cond.kind === "paren") return provesPresent(cond.inner, outcome);
  if (cond.kind === "unary" && cond.op === "!") return provesPresent(cond.operand, !outcome);
  const test = nullTest(cond);
  if (test) return (test === "!=") === outcome;
  if (cond.kind !== "binary" || cond.op !== (outcome ? "&&" : "||")) return false;
  return provesPresent(cond.left, outcome) || provesPresent(cond.right, outcome);
}

/** Every read of `currentUser` in `e` that nothing tested first.  `present` says
 *  a guard around `e` did. */
export function untestedPrincipalReads(e: ExprIR | undefined, present = false): ExprIR[] {
  const found: ExprIR[] = [];
  if (e) readExpr(e, present, found);
  return found;
}

function readExpr(e: ExprIR, present: boolean, found: ExprIR[]): void {
  if (present || nullTest(e)) return;
  if (e.kind === "ref" && e.refKind === "current-user") {
    found.push(e);
    return;
  }
  if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
    readExpr(e.left, false, found);
    readExpr(e.right, provesPresent(e.left, e.op === "&&"), found);
    return;
  }
  if (e.kind === "ternary") {
    readExpr(e.cond, false, found);
    readExpr(e.then, provesPresent(e.cond, true), found);
    readExpr(e.otherwise, provesPresent(e.cond, false), found);
    return;
  }
  if (e.kind === "match" && !e.subject) {
    // The arms are tried in order, so each one knows the earlier ones failed.
    let known = false;
    for (const arm of e.arms) {
      readExpr(arm.cond, known, found);
      readExpr(arm.value, known || provesPresent(arm.cond, true), found);
      known = known || provesPresent(arm.cond, false);
    }
    for (const arm of e.variantArms) readExpr(arm.value, known, found);
    if (e.otherwise) readExpr(e.otherwise, known, found);
    return;
  }
  walkExprChildren(e, {
    expr: (c) => readExpr(c, false, found),
    stmt: (s) => readStmt(s, false, found),
  });
}

function readStmt(s: StmtIR, present: boolean, found: ExprIR[]): void {
  if (present) return;
  if (s.kind === "if") {
    readExpr(s.cond, false, found);
    for (const t of s.thenBody) readStmt(t, provesPresent(s.cond, true), found);
    for (const t of s.elseBody ?? []) readStmt(t, provesPresent(s.cond, false), found);
    return;
  }
  walkStmtChildren(
    s,
    (c) => readExpr(c, false, found),
    (t) => readStmt(t, false, found),
  );
}

/** {@link untestedPrincipalReads} for an action's statements. */
export function untestedPrincipalReadsInStmts(stmts: readonly StmtIR[]): ExprIR[] {
  const found: ExprIR[] = [];
  for (const s of stmts) readStmt(s, false, found);
  return found;
}

/** {@link untestedPrincipalReads} for one statement of a handler or workflow
 *  body, the statements nested in it excluded: `visitNested` gets each of those
 *  with what is known about the caller inside it. */
export function untestedPrincipalReadsInWorkflowStmt(
  s: WorkflowStmtIR,
  present: boolean,
  visitNested: (child: WorkflowStmtIR, present: boolean) => void,
): ExprIR[] {
  const found: ExprIR[] = [];
  if (s.kind === "if") {
    if (!present) readExpr(s.cond, false, found);
    for (const t of s.thenBody) visitNested(t, present || provesPresent(s.cond, true));
    for (const t of s.elseBody ?? []) visitNested(t, present || provesPresent(s.cond, false));
    return found;
  }
  walkWorkflowStmtChildren(s, {
    expr: (c) => {
      if (!present) readExpr(c, false, found);
    },
    workflowStmt: (c) => visitNested(c, present),
  });
  return found;
}

/** After `s` ran, is somebody known to be signed in? */
export function leavesPrincipalPresent(s: WorkflowStmtIR): boolean {
  return s.kind === "precondition" && provesPresent(s.expr, true);
}

/** Does the statement read `currentUser` at all, a null test included? */
export function namesPrincipal(s: WorkflowStmtIR): boolean {
  let hit = false;
  walkWorkflowStmtOwnExprsDeep(s, (e) => {
    if (e.kind === "ref" && e.refKind === "current-user") hit = true;
  });
  return hit;
}

/** May nobody be signed in when this handler body runs?  True for a body that
 *  tests `currentUser` before every read of it: such a body is written for both,
 *  and its `currentUser` is bound as the caller or null.  The key its calls are
 *  counted by is read ahead of the body, so no test in the body stands before it.  A body that reads it
 *  untested runs signed in only (`loom.currentuser-not-in-request-scope`). */
export function handlesVisitors(h: {
  readonly statements: readonly WorkflowStmtIR[];
  readonly returnValue?: ExprIR;
  readonly rateLimit?: { readonly key: ExprIR };
}): boolean {
  let names = exprNames(h.returnValue) || exprNames(h.rateLimit?.key);
  let untested = untestedPrincipalReads(h.rateLimit?.key).length > 0;
  const visit = (s: WorkflowStmtIR, present: boolean): void => {
    if (s.kind === "with-user") return;
    names ||= namesPrincipal(s);
    const own = untestedPrincipalReadsInWorkflowStmt(s, present, visit);
    untested ||= own.length > 0;
  };
  let present = false;
  for (const s of h.statements) {
    visit(s, present);
    present ||= leavesPrincipalPresent(s);
  }
  untested ||= untestedPrincipalReads(h.returnValue, present).length > 0;
  return names && !untested;
}

function exprNames(e: ExprIR | undefined): boolean {
  let hit = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "ref" && x.refKind === "current-user") hit = true;
  });
  return hit;
}
