// What a handler's body does that the log and metric catalogs announce.
//
// A derived route announces the domain operation it runs: the aggregate
// constructor as `aggregate_created` (and a `create` operation count), a named
// operation as `operation_invoked` (and a count of that operation).  A handler
// performs the same operations in its body, so it announces them the same way,
// decided by the statement alone and not by the macro that wrote the handler:
//
//   - `let o = Agg.create(…)` is a create of `Agg`, announced once the
//     aggregate exists (its id is known);
//   - `o.op(…)` is the operation `op` of `Agg`, announced before it runs.
//
// A destroy and a read run no operation, so they announce nothing, as on a
// derived route.  Every backend asks here for the facts and renders them in
// its own idiom; none re-derives which statements announce.

import type { WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";

/** One domain operation a statement performs. */
export interface ObservedOperation {
  /** The log-catalog event that announces it. */
  readonly event: "aggregateCreated" | "operationInvoked";
  readonly aggregate: string;
  /** The operation's name: `create` for the constructor. */
  readonly op: string;
  /** The local that holds the aggregate; its id is the line's `id`. */
  readonly subject: string;
  /** Whether the line precedes the statement (an operation, before it
   *  mutates) or follows it (a create, once the aggregate exists). */
  readonly announce: "before" | "after";
}

/** The domain operation `st` performs, or undefined when it performs none. */
export function observedOperation(st: WorkflowStmtIR): ObservedOperation | undefined {
  if (st.kind === "factory-let") {
    return {
      aggregate: st.aggName,
      announce: "after",
      event: "aggregateCreated",
      op: "create",
      subject: st.name,
    };
  }
  if (st.kind === "op-call") {
    return {
      aggregate: st.aggName,
      announce: "before",
      event: "operationInvoked",
      op: st.op,
      subject: st.target,
    };
  }
  return undefined;
}

/** Whether any statement of `stmts`, at any depth, performs a domain
 *  operation: a backend whose handler class holds a logger or a counter adds
 *  it only then. */
export function observesOperations(stmts: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const root of stmts) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (observedOperation(st)) found = true;
    });
  }
  return found;
}
