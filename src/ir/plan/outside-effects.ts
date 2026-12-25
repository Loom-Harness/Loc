// What a request's body may have done outside the database: sent a mail, changed a
// stored file, queued a job, called another service, run hand-written code.  No rollback
// undoes it, so the answer to a refused commit names it (`refused-commit.ts`).

import type { BoundedContextIR, ExprIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import type { CommandBusContext } from "./command-bus.js";
import { lookupOp } from "./operation-lookup.js";
import { outsideCallClass } from "./ports.js";
import { sentHandler } from "./route-handler.js";

/** What an effect did, in the words of the answer. */
const DID = {
  mailer: "a mail was sent",
  objectStore: "a stored file was changed",
  queue: "a job was queued",
  service: "another service was called",
  extern: "hand-written code ran",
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

/** What `body` may have done outside the database by the time its commit is
 *  refused, itself or in a handler it sends to (resolved among `contexts`), each
 *  once in source order. */
export function outsideEffects(
  body: EffectBody,
  contexts: readonly (CommandBusContext & Pick<BoundedContextIR, "aggregates">)[],
  seen: ReadonlySet<string> = new Set(),
): string[] {
  if (body.extern) return [DID.extern];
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
      for (const effect of outsideEffects(routed.handler, contexts, new Set([...seen, key])))
        found.add(effect);
    });
  }
  walkExprDeep(body.returnValue, visit);
  return [...found];
}
