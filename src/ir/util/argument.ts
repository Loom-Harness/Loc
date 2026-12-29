// An argument in the place of the parameter it is given for, where a gate is read outside
// the operation that has it.

import { bodyTypeOf } from "../../util/expr-body-type.js";
import type { ExprIR, TypeIR } from "../types/loom-ir.js";

const present = (t: TypeIR): TypeIR => (t.kind === "optional" ? t.inner : t);

/** `value` as the called body sees it: a value of the parameter's type `type`.  A call converts
 *  what it is given (`int` for a `long`), and has no literal type; the slot written here
 *  (`paren.typed`) gets the same conversion (`src/ir/plan/long-widening.ts`).  A read that has
 *  the type already is left as it is, so that a null test around it still narrows it. */
export function asArgument(value: ExprIR, type: TypeIR): ExprIR {
  if (value.kind === "literal" && value.lit === "null") return value;
  const read =
    value.kind === "member" ||
    value.kind === "id" ||
    (value.kind === "ref" && value.refKind !== "enum-value");
  if (read) {
    const [has, wants] = [bodyTypeOf(value), present(type)];
    const from = has && present(has);
    if (wants.kind !== "primitive" || (from?.kind === "primitive" && from.name === wants.name))
      return value;
  }
  return { kind: "paren", inner: value, typed: type };
}
