// The `onError` arm answering a failed save-time precondition.
//
// A repository's guarded write raises `SavePreconditionError(<error>, …)` when
// its `UPDATE … WHERE` / `DELETE … WHERE` matched no row.  The declared error's
// status resolves through the api's `httpStatus` map at generation time (stdlib
// `ConcurrencyConflict` defaults to 409), and the body is the same problem document a
// declared error variant answers with: its `type` URI, its title, and the
// catalog `code`.

import { hasSavePreconditions } from "../../ir/plan/save-preconditions.js";
import type { AggregateIR, BoundedContextIR } from "../../ir/types/loom-ir.js";
import { errorVariantCode, errorVariantResponse } from "../../ir/util/wire-policy.js";
import { savePreconditionErrors } from "./save-precondition-sql.js";

/** The `onError` lines answering every save-time precondition error of
 *  `aggregates`, or none when no aggregate declares one.  `c` is the handler's
 *  context. */
export function savePreconditionArmLines(
  contexts: readonly {
    name: BoundedContextIR["name"];
    errorStatusOverrides?: BoundedContextIR["errorStatusOverrides"];
    aggregates: readonly AggregateIR[];
  }[],
): string[] {
  const guarded = contexts.flatMap((ctx) =>
    ctx.aggregates.filter((a) => hasSavePreconditions(a)).map((agg) => ({ ctx, agg })),
  );
  if (guarded.length === 0) return [];
  const names = new Map<string, (typeof guarded)[number]["ctx"]>();
  for (const { ctx, agg } of guarded) {
    for (const name of [
      ...savePreconditionErrors(agg, "update"),
      ...savePreconditionErrors(agg, "delete"),
    ]) {
      if (!names.has(name)) names.set(name, ctx);
    }
  }
  const cases = [...names].map(([name, ctx]) => {
    const r = errorVariantResponse(name, ctx.errorStatusOverrides);
    const body = `{ type: ${JSON.stringify(r.type)}, title: ${JSON.stringify(r.title)}, status: ${r.status}, detail: ${JSON.stringify(r.detail)}, instance: c.req.path, code: ${JSON.stringify(errorVariantCode(ctx.name, name))} }`;
    return `        case ${JSON.stringify(name)}: return c.json(${body}, ${r.status}, { "content-type": "application/problem+json" });`;
  });
  return [
    `    if (err instanceof SavePreconditionError) {`,
    `      switch (err.error) {`,
    ...cases,
    `        default: break;`,
    `      }`,
    `    }`,
  ];
}
