// The inputs the lineage of a `provenanced` write lists: the values its
// assigned expression names, each recorded before the write runs, then the
// fields a `function` it calls reads by itself.
//
// One selection for the emitters, which record the values, and for the check
// that no reader of the field is shown a value hidden from them.

import type { ExprIR, FunctionIR, StmtIR } from "../types/loom-ir.js";
import { walkExprChildren, walkStmtChildren } from "./walk.js";

/** The recorded inputs of `e`, in the order the lineage lists them: every field,
 *  parameter and `let` it names, and every member access.  An input is recorded
 *  as it is, so a list or a part stands there with all its fields.  After them
 *  come the fields of the row that a function of the writing entity
 *  (`functionOf`) reads when `e` calls it, each once. */
export function lineageInputs(
  e: ExprIR,
  functionOf: (name: string) => FunctionIR | undefined = () => undefined,
): ExprIR[] {
  const out: ExprIR[] = [];
  const called: FunctionIR[] = [];
  const call = (name: string): void => {
    const fn = functionOf(name);
    if (fn && !called.includes(fn)) called.push(fn);
  };
  const visit = (x: ExprIR): void => {
    switch (x.kind) {
      case "ref":
        if (x.refKind === "this-prop" || x.refKind === "param" || x.refKind === "let") out.push(x);
        return;
      // Recorded whole (`line.price`), never descended into.
      case "member":
        out.push(x);
        return;
      // A slot that introduces a binding is not descended into: the record is
      // taken before the write, where that name does not exist.  So
      // `lines.sum(l => l.price)` records `lines`, and `variantArms[].binding`
      // records nothing.
      case "lambda":
        return;
      case "match":
        if (x.subject) visit(x.subject);
        for (const arm of x.arms) {
          visit(arm.cond);
          visit(arm.value);
        }
        if (x.otherwise) visit(x.otherwise);
        return;
      default:
        walkExprChildren(x, { expr: visit });
    }
  };
  visit(e);
  // What a called function reads of the row.  Its own parameters and `let`s
  // do not exist where the record is taken, so only paths off the row count.
  const listed = new Set(out.map(rowPath));
  const read = (x: ExprIR): void => {
    const path = rowPath(x);
    if (path !== undefined) {
      if (!listed.has(path)) out.push(x);
      listed.add(path);
      return;
    }
    calls(x, call);
    walkExprChildren(x, { expr: read, stmt });
  };
  const stmt = (s: StmtIR): void => walkStmtChildren(s, read, stmt);
  calls(e, call, true);
  // `called` grows while it is read, so a function reached through another is
  // followed, and each once.
  for (const fn of called) {
    if ("expr" in fn.body) read(fn.body.expr);
    else for (const s of fn.body.stmts) stmt(s);
  }
  return out;
}

/** Tell `call` of the function `x` calls on its own entity; `deep`, of every one
 *  anywhere in `x`. */
function calls(x: ExprIR, call: (name: string) => void, deep = false): void {
  if (x.kind === "call" && x.callKind === "function") call(x.name);
  if (x.kind === "method-call" && x.receiver.kind === "this") call(x.member);
  if (deep) walkExprChildren(x, { expr: (c) => calls(c, call, true) });
}

/** The dotted path of `x` when it reads a field of the row: `price`,
 *  `this.price`, `line.price`. */
function rowPath(x: ExprIR): string | undefined {
  if (x.kind === "ref") return x.refKind === "this-prop" ? x.name : undefined;
  if (x.kind !== "member") return undefined;
  if (x.receiver.kind === "this") return x.member;
  const receiver = rowPath(x.receiver);
  return receiver === undefined ? undefined : `${receiver}.${x.member}`;
}
