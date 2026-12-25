import type { OperationIR } from "../types/loom-ir.js";
import { loweredOperation } from "../types/lowered.js";

/** Whether `op` appends an audit record of its own: true only in the frozen
 *  view of a change-audited aggregate (`plan/frozen-change-audit.ts`).  The
 *  node backend records audit through the `observe` plan facts and does not
 *  ask. */
export function commandAudited(op: OperationIR | null | undefined): boolean {
  return op != null && loweredOperation(op).audited;
}
