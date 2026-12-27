// Who may call an aggregate operation: the one decision behind the three levels.
//
//   operation          a request (the api serves it) and every body
//   internal           every body, never a request
//   private            the bodies of its own aggregate
//
// `has handlers` writes a command and its handler for every one of the first two
// (`takesCommand`), so a listener can send it.  `has routes`, the scaffolded
// pages and the page checks ask `isServedOperation`; lowering stamps `operationVisibility` on the IR, where the served ones are
// `visibility === "public"`.  `test/system/served-operation-census.test.ts`
// keeps a reader from deciding it again, and
// `src/ir/plan/internal-command.ts` answers the same question on the lowered
// model (`test/ir/plan/internal-command.test.ts` holds the two together).

import type { Operation } from "./generated/ast.js";

export type OperationVisibility = "public" | "internal" | "private";

export function operationVisibility(
  op: Pick<Operation, "private" | "internal">,
): OperationVisibility {
  if (op.private) return "private";
  return op.internal ? "internal" : "public";
}

/** Whether the api may serve `op`: a route, a page or a client can reach it. */
export function isServedOperation(op: Pick<Operation, "private" | "internal">): boolean {
  return operationVisibility(op) === "public";
}

/** Whether `has handlers` writes a command for `op`: any body may send it. */
export function takesCommand(op: Pick<Operation, "private" | "internal">): boolean {
  return operationVisibility(op) !== "private";
}
