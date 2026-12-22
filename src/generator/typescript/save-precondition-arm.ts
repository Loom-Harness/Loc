// The `onError` arm answering a failed save-time precondition.
//
// A repository's guarded write raises `SavePreconditionError(<error>, …)` when
// its `UPDATE … WHERE` / `DELETE … WHERE` matched no row.  The declared error's
// problem document (status through the api's `httpStatus` map, stdlib
// `ConcurrencyConflict` defaulting to 409) is the shared
// `savePreconditionProblems`; the body is the same problem document a declared
// error variant answers with: its `type` URI, its title, and the catalog `code`.

import type { AggregateIR, BoundedContextIR } from "../../ir/types/loom-ir.js";
import { savePreconditionProblems } from "../_persistence/save-precondition-sql.js";
import { T } from "./ts-symbols.js";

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
  const problems = savePreconditionProblems(contexts);
  if (problems.length === 0) return [];
  const cases = problems.map((r) => {
    const body = `{ type: ${JSON.stringify(r.type)}, title: ${JSON.stringify(r.title)}, status: ${r.status}, detail: ${JSON.stringify(r.detail)}, instance: c.req.path, code: ${JSON.stringify(r.code)} }`;
    return `        case ${JSON.stringify(r.error)}: return c.json(${body}, ${r.status}, { "content-type": "application/problem+json" });`;
  });
  return [
    `    if (err instanceof ${T.SavePreconditionError}) {`,
    `      switch (err.error) {`,
    ...cases,
    `        default: break;`,
    `      }`,
    `    }`,
  ];
}
