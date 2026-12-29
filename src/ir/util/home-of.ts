// Which context a reference names (`FromContext`).  The enrichment pass and the
// plan both ask it; the declaration itself is found in
// `src/ir/plan/declaration-home.ts`.

import type { BoundedContextIR, FromContext } from "../types/loom-ir.js";

/** The context `ref`, written in `from`, names: `from` itself unless the
 *  reference carries another.  Undefined when that one is not in `contexts`. */
export function homeOf<C extends Pick<BoundedContextIR, "name">>(
  ref: FromContext,
  from: C,
  contexts: readonly C[],
): C | undefined {
  if (ref.context === undefined || ref.context === from.name) return from;
  return contexts.find((c) => c.name === ref.context);
}
