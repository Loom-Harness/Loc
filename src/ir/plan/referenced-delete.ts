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
// or a hand-written one).  A route whose body `send`s to such a handler — a
// workflow's command route, another handler's — reaches the same delete.
// Every one of them answers the refusal from here, so a model served through
// handlers or workflows refuses the delete exactly as one served through
// derived routes.  The app-wide arm that answers a foreign-key violation as
// a dangling reference is the WRITE half of the same constraint, and a delete
// never reaches it.
//
// `test/system/referenced-delete-census.test.ts` keeps the reference
// backend's emitters from spelling the refusal on their own.

import type { BoundedContextIR, WorkflowIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { wireCode, wireSentenceFor, wireStatus, wireTitle } from "../util/wire-policy.js";
import type { CommandBusContext } from "./command-bus.js";
import { sentHandler } from "./route-handler.js";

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
 *  anywhere in the body), in source order, each once. */
export function handlerDeletes(statements: readonly WorkflowStmtIR[]): string[] {
  const out: string[] = [];
  for (const root of statements) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind === "repo-delete" && !out.includes(st.aggName)) out.push(st.aggName);
    });
  }
  return out;
}

/** True when a request body can raise the still-referenced refusal: it
 *  deletes a row itself, or `send`s a record whose handler (resolved among
 *  `contexts`) does, directly or through its own sends.  A route whose body
 *  reaches a delete answers the refusal and declares its status. */
export function bodyReachesDelete(
  statements: readonly WorkflowStmtIR[],
  contexts: readonly CommandBusContext[],
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (handlerDeletes(statements).length > 0) return true;
  let reached = false;
  for (const root of statements) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (reached || st.kind !== "send") return;
      const key = `${st.context}.${st.record}`;
      if (seen.has(key)) return;
      // The record's declaring context when it is among `contexts`; else a
      // merged context (a deployable's union) that hosts the handler.
      const named = contexts.find((c) => c.name === st.context);
      const routed = (named ? [named] : contexts)
        .map((c) => sentHandler(c, st.record))
        .find((r) => r !== undefined);
      if (routed?.kind !== "command" || routed.handler.extern) return;
      reached = bodyReachesDelete(routed.handler.statements, contexts, new Set([...seen, key]));
    });
  }
  return reached;
}

/** True when some command handler of `contexts` reaches a delete, so the
 *  router serving it (and the domain errors module) needs the refusal.  An
 *  `extern` handler's body is hand-written and outside the decision. */
export function handlersDeleteRows(contexts: readonly CommandBusContext[]): boolean {
  return contexts.some((c) =>
    (c.commandHandlers ?? []).some((h) => !h.extern && bodyReachesDelete(h.statements, contexts)),
  );
}

/** True when a command-triggered create of `wf` reaches a delete through its
 *  sends, so the workflow's route answers and declares the refusal.  An
 *  event-triggered create runs in-process, behind no request. */
export function workflowReachesDelete(
  wf: Pick<WorkflowIR, "creates">,
  contexts: readonly CommandBusContext[],
): boolean {
  return wf.creates.some(
    (c) => c.triggerKind === "command" && bodyReachesDelete(c.statements, contexts),
  );
}

/** True when some workflow of `contexts` reaches a delete, so the workflow
 *  router needs the refusal's arm. */
export function workflowsReachDelete(contexts: readonly CommandBusContext[]): boolean {
  return contexts.some((c) =>
    (c.workflows ?? []).some((wf) => workflowReachesDelete(wf, contexts)),
  );
}
