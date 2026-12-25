// Which aggregates the declared scopes ask about.  It lives in `util/` because
// the conformance sweep reads it and may not import `../plan/`
// (`test/conformance/sweep.test.ts`); it answers with names, so no stored
// filter leaves `ir/`.

import type { BoundedContextIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { walkExprDeep } from "./walk.js";

/** The aggregates a row filter or a row rule of `contexts` asks about through
 *  `exists`: their rows decide whose rows a caller has. */
export function aggregatesAskedByScopes(contexts: readonly BoundedContextIR[]): Set<string> {
  const asked = new Set<string>();
  for (const c of contexts) {
    const scopes = [
      ...c.aggregates.flatMap((a) => loweredAggregate(a).contextFilters ?? []),
      ...c.policyRowRules.map((r) => r.where),
      ...[...c.policyReadLevels, ...c.policyWriteLevels].map((l) => l.where),
    ];
    for (const s of scopes)
      walkExprDeep(s, (e) => {
        if (e.kind === "exists") asked.add(e.aggregate);
      });
  }
  return asked;
}
