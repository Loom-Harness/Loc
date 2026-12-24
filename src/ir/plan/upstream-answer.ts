// Which bodies can answer `UPSTREAM_FAILED` (502): a port call that threw or
// timed out, or a mail the mailer refused or could not deliver.  The route's
// declared statuses, the error ladder's arm and the failure class all read this.

import type { BoundedContextIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtExprsDeep } from "../util/walk.js";
import { portCallOf } from "./ports.js";

/** Whether the body calls a port or sends a mail. */
export function bodyCallsUpstream(statements: readonly WorkflowStmtIR[]): boolean {
  let calls = false;
  for (const s of statements) {
    walkWorkflowStmtExprsDeep(s, (e) => {
      const mails =
        e.kind === "call" &&
        e.callKind === "resource-op" &&
        e.resourceOp?.resourceKind === "mailer";
      if (mails || portCallOf(e) !== undefined) calls = true;
    });
  }
  return calls;
}

/** Whether a request served from these contexts can answer the 502.  A declared
 *  port counts without a call: a hand-written body calls it unseen. */
export function contextsCallUpstream(contexts: readonly BoundedContextIR[]): boolean {
  return contexts.some(
    (c) =>
      (c.ports?.length ?? 0) > 0 ||
      [...c.workflows, ...(c.commandHandlers ?? []), ...(c.queryHandlers ?? [])].some((b) =>
        bodyCallsUpstream(b.statements),
      ),
  );
}
