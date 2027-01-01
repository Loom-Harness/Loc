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
  /** Some context has `rowSecurity: on`. */
  readonly rowsSecured: boolean;
}

/** `platform/work.ts`.  Under row-level security it makes each statement run as its
 *  work's caller (`platform/row-seat.ts`). */
export function emitWorkModule(out: Map<string, string>, rowsSecured: boolean): void {
  out.set(NODE_FILES.work, kitFile("node", NODE_FILES.work, rowsSecured ? ["row-security"] : []));
  if (rowsSecured) out.set(NODE_FILES.rowSeat, kitFile("node", NODE_FILES.rowSeat));
}

/** With a sign-in the caller module is the auth emitter's (`emitAuthFiles`, `callers`). */
export function emitWorkFiles(out: Map<string, string>, plan: WorkPlan): void {
  if (!out.has(NODE_FILES.store)) out.set(NODE_FILES.store, kitFile("node", NODE_FILES.store));
  if (!out.has(NODE_FILES.work)) emitWorkModule(out, plan.rowsSecured);
  out.set(NODE_FILES.delivery, renderDelivery(plan));
  if (plan.reacts) out.set(NODE_FILES.reactions, renderReactions(plan));
  if (!plan.signIn) out.set(authFile("callers"), renderAnonymousCallers());
}
