// A local that stands for another expression.
//
// A renderer that binds a value to a local puts a ref where the expression was.
// What is NAMED after the expression must not change with it: the catalog calls
// the hole of `{order.data.status}` or `{Api.count()}` after what the author
// wrote, and the page fills the hole under that name.  So the ref remembers its
// expression.  Kept beside the IR and not on it: only the renderer that made the
// ref, and the names derived while it renders, ever ask.

import type { ExprIR } from "../types/loom-ir.js";

const standsFor = new WeakMap<ExprIR, ExprIR>();

/** A ref to the local `name`, in the place of `original`. */
export function standIn(name: string, original: ExprIR): ExprIR {
  const ref: ExprIR = { kind: "ref", name, refKind: "lambda" };
  standsFor.set(ref, original);
  return ref;
}

/** What the author wrote where `e` stands. */
export function asWritten(e: ExprIR): ExprIR {
  return standsFor.get(e) ?? e;
}
