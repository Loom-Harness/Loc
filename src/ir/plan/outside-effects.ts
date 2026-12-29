// What a request's body may have done outside its transaction: sent a mail, changed a
// stored file, queued a job, called another service, run hand-written code, committed in
// another database.  No rollback undoes it, so the answer to a refused commit names it (`refused-commit.ts`).

import type { BoundedContextIR, ExprIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import type { CommandBusContext } from "./command-bus.js";
import { lookupOp } from "./operation-lookup.js";
import { outsideCallClass } from "./ports.js";
import { sentHandler } from "./route-handler.js";
import type { SendIR } from "./workflow-sends.js";

/** What an effect did, in the words of the answer. */
const DID = {
  mailer: "a mail was sent",
  objectStore: "a stored file was changed",
  queue: "a job was queued",
  service: "another service was called",
  extern: "hand-written code ran",
  database: "a change in another database was stored",
} as const;

function did(e: ExprIR): string | undefined {
  const call = outsideCallClass(e);
  if (call?.kind !== "effect") return undefined;
  const kind =
    e.kind === "call" && e.callKind === "resource-op" ? e.resourceOp?.resourceKind : undefined;
  return kind !== undefined && kind in DID ? DID[kind as keyof typeof DID] : DID.service;
}

/** A body a request runs. */
export interface EffectBody {
  readonly statements: readonly WorkflowStmtIR[];
  /** The value it returns, which is evaluated inside the same transaction. */
  readonly returnValue?: ExprIR;
  readonly extern?: boolean;
}

/** Where a body runs. */
export interface EffectScope {
  /** The contexts its sends are resolved among. */
  readonly contexts: readonly (CommandBusContext & Pick<BoundedContextIR, "aggregates">)[];
  /** The send of a command that commits in another database by itself
   *  (`sendDelivery` → `own-database`). */
  readonly commitsApart: (send: SendIR) => boolean;
}

/** What `body` may have done outside its transaction by the time that one is
 *  refused, itself or in a handler it sends to, each once in source order. */
export function outsideEffects(
  body: EffectBody,
  scope: EffectScope,
  seen: ReadonlySet<string> = new Set(),
): string[] {
  if (body.extern) return [DID.extern];
  const { contexts } = scope;
  const found = new Set<string>();
  const visit = (e: ExprIR): void => {
    const effect = did(e);
    if (effect !== undefined) found.add(effect);
  };
  for (const root of body.statements) {
    walkWorkflowStmtExprsDeep(root, visit);
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind === "op-call" && contexts.some((c) => lookupOp(c, st.aggName, st.op)?.extern))
        found.add(DID.extern);
      if (st.kind !== "send") return;
      const key = `${st.context}.${st.record}`;
      if (seen.has(key)) return;
      const named = contexts.find((c) => c.name === st.context);
      const routed = (named ? [named] : contexts)
        .map((c) => sentHandler(c, st.record))
        .find((r) => r !== undefined);
      if (routed?.kind !== "command") return;
      if (scope.commitsApart(st)) found.add(DID.database);
      for (const effect of outsideEffects(routed.handler, scope, new Set([...seen, key])))
        found.add(effect);
    });
  }
  walkExprDeep(body.returnValue, visit);
  return [...found];
}

/** Whether `body` calls something outside the system, itself or in a handler it sends to.
 *  A hand-written query may: nothing says what it waits for.  A hand-written command keeps
 *  its transaction, like every command (D-REQUEST-TX).
 *  A query, and a workflow start that does not hold its transaction from its first read,
 *  then run in no transaction of the request: a database connection would wait for that
 *  call.  Each of their store calls is a short transaction, so two of them may see
 *  different states. */
export function callsOutside(
  body: EffectBody,
  contexts: EffectScope["contexts"],
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (body.extern) return true;
  let found = false;
  const visit = (e: ExprIR): void => {
    found ||= outsideCallClass(e) !== undefined;
  };
  for (const root of body.statements) {
    walkWorkflowStmtExprsDeep(root, visit);
    walkWorkflowStmtsDeep(root, (st) => {
      const key = st.kind === "send" ? `${st.context}.${st.record}` : undefined;
      if (found || st.kind !== "send" || key === undefined || seen.has(key)) return;
      const named = contexts.find((c) => c.name === st.context);
      for (const c of named ? [named] : contexts) {
        const sent = sentHandler(c, st.record);
        if (sent !== undefined)
          found ||= sent.handler.extern
            ? sent.kind === "query"
            : callsOutside(sent.handler, contexts, new Set([...seen, key]));
      }
    });
  }
  walkExprDeep(body.returnValue, visit);
  return found;
}
