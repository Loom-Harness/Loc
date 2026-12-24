// Whether a handler answers a value that reached its body in WIRE form.
//
// A body works on domain values, and its answer is encoded on the way out.  Four
// sources hand it values that are encoded already: a workflow instance, a
// projection row, the result of a sent query and the result of a remote api
// call.  An answer that is one of those, or is built from one, goes out as it
// is: encoding it a second time would read a money's text as a number object.

import type { CommandHandlerIR, ExprIR, QueryHandlerIR } from "../types/loom-ir.js";
import { walkExprDeep, walkWorkflowStmtsDeep } from "../util/walk.js";

export function answersWireValue(
  h: Pick<CommandHandlerIR | QueryHandlerIR, "statements" | "returnValue">,
): boolean {
  const wire = new Set<string>();
  const holdsWire = (e: ExprIR): boolean => {
    let found = false;
    walkExprDeep(e, (x) => {
      if (x.kind === "ref" && wire.has(x.name)) found = true;
      if (x.kind === "call" && x.callKind === "remote-api-op") found = true;
    });
    return found;
  };
  for (const top of h.statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "instance-let" || s.kind === "projection-let") wire.add(s.name);
      if (s.kind === "send" && s.result) wire.add(s.result.name);
      if (s.kind === "expr-let" && holdsWire(s.expr)) wire.add(s.name);
    });
  }
  return !!h.returnValue && holdsWire(h.returnValue);
}
