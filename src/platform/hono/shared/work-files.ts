// The files a project needs once a body of it runs on a `work`: the kit's store and
// `work`, where its events go, and the entry of a reaction.

import { kitFile } from "../../../generator/_kit/kit.js";
import { authFile, NODE_FILES } from "../../../generator/typescript/layout.js";
import { renderAnonymousCallers } from "./auth-callers.js";
import { renderDelivery, renderReactions } from "./delivery.js";

export interface WorkPlan {
  /** The deployable has a sign-in, so a body may run for a caller. */
  readonly signIn: boolean;
  /** An event starts a body. */
  readonly reacts: boolean;
  /** It keeps state in several databases. */
  readonly several: boolean;
}

/** With a sign-in the caller module is the auth emitter's (`emitAuthFiles`, `callers`). */
export function emitWorkFiles(out: Map<string, string>, plan: WorkPlan): void {
  for (const file of [NODE_FILES.store, NODE_FILES.work] as const)
    if (!out.has(file)) out.set(file, kitFile("node", file));
  out.set(NODE_FILES.delivery, renderDelivery(plan));
  if (plan.reacts) out.set(NODE_FILES.reactions, renderReactions(plan));
  if (!plan.signIn) out.set(authFile("callers"), renderAnonymousCallers());
}
