// Which aggregates the declared scopes ask about.  It lives in `util/` because
// the conformance sweep reads it and may not import `../plan/`
// (`test/conformance/sweep.test.ts`); it answers with keys (`quantifiedKey`), so no
// stored filter leaves `ir/`.
//
// It reads the model's declarations and asks no plan function: each
// aggregate's row filters, and the `where` of the context's `policy` row rules,
// read levels and write levels.

import type { BoundedContextIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { quantifiedKey } from "./home-of.js";
import { walkExprDeep } from "./walk.js";

/** The aggregates a row filter or a row rule of `contexts` asks about through
 *  `exists`: their rows decide whose rows a caller has. */
export function aggregatesAskedByScopes(contexts: readonly BoundedContextIR[]): Set<string> {
  const asked = new Set<string>();
  for (const c of contexts) {
    const scopes = [
      ...c.aggregates.flatMap((a) => loweredAggregate(a).contextFilters),
      ...c.policyRowRules.map((r) => r.where),
      ...[...c.policyReadLevels, ...c.policyWriteLevels].map((l) => l.where),
    ];
    for (const s of scopes)
      walkExprDeep(s, (e) => {
        if (e.kind === "exists") asked.add(quantifiedKey(e, c.name));
      });
  }
  return asked;
}
