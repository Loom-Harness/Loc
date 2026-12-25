// Whether a `match` subject is a write that answers nothing, so that its success
// arm is `Ok => …` rather than a type.

import type { ExprIR, SystemIR } from "../types/loom-ir.js";
import { detectAwaitedOp } from "../util/awaited-op.js";

type Contexts = Pick<SystemIR, "subdomains">;

/** Whether the write `aggregate.verb` answers nothing: a `destroy`, or an
 *  operation with no result type.  False when no such operation is declared. */
export function writeAnswersNothing(sys: Contexts, aggregate: string, verb: string): boolean {
  for (const sd of sys.subdomains)
    for (const c of sd.contexts)
      for (const a of c.aggregates) {
        if (a.name !== aggregate) continue;
        const op = a.operations.find((o) => o.name === verb);
        if (op) return !op.returnType;
      }
  return verb === "destroy";
}

/** Whether the awaited `subject` (`<Api>.<operation>(…)` or `<Agg>.<op>(…)`) is
 *  such a write. */
export function awaitsNothing(sys: Contexts, subject: ExprIR): boolean {
  if (subject.kind === "call" && subject.callKind === "page-api-op") {
    const op = subject.pageApiOp;
    if (op.kind !== "operation" && op.kind !== "destroy") return false;
    return writeAnswersNothing(sys, op.aggregate, op.verb);
  }
  const named = detectAwaitedOp(subject);
  return !!named && writeAnswersNothing(sys, named.aggName, named.opName);
}
