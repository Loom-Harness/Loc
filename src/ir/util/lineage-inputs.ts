// The inputs the lineage of a `provenanced` write lists: the values its
// assigned expression names, each recorded before the write runs.
//
// One selection for the emitters, which record the values, and for the check
// that no reader of the field is shown a value hidden from them.

import type { ExprIR } from "../types/loom-ir.js";
import { walkExprChildren } from "./walk.js";

/** The recorded inputs of `e`, in the order the lineage lists them: every field,
 *  parameter and `let` it names, and every member access.  An input is recorded
 *  as it is, so a list or a part stands there with all its fields. */
export function lineageInputs(e: ExprIR): ExprIR[] {
  const out: ExprIR[] = [];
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
  return out;
}
