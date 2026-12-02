// The still-referenced delete at the request door (`src/ir/plan/referenced-delete.ts`).
//
// A delete of a row another row still names fails on its `ON DELETE RESTRICT`
// foreign key.  drizzle-orm wraps the driver error, so the SQLSTATE rides
// `err.cause.code` as well as `err.code`; the test reads both.  The derived
// destroy route answers the refusal in place; a command handler's
// `Repo.remove(o)` runs in a dispatch with no response at hand, so it raises
// `ReferencedInUseError` and the router's error ladder answers it.

import { PG_REFERENCED_IN_USE_SQLSTATES } from "../../../generator/_persistence/pg-sqlstate.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { T } from "../../../generator/typescript/ts-symbols.js";

/** The runtime test that `err` is a still-referenced delete's violation. */
export function referencedDeleteTest(err: string): string {
  const codes = `[${PG_REFERENCED_IN_USE_SQLSTATES.map((c) => JSON.stringify(c)).join(", ")}]`;
  return `${err} && typeof ${err} === "object" && ${codes}.includes(((${err} as { code?: string }).code ?? (${err} as { cause?: { code?: string } }).cause?.code) as string)`;
}

/** `target`, with each `Repo.remove(o)` raising `ReferencedInUseError` when
 *  the row is still referenced. */
export function answersReferencedDelete<Tg extends WorkflowStmtTarget>(target: Tg): Tg {
  return {
    ...target,
    repoDelete: (st, indent) => [
      `${indent}try {`,
      ...target.repoDelete(st, `${indent}  `),
      `${indent}} catch (err) {`,
      `${indent}  if (${referencedDeleteTest("err")}) throw new ${T.ReferencedInUseError}(${JSON.stringify(st.aggName)});`,
      `${indent}  throw err;`,
      `${indent}}`,
    ],
  };
}
