// Which operations of an aggregate are called where their `requires` is judged at
// the call (`CalledOperation.judged`, placed by `src/ir/enrich/called-gates.ts`).

import type { AggregateIR, CalledOperation, ExprIR, StmtIR } from "../types/loom-ir.js";
import { walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";

export interface OperationCall {
  readonly name: string;
  readonly args: readonly ExprIR[];
  readonly called?: CalledOperation | undefined;
}

/** Every call of a sibling operation in `body`, at any depth. */
export function operationCallsIn(body: readonly StmtIR[]): OperationCall[] {
  const out: OperationCall[] = [];
  for (const s of body) {
    walkStmtsDeep(s, (n) => {
      if (n.kind === "call" && n.target === "private-operation") out.push(n);
    });
    walkStmtExprsDeep(s, (e) => {
      if (e.kind === "call" && e.callKind === "private-operation") out.push(e);
    });
  }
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
