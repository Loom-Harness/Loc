// The `DomainExceptionFilter` arm answering a failed save-time precondition.
//
// A repository's guarded write raises `SavePreconditionException(<error>, …)`
// when its `UPDATE … WHERE` / `DELETE … WHERE` matched no row.  The declared
// error's status resolves through the api's `httpStatus` map at generation time
// (stdlib `ConcurrencyConflict` defaults to 409), and the body is the problem document a
// declared error variant answers with: its `type` URI, its title and the catalog
// `code`.

import { hasSavePreconditions } from "../../ir/plan/save-preconditions.js";
import type { AggregateIR, BoundedContextIR } from "../../ir/types/loom-ir.js";
import { errorVariantCode, errorVariantResponse } from "../../ir/util/wire-policy.js";
import { savePreconditionErrors } from "./save-precondition-sql.js";

/** One declared error a save-time precondition answers, as its resolved
 *  problem document. */
export interface SavePreconditionProblem {
  error: string;
  status: number;
  type: string;
  title: string;
  detail: string;
  code: string;
}

/** The problem document of every save-time precondition error of `contexts`'
 *  aggregates, in first-declared order (an error name resolves through the
 *  first context declaring it). */
export function savePreconditionProblems(
  contexts: readonly {
    name: BoundedContextIR["name"];
    errorStatusOverrides?: BoundedContextIR["errorStatusOverrides"];
    aggregates: readonly AggregateIR[];
  }[],
): SavePreconditionProblem[] {
  const out = new Map<string, SavePreconditionProblem>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (!hasSavePreconditions(agg)) continue;
      for (const error of [
        ...savePreconditionErrors(agg, "update"),
        ...savePreconditionErrors(agg, "delete"),
      ]) {
        if (out.has(error)) continue;
        const r = errorVariantResponse(error, ctx.errorStatusOverrides);
        out.set(error, {
          error,
          status: r.status,
          type: r.type,
          title: r.title,
          detail: r.detail,
          code: errorVariantCode(ctx.name, error),
        });
      }
    }
  }
  return [...out.values()];
}
