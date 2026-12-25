// Where a payload-family record answers a slot of another one with the same
// fields (`isAssignable`'s structural fit).  A handler's result is the slot: the
// other slots a payload may type are port operations, which the frozen targets
// refuse as a whole.

import { bodyTypeOf } from "../../util/expr-body-type.js";
import type { BoundedContextIR, ExprIR, TypeIR } from "../types/loom-ir.js";

export interface StructuralCrossing {
  /** The record the value is declared as, and the one the slot names. */
  readonly from: string;
  readonly to: string;
  /** The handler whose result it answers. */
  readonly site: string;
}

const PAYLOAD_KINDS: ReadonlySet<string> = new Set([
  "payload",
  "command",
  "query",
  "response",
  "error",
]);

/** The record a type names, through `[]` and `?`. */
function recordName(t: TypeIR | undefined): string | undefined {
  if (t?.kind === "array") return recordName(t.element);
  if (t?.kind === "optional") return recordName(t.inner);
  return t?.kind === "entity" && PAYLOAD_KINDS.has(t.declKind) ? t.name : undefined;
}

/** The values an answer can be: each branch of a ternary or value `match`. */
function answers(e: ExprIR): ExprIR[] {
  if (e.kind === "paren") return answers(e.inner);
  if (e.kind === "ternary") return [...answers(e.then), ...answers(e.otherwise)];
  if (e.kind === "match")
    return [...e.arms.map((a) => a.value), ...(e.otherwise ? [e.otherwise] : [])].flatMap(answers);
  return [e];
}

export function structuralCrossings(ctx: BoundedContextIR): StructuralCrossing[] {
  const found: StructuralCrossing[] = [];
  const cross = (value: ExprIR, slot: TypeIR | undefined, site: string): void => {
    const from = recordName(bodyTypeOf(value));
    const to = recordName(slot);
    if (from && to && from !== to) found.push({ from, to, site });
  };
  for (const h of [...ctx.commandHandlers, ...ctx.queryHandlers]) {
    if (!h.returnValue) continue;
    for (const value of answers(h.returnValue)) cross(value, h.returnType, h.name);
  }
  return found;
}
