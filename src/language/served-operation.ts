// Who may call an aggregate operation, create or destroy: the one decision behind
// the three levels.
//
//   operation          a request (the api serves it) and every body
//   internal           every body, never a request
//   private            the bodies of its own aggregate (an operation only)
//
// `has handlers` writes a command and its handler for every one of the first two
// (`takesCommand`), so a listener can send it.  `has routes`, the scaffolded
// pages and the page checks ask `isServedOperation`; lowering stamps
// `operationVisibility` on the IR, where the served ones are
// `visibility === "public"`.  A rule about what a caller learns or sends asks
// `visibility !== "private"`: a routed handler may call an internal operation and
// answer with its result or its refusal.  `test/system/served-operation-census.test.ts`
// keeps a reader from deciding it again, and
// `src/ir/plan/internal-command.ts` answers the same question on the lowered
// model (`test/ir/plan/internal-command.test.ts` holds the two together).

import type { Aggregate, Create, Destroy, Operation } from "./generated/ast.js";
import { isCreate } from "./generated/ast.js";

/** A member of an aggregate that changes it. */
type Action = Pick<Operation | Create | Destroy, "private" | "internal">;

export type OperationVisibility = "public" | "internal" | "private";

export function operationVisibility(op: Action): OperationVisibility {
  if (op.private) return "private";
  return op.internal ? "internal" : "public";
}

/** Whether the api may serve `op`: a route, a page or a client can reach it. */
export function isServedOperation(op: Action): boolean {
  return operationVisibility(op) === "public";
}

/** Whether `has handlers` writes a command for `op`: any body may send it. */
export function takesCommand(op: Action): boolean {
  return operationVisibility(op) !== "private";
}

/** The create `POST /<aggs>` serves: the canonical (unnamed) `create`, or an
 *  event-sourced aggregate's first (the backends' `emitsRestCreate`). */
export function restCreate(agg: Aggregate): Create | undefined {
  const creates = agg.members.filter(isCreate);
  return creates.find((c) => !c.name) ?? (agg.persistedAs === "eventLog" ? creates[0] : undefined);
}

/** The name the REST create is known by in the operationId (`create`, or an
 *  event-sourced aggregate's named factory). */
export function restCreateOpName(agg: Aggregate): string {
  return restCreate(agg)?.name ?? "create";
}
