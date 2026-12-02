// The still-referenced delete at the request door.
//
// A cross-aggregate `X id` column is a foreign key emitted `ON DELETE RESTRICT`
// (`src/system/migrations-builder.ts`), so deleting a row another row still
// names fails at the database.  A request that asked for that delete is
// refused as `ReferencedInUse` — 409 by default, remappable through
// `httpStatus` — saying "<Agg> is still referenced and cannot be deleted.".
//
// Two request doors delete a row: the derived destroy route
// (`DELETE /<aggs>/{id}` of `api … from …`) and a command handler whose body
// runs `Repo.remove(o)` (the scaffolded destroy handler of `scaffoldHandlers`,
// or a hand-written one).  Both answer the refusal from here, so a model
// served through handlers refuses the delete exactly as one served through
// derived routes.  The app-wide arm that answers a foreign-key violation as
// a dangling reference is the WRITE half of the same constraint, and a delete
// never reaches it.
//
// `test/system/referenced-delete-census.test.ts` keeps the reference
// backend's emitters from spelling the refusal on their own.

import type { BoundedContextIR, CommandHandlerIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { wireCode, wireSentenceFor, wireStatus, wireTitle } from "../util/wire-policy.js";

/** The refusal a still-referenced delete answers at the request door. */
export interface ReferencedDeleteAnswer {
  /** The resolved `ReferencedInUse` status (409 unless `httpStatus` remaps it). */
  readonly status: number;
  readonly title: string;
  /** The problem `code` a client localizes the refusal by. */
  readonly code: string;
  /** The problem `detail` for the deleted aggregate. */
  detail(aggregate: string): string;
}

/** The refusal, resolved through `ctx`'s `httpStatus` fold (the defaults
 *  without one). */
export function referencedDeleteAnswer(
  ctx?: Pick<BoundedContextIR, "structuralErrorStatuses">,
): ReferencedDeleteAnswer {
  return {
    status: wireStatus("referenced-in-use", ctx?.structuralErrorStatuses),
    title: wireTitle("referenced-in-use", ctx?.structuralErrorStatuses),
    code: wireCode("referenced-in-use"),
    detail: (aggregate) => wireSentenceFor("referenced-in-use", aggregate),
  };
}

/** The aggregates whose rows a handler body deletes (`Repo.remove(o)`,
 *  anywhere in the body), in source order, each once.  A non-empty answer
 *  means the handler's route answers the still-referenced refusal. */
export function handlerDeletes(statements: readonly WorkflowStmtIR[]): string[] {
  const out: string[] = [];
  for (const root of statements) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind === "repo-delete" && !out.includes(st.aggName)) out.push(st.aggName);
    });
  }
  return out;
}

/** True when some command handler of `contexts` deletes a row, so the router
 *  serving it needs the still-referenced arm.  An `extern` handler's body is
 *  hand-written and outside the decision. */
export function handlersDeleteRows(
  contexts: readonly { commandHandlers?: readonly CommandHandlerIR[] }[],
): boolean {
  return contexts.some((c) =>
    (c.commandHandlers ?? []).some((h) => !h.extern && handlerDeletes(h.statements).length > 0),
  );
}
