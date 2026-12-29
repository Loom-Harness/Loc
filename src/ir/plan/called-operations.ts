// Which operations of an aggregate, and of its parts, are called where their `requires`
// is judged at the call (`CalledOperation.judged`, placed by `src/ir/enrich/called-gates.ts`).

import type { AggregateIR, CalledOperation, ExprIR, StmtIR } from "../types/loom-ir.js";
import { walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";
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

/** What a called operation is known by among the bodies of its aggregate: `change`, or
 *  `Line.change` for one a part declares. */
export const calledKey = ({ part, name }: { part?: string | undefined; name: string }): string =>
  part === undefined ? name : `${part}.${name}`;

/** The body `key` names. */
export function calledBody(
  agg: Pick<AggregateIR, "operations"> & Partial<Pick<AggregateIR, "parts">>,
  key: string,
): readonly StmtIR[] {
  const [part, name] = key.includes(".") ? key.split(".") : [undefined, key];
  const declared =
    part === undefined
      ? agg.operations
      : (agg.parts?.find((p) => p.name === part)?.operations ?? []);
  return declared.find((o) => o.name === name)?.statements ?? [];
}

/** Every call of an operation of the aggregate or a part in `body`, at any depth. */
export function operationCallsIn(body: readonly StmtIR[]): OperationCall[] {
  const out: OperationCall[] = [];
  for (const s of body) {
    walkStmtsDeep(s, (n) => {
      if (n.kind === "call" && n.target === "private-operation") out.push(n);
    });
    walkStmtExprsDeep(s, (e) => {
      if (
        e.kind === "call" &&
        (e.callKind === "private-operation" || e.callKind === "part-operation")
      )
        out.push(e);
    });
  }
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
