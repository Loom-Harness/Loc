// Which operations of an aggregate, and of its parts, are called where their `requires`
// is judged at the call (`CalledOperation.judged`, placed by `src/ir/enrich/called-gates.ts`).

import type {
  AggregateIR,
  CalledOperation,
  ExprIR,
  OperationIR,
  StmtIR,
} from "../types/loom-ir.js";
import { readsRepository } from "../util/in-app-exists.js";
import {
  gateReadsParam,
  isPermissionQueryOp,
  operationBody,
  operationGates,
  type RequiresStmtIR,
} from "../util/op-gates.js";
import { calledKey, callsOf, mayEnd } from "../util/operation-calls.js";
import { partWritingBodies } from "./part-writes.js";

export interface OperationCall {
  readonly name: string;
  readonly args: readonly ExprIR[];
  readonly called?: CalledOperation | undefined;
  /** The part that declares it; absent for an operation of the aggregate. */
  readonly part?: string | undefined;
  /** The part it runs on; absent with `part`. */
  readonly on?: ExprIR | undefined;
}

type Operations = Pick<AggregateIR, "operations"> & Partial<Pick<AggregateIR, "parts">>;

/** The operation `key` names (`calledKey`). */
function calledOperation(agg: Operations, key: string): OperationIR | undefined {
  const [part, name] = key.includes(".") ? key.split(".") : [undefined, key];
  const declared =
    part === undefined ? agg.operations : agg.parts?.find((p) => p.name === part)?.operations;
  return declared?.find((o) => o.name === name);
}

/** The body `key` names. */
export const calledBody = (agg: Operations, key: string): readonly StmtIR[] =>
  calledOperation(agg, key)?.statements ?? [];

/** Every call of an operation of the aggregate or a part in `body`, at any depth. */
export const operationCallsIn = (body: readonly StmtIR[]): OperationCall[] =>
  body.flatMap((s) => callsOf(s).map((c) => c.call));

/** The statements of `op`, an operation or a `create` of `agg`, and of every operation it
 *  calls, at any depth. */
export function statementsRunBy(agg: Operations, op: OperationIR): StmtIR[] {
  const out = [...op.statements];
  const seen = new Set<string>();
  for (let from = 0; from < out.length; ) {
    const calls = operationCallsIn(out.slice(from));
    from = out.length;
    for (const key of calls.map(calledKey)) {
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(...calledBody(agg, key));
    }
  }
  return out;
}

/** A gate judged at a call inside a body. */
export interface GateAtCall {
  readonly gate: RequiresStmtIR;
  /** The operation that has it ({@link calledKey}). */
  readonly of: string;
  /** The call happens whenever the body runs to its end, so a caller the gate refuses is
   *  always refused. */
  readonly certain: boolean;
}

/** The gates judged at the calls of `op`, an operation or a `create` of `agg`, and at those of
 *  what it calls, operations of a part included.  The gates that lead `op` are not among them. */
export function gatesAtCalls(agg: Operations, op: OperationIR): GateAtCall[] {
  const out: GateAtCall[] = [];
  const seen = new Set<string>();
  const visit = (body: OperationIR, always: boolean): void => {
    let ended = false;
    for (const s of operationBody(body)) {
      for (const { call, always: whole } of callsOf(s)) {
        const of = calledKey(call);
        const callee = calledOperation(agg, of);
        if (!callee) continue;
        const certain = always && whole && !ended;
        if (call.called?.judged)
          for (const gate of operationGates(callee)) out.push({ gate, of, certain });
        const key = `${of}/${certain}`;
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

/** The names of the operations of `agg`, or of its part `part`, that some body calls that
 *  way. */
export function operationsJudgedAtCall(
  agg: Parameters<typeof partWritingBodies>[0],
  part?: string,
): ReadonlySet<string> {
  return new Set(
    partWritingBodies(agg).flatMap((body) =>
      operationCallsIn(body).flatMap((c) => (c.called?.judged && c.part === part ? [c.name] : [])),
    ),
  );
}

/** Whether `can <caller>()` answers without a gate of the operation `name` (`calledKey`) it
 *  calls: one judged at the call, or one ahead of the body that reads an argument or looks
 *  up a row. */
export const canLeavesOutCalled = (caller: OperationIR, name: string, judged: boolean): boolean =>
  isPermissionQueryOp(caller) &&
  (judged ||
    operationGates(caller).some(
      (g) => g.calledOp === name && (gateReadsParam(g) || readsRepository(g.expr)),
    ));
