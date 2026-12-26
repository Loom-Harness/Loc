// `<list parameter>.contains(<column>)` — membership of a row's column in a
// list the caller passes (`criterion Picked(ids: Order id[]) of Order =
// ids.contains(this.id)`).  The database decides it as `<column> IN (…)`, with
// the list bound as values; an empty list matches no row, as in memory.
//
// The mirror of a reference-collection membership (`this.<refs>.contains(x)`),
// whose receiver is a column.  One definition, read by the queryability gate,
// both node query renderers and the frozen-target refusal.

import type { ExprIR } from "../types/loom-ir.js";
import { walkExprDeep } from "./walk.js";

export interface ListMembership {
  /** The list: a parameter or a local binding. */
  readonly list: Extract<ExprIR, { kind: "ref" }>;
  /** What is looked for in it. */
  readonly value: ExprIR;
}

const unwrapped = (e: ExprIR): ExprIR => (e.kind === "paren" ? unwrapped(e.inner) : e);

/** The list membership `e` is, or null.  Whether `value` is a column is the
 *  queryability gate's question. */
export function listMembership(e: ExprIR): ListMembership | null {
  const inner = unwrapped(e);
  if (inner.kind !== "method-call" || inner.member !== "contains" || inner.args.length !== 1)
    return null;
  if (!inner.isCollectionOp || inner.receiverType.kind !== "array") return null;
  const list = unwrapped(inner.receiver);
  if (list.kind !== "ref" || (list.refKind !== "param" && list.refKind !== "let")) return null;
  return { list, value: inner.args[0]! };
}

/** Does the condition `e` test membership in a list parameter anywhere? */
export function hasListMembership(e: ExprIR): boolean {
  let found = false;
  walkExprDeep(e, (n) => {
    if (listMembership(n)) found = true;
  });
  return found;
}
