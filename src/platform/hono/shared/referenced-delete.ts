// The still-referenced delete at the request door (`src/ir/plan/referenced-delete.ts`).
//
// A delete of a row another row still names fails on its `ON DELETE RESTRICT`
// foreign key.  drizzle-orm wraps the driver error, so the SQLSTATE rides
// `err.cause.code` as well as `err.code`; the test reads both.  The derived
// destroy route answers the refusal in place; a command handler's
// `Repo.remove(o)` runs in a dispatch with no response at hand, so it raises
// `ReferencedInUseError`, and every router whose routes can reach that
// dispatch (the api's explicit routes, a workflow's command route sending to
// the handler) answers it through `referencedDeleteArmLines`.

import { renderHonoLogCall } from "../../../generator/_obs/render-hono.js";
import { PG_REFERENCED_IN_USE_SQLSTATES } from "../../../generator/_persistence/pg-sqlstate.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import type { ReferencedDeleteAnswer } from "../../../ir/plan/referenced-delete.js";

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

/** A router's `onError` arm answering `ReferencedInUseError` with the plan's
 *  refusal, through the router's `problem(status, title, detail, code)`.
 *  `named` is the log line's `aggregate: …, ` prefix, empty when the router
 *  serves several aggregates. */
export function referencedDeleteArmLines(answer: ReferencedDeleteAnswer, named = ""): string[] {
  return [
    `    if (err instanceof ${T.ReferencedInUseError}) {`,
    `      ${renderHonoLogCall("disallowed", `${named}message: err.message, status: ${answer.status}`)}`,
    `      ${T.recordDomainFault}("disallowed");`,
    `      return problem(${answer.status}, ${JSON.stringify(answer.title)}, err.message, ${JSON.stringify(answer.code)});`,
    `    }`,
  ];
}
