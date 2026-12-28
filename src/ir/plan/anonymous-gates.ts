// The one spelling that opens a route or a page to a caller who is not signed in.
//
// A leaf: the frontends ask it of a page's gate, and they may not reach the
// build passes `entry-surface.ts` stands on.

import type { ExprIR } from "../types/loom-ir.js";

/** A route whose every gate is `requires true` answers an anonymous caller:
 *  it is the one spelling that opts a route out of sign-in on an
 *  `auth: required` deployable (row 353).  Such a caller has no principal and
 *  no tenant, so the route reads and writes no tenant-owned rows (row 430,
 *  `loom.requires-true-tenant-data`). */
export function admitsAnonymous(gates: readonly ExprIR[]): boolean {
  return (
    gates.length > 0 &&
    gates.every((g) => g.kind === "literal" && g.lit === "bool" && g.value === "true")
  );
}
