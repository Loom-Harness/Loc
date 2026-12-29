// Which operations of an aggregate are called where their `requires` is judged at
// the call (`CalledOperation.judged`, placed by `src/ir/enrich/called-gates.ts`).

import type { AggregateIR, OperationIR, StmtIR } from "../types/loom-ir.js";
import { readsRepository } from "../util/in-app-exists.js";
import {
  gateReadsParam,
  isPermissionQueryOp,
  operationBody,
  operationGates,
  type RequiresStmtIR,
} from "../util/op-gates.js";
import { callsOf, mayEnd, type OpCall } from "../util/operation-calls.js";

/** Every call of a sibling operation in `body`, at any depth. */
export const operationCallsIn = (body: readonly StmtIR[]): OpCall[] =>
  body.flatMap((s) => callsOf(s).map((c) => c.call));

/** A gate judged at a call inside a body. */
export interface GateAtCall {
  readonly gate: RequiresStmtIR;
  /** The operation that has it. */
  readonly of: string;
  /** The call happens whenever the body runs to its end, so a caller the gate refuses is
   *  always refused. */
  readonly certain: boolean;
}

type Operations = Pick<AggregateIR, "operations">;

/** The gates judged at the calls of `op`, an operation or a `create` of `agg`, and at those of
 *  what it calls.  The gates that lead `op` are not among them. */
export function gatesAtCalls(agg: Operations, op: OperationIR): GateAtCall[] {
  const out: GateAtCall[] = [];
  const seen = new Set<string>();
  const visit = (body: OperationIR, always: boolean): void => {
    let ended = false;
    for (const s of operationBody(body)) {
      for (const { call, always: whole } of callsOf(s)) {
        const callee = agg.operations.find((o) => o.name === call.name);
        if (!callee) continue;
        const certain = always && whole && !ended;
        if (call.called?.judged)
          for (const gate of operationGates(callee)) out.push({ gate, of: callee.name, certain });
        const key = `${callee.name}/${certain}`;
        if (seen.has(key)) continue;
        seen.add(key);
        visit(callee, certain);
      }
      ended ||= mayEnd(s);
    }
  };
  visit(op, true);
  return out;
}

/** The names of the operations some body of `agg` calls that way. */
export function operationsJudgedAtCall(
  agg: Pick<AggregateIR, "operations"> & Partial<Pick<AggregateIR, "creates">>,
): ReadonlySet<string> {
  return new Set(
    [...agg.operations, ...(agg.creates ?? [])].flatMap((op) =>
      operationCallsIn(op.statements).flatMap((c) => (c.called?.judged ? [c.name] : [])),
    ),
  );
}

/** Whether `can <caller>()` answers without a gate of the operation `name` it calls: one judged
 *  at the call, or one ahead of the body that reads an argument or looks up a row. */
export const canLeavesOutCalled = (caller: OperationIR, name: string, judged: boolean): boolean =>
  isPermissionQueryOp(caller) &&
  (judged ||
    operationGates(caller).some(
      (g) => g.calledOp === name && (gateReadsParam(g) || readsRepository(g.expr)),
    ));
