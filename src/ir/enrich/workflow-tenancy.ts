// Phase ⑥ workflow-tenancy fact — which workflows' instance rows belong to one
// org, and therefore carry it.
//
// An instance row is written when a trigger starts the workflow, and it is the
// starter's: a command `create` runs as a request, an event trigger runs in
// the frame of the event's org.  Either way the row carries that org
// (`tenant_id`, on the state table, or on every event of an `eventSourced`
// workflow's stream), and the instance reads apply the tenant floor over it.
// A row started by an org-less event stores none, so no org reads it.
//
// A workflow that only org-less events start (`eventOrg`) keeps shared data: its rows carry
// no tenant and read unscoped, as a fold over org-less events does
// (`fold-tenancy.ts`).

import { isStatelessWorkflow } from "../plan/workflow-stateless.js";
import type { EventIR, SystemIR, WorkflowIR } from "../types/loom-ir.js";
import { eventOrg } from "../util/tenant-stance.js";

/** True when `wf`'s instance rows carry an org under `sys`. */
export function workflowInstancesCarryTenant(
  wf: WorkflowIR,
  sys: Pick<SystemIR, "tenancy" | "subdomains">,
): boolean {
  if (!sys.tenancy || isStatelessWorkflow(wf)) return false;
  if (wf.creates.some((c) => c.triggerKind === "command")) return true;
  const declared = new Map<string, EventIR>();
  for (const sd of sys.subdomains)
    for (const ctx of sd.contexts)
      for (const ev of ctx.events) if (!declared.has(ev.name)) declared.set(ev.name, ev);
  const triggers = [
    ...wf.creates.flatMap((c) => (c.eventRef !== undefined ? [c.eventRef] : [])),
    ...wf.subscriptions.map((o) => o.event),
  ];
  // An event no context declares counts as carrying an org: fail-closed.
  return triggers.some((name) => {
    const ev = declared.get(name);
    return !ev || eventOrg(sys, ev) === "org";
  });
}
